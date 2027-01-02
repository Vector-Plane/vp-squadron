import { cacheAge, cacheTime, type CacheTime } from "../discovery/cache-age.js";
import type { ProjectState } from "../discovery/index.js";
import { listed, type Card, type InboxReading } from "../domain/inbox.js";
import type { Data, Entry } from "../domain/record.js";
import { decide, sharePolicy } from "../governance/index.js";
import { checkInboxScope } from "../maestro/inbox.js";
import { requireSource } from "../maestro/source.js";
import type { Journal } from "../storage/journal.js";
import { ProjectWatch } from "./project-watch.js";
import { mayInspect } from "./state.js";
import type { televisionView } from "./television.js";

// The service supplies the CLI projection. An unavailable comparison is a
// pending result, never an invitation to start Git in the request handler.
export interface InboxReader {
  read(project: () => ProjectState | undefined): InboxReading;
  comparesProject(): boolean;
}

const keepMs = 30000;
const settles = ({ spec, metadata }: Entry) =>
  metadata.classification === "RESTRICTED" ||
  spec.record.metadata.classification === "RESTRICTED" ||
  spec.path.startsWith("governance/approvals/") ||
  /^operations\/decisions\/|^missions\/[^/]+\/mission\.yaml$/.test(spec.path);

export class InboxRoute {
  private readonly project: ProjectWatch;
  private last?: { key: string; at: CacheTime; inbox: InboxReading };
  private followed = -1;
  private compares = false;
  private deadlines: number[] = [];
  private closed = false;

  constructor(
    private readonly db: Journal,
    private readonly reader: InboxReader,
  ) {
    this.project = new ProjectWatch(db.root);
  }

  invalidate() {
    this.last = undefined;
    this.project.need();
  }

  private follow() {
    if (this.closed) return null;
    const { db } = this;
    // The caller may already have a grouped policy. A fresh view is needed
    // before starting the worker and again before publishing a cached card.
    const view = { root: db.root, records: db.records };
    const scope = decide(view, "mission.inspect", "project");
    if (
      scope.decision !== "ALLOW" ||
      !mayInspect(db) ||
      decide(db, "mission.inspect", "project").policyHash !== scope.policyHash
    ) {
      this.invalidate();
      return null;
    }
    if (this.followed !== db.seq) {
      if (this.followed < 0 || db.events.slice(this.followed).some(settles))
        this.invalidate();
      this.compares = this.reader.comparesProject();
      this.deadlines = [];
      for (const { spec } of db.records.values())
        if (typeof spec.expiresAt === "string")
          this.deadlines.push(Date.parse(spec.expiresAt));
      this.followed = db.seq;
    }
    const grant = sharePolicy(view, () => {
      const git = decide(view, "git.read", "repository");
      const inventory = decide(view, "inventory", "project");
      if (
        !this.compares ||
        git.decision !== "ALLOW" ||
        inventory.decision !== "ALLOW"
      )
        return undefined;
      return requireSource(db, {}, scope);
    });
    this.project.need(grant);
    return scope;
  }

  async ready() {
    try {
      if (this.follow()) await this.project.ready();
    } catch (error) {
      this.invalidate();
      throw error;
    }
  }

  // The television uses a synchronous projection. An HTTP reader that
  // already waited must never start a second comparison on the same GET.
  current(binding: {
    project: string;
    policyHash: string;
  }): InboxReading | null {
    return this.read("immediate", binding);
  }

  private read(
    mode: "immediate" | "awaited",
    binding?: { project: string; policyHash: string },
  ): InboxReading | null {
    try {
      const { db } = this;
      const scope = this.follow();
      if (
        !scope ||
        (binding &&
          (scope.project !== binding.project ||
            scope.policyHash !== binding.policyHash))
      ) {
        this.invalidate();
        return null;
      }
      const at = cacheTime();
      const writer = db.writerStatus();
      const busy = writer && writer.expires > Date.now() ? writer.owner : null;
      if (mode === "immediate") this.project.look();
      const mark = this.project.mark();
      const key = JSON.stringify([
        scope.project,
        scope.policyHash,
        db.seq,
        busy,
        mark,
        this.deadlines.filter((deadline) => deadline <= at.wallMs).length,
      ]);
      const cached = this.last;
      const hit = cached?.key === key && cacheAge(cached.at) <= keepMs;
      const inbox = hit
        ? cached.inbox
        : this.reader.read(() => this.project.current());
      const started = hit ? cached.at : at;
      checkInboxScope(db, inbox);
      db.current();
      const latest = decide(
        { root: db.root, records: db.records },
        "mission.inspect",
        "project",
      );
      if (
        latest.decision !== "ALLOW" ||
        latest.project !== scope.project ||
        latest.policyHash !== scope.policyHash ||
        inbox.sequence !== db.seq ||
        mark !== this.project.mark() ||
        cacheAge(started) > keepMs
      ) {
        this.invalidate();
        return null;
      }
      this.last = inbox.moving ? undefined : { key, at: started, inbox };
      return inbox;
    } catch {
      this.invalidate();
      return null;
    }
  }

  answerAfterWait(binding: { project: string; policyHash: string }): {
    status: number;
    body: Data;
  } {
    const inbox = this.read("awaited", binding);
    return inbox
      ? { status: 200, body: { ...listed(inbox) } }
      : { status: 503, body: { error: "The list could not be read" } };
  }

  close() {
    this.closed = true;
    this.last = undefined;
    this.project.close();
  }
}

// Never send operator labels, questions, proofs or commands to a television.
const answers = new Set(["accept", "reject", "retry"]);
const shown = ({ id, mission, tasks, kind, since, ...card }: Card) => ({
  id,
  mission,
  tasks,
  kind,
  since,
  answers: card.answers.map((name, i) =>
    answers.has(name) && kind !== "QUESTION" ? name : "option-" + (i + 1),
  ),
  advice: card.advice?.code ?? null,
});

export function roomInbox(
  room: ReturnType<typeof televisionView>,
  reading: InboxReading | null,
) {
  if (
    !reading ||
    reading.moving ||
    reading.hidden ||
    reading.unread.length ||
    reading.sequence !== room.sequence
  )
    return null;
  // Check the entire set, including cards beyond the screen limit. The
  // overflow count must not reveal work outside this room.
  const visible = new Map(
    room.missions.map((m) => [m.id, new Set(m.tasks.map((t) => t.id))]),
  );
  for (const card of reading.cards) {
    if (card.mission === null) return null;
    const tasks = visible.get(card.mission);
    if (!tasks || !card.tasks.every((id) => tasks.has(id))) return null;
  }
  const { cards, more, moving } = listed(reading);
  return { cards: cards.map(shown), more, moving };
}
