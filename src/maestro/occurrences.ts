import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import { discover } from "../discovery/index.js";
import { unresolvedCommands } from "../domain/continuity.js";
import { decide } from "../governance/index.js";
import { check } from "../policies/files.js";
import { Journal, openSettled } from "../storage/journal.js";
import { Maestro } from "./index.js";
import {
  iso,
  nextAction,
  occurrenceMission,
  schedulePath,
  skip,
  stopped,
  upcoming,
  type Action,
  type Previous,
  type Schedule,
} from "./recurrence.js";

// What an occurrence needs from the queue. The queue stays the only dispatcher.
export interface OccurrenceQueue {
  guard(db: Journal): void;
  // MISSED: its start window passed before anything claimed it.
  waiting(mission: string): "QUEUED" | "MISSED" | null;
  submit(
    db: Journal,
    schedule: string,
    mission: string,
    due: string,
    latest: string,
  ): void;
  retire(mission: string): void;
  // Missions of scheduled work that nothing claimed yet.
  unclaimed(): string[];
  full(): boolean;
  // The journal file changed, so there can be something to decide.
  changed(): void;
}

const poll = 5000;
// Keeps the private queue file small.
const marks = 100;
// The queue accepts only a future start. A late occurrence starts this soon.
const lead = 3000;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function schedules(db: Pick<Journal, "records">): Schedule[] {
  return [...db.records]
    .filter(([path]) => path.startsWith("operations/schedules/"))
    .map(([, r]) => r.spec as Schedule);
}

// An occurrence may start only while its schedule is active and names it.
export const permitted = (db: Pick<Journal, "records">, mission: string) =>
  schedules(db).some(
    ({ state, last }) =>
      state === "ACTIVE" && last?.mission === mission && !last.notStarted,
  );

function previousOf(
  db: Journal,
  s: Schedule,
  waiting: OccurrenceQueue["waiting"],
): Previous {
  if (!s.last || s.last.reviewed) return "NONE";
  const { mission, notStarted } = s.last;
  const queued = waiting(mission);
  if (queued === "QUEUED") return "OPEN";
  const state = db.records.get("missions/" + mission + "/mission.yaml")?.spec
    .state;
  if (state === "PLANNING") return notStarted ? "NONE" : "IDLE";
  if (state === "BLOCKED") return "BLOCKED";
  if (state !== "FINISHED") return state ? "OPEN" : "UNKNOWN";
  return unresolvedCommands(db.records, mission) ? "UNKNOWN" : "FINISHED";
}

// Turns a due instant into one ordinary queued mission. Runs only between
// dispatches, in the supervisor process.
export class Occurrences {
  active: string[] = [];
  // Latest instant queued for each schedule. The queue keeps it outside the
  // journal, so an older journal put back in place cannot repeat an occurrence.
  started: Record<string, number> = {};
  private stale = true;
  // Null when the host cannot watch files. Then every look is a timed one.
  private watcher?: FSWatcher | null;
  private view?: Journal;
  // One mark per distinct window of an active definition, never per retry.
  private readonly refused = new Map<string, number[]>();
  constructor(
    private readonly root: string,
    private readonly custody: string,
    private readonly queue: OccurrenceQueue,
  ) {}
  restore(started: Record<string, number>) {
    check(
      started &&
        typeof started === "object" &&
        Object.values(started).every((due) => Number.isSafeInteger(due)),
      "Invalid schedule marks",
    );
    this.started = { ...started };
  }
  private observe() {
    if (this.watcher !== undefined) return;
    const lost = () => {
      this.watcher = null;
      this.stale = true;
      this.queue.changed();
    };
    try {
      this.watcher = watch(
        join(this.root, ".squadron"),
        { persistent: false },
        (_, file) => {
          if (file && !file.startsWith("state.sqlite")) return;
          this.stale = true;
          this.queue.changed();
        },
      ).on("error", lost);
    } catch {
      this.watcher = null;
    }
  }
  // Returns when to look again. With an active schedule the wait is short, so
  // that a clock change is noticed. Without one, only a journal change counts.
  advance(): number {
    if (!this.stale && !this.active.length) return Infinity;
    const now = Date.now();
    let next = now + poll;
    this.observe();
    this.stale = !this.watcher;
    try {
      this.view ??= openSettled(this.root);
      this.view.follow();
      this.queue.guard(this.view);
      const active = schedules(this.view).filter((s) => s.state === "ACTIVE");
      this.active = active.map((s) => s.name);
      for (const key of this.refused.keys())
        if (!active.some((s) => s.definition === key)) this.refused.delete(key);
      for (const mission of this.queue.unclaimed())
        if (!permitted(this.view, mission)) this.queue.retire(mission);
      if (!active.length && !this.stale) return Infinity;
      for (const s of active) {
        const action = this.decide(this.view, s, now);
        if (!action) {
          for (const due of upcoming(s, now, 1)) next = Math.min(next, due);
          continue;
        }
        try {
          this.apply(s, action);
          return now + 1;
        } catch {
          // Another writer or an unreadable source. Try again within the window.
          if (action.act === "RUN") {
            const windows = this.refused.get(s.definition) ?? [];
            if (!windows.includes(action.due)) windows.push(action.due);
            this.refused.set(s.definition, windows);
          }
        }
      }
    } catch {
      // The host or the journal changed. The queue refuses work by itself.
      this.view?.close();
      this.view = undefined;
      this.stale = true;
    }
    return next;
  }
  private decide(db: Journal, s: Schedule, now: number) {
    // A clock correction can put an observed refusal back in the future.
    // Only a journal decision settles a window.
    const windows = this.refused.get(s.definition);
    const cursor = s.cursor ? Date.parse(s.cursor) : -Infinity;
    if (windows?.some((due) => due <= cursor))
      this.refused.set(s.definition, windows.filter((due) => due > cursor));
    return nextAction(s, {
      now,
      policyHash: decide(db, "mission.plan", s.name).policyHash,
      custody: this.custody,
      previous: previousOf(db, s, this.queue.waiting),
      refused: this.refused.get(s.definition) ?? [],
      started: this.started[s.name] ?? null,
    });
  }
  private apply(s: Schedule, action: Action) {
    const db: Journal = new Journal(this.root, false, false, () =>
      this.queue.guard(db),
    );
    try {
      const path = schedulePath(s.name);
      check(same(db.records.get(path)?.spec, s), "Schedule changed");
      const record = (next: Schedule, event: string) =>
        db.commit([
          db.change(path, "Operation", "schedule-" + s.name, next, event),
        ]);
      if (action.act === "HOLD" || action.act === "END") {
        const state = action.act === "HOLD" ? "HELD" : "ENDED";
        record(stopped(s, state, action.reason), "SCHEDULE_" + state);
      } else if (action.act === "SKIP")
        record(skip(s, action.due, action.reasons), "SCHEDULE_SKIPPED");
      else if (action.act === "NOT_STARTED") {
        const last = s.last!;
        // First, so that a crash in between still leaves something to record.
        this.queue.retire(last.mission);
        const reason = this.moved(db, last.mission)
          ? "SOURCE_CHANGED"
          : "NOT_STARTED";
        const next = skip(s, Date.parse(last.due), { [reason]: 1 });
        record(
          { ...next, last: { ...last, notStarted: true } },
          "SCHEDULE_SKIPPED",
        );
      } else this.run(db, s, action, record);
    } finally {
      db.close();
    }
  }
  // Whether the source differs from the one this mission was planned from.
  private moved(db: Journal, mission: string) {
    const plan = db.records.get("missions/" + mission + "/mission.yaml")?.spec;
    const source = discover(this.root);
    return (
      source.fingerprint !== plan?.fingerprint ||
      source.revision !== plan?.revision
    );
  }
  // Three writes in this order, so a crash loses an occurrence but never repeats
  // it. A plan without a record is reused under the same mission ID. A record
  // without a queue entry is reported as NOT_STARTED.
  private run(
    db: Journal,
    s: Schedule,
    { due, latest, earlier }: Extract<Action, { act: "RUN" }>,
    record: (next: Schedule, event: string) => void,
  ) {
    // Before the record, so that a full queue does not use up a run.
    check(!this.queue.full(), "Queue full");
    const name = occurrenceMission(s.name, due);
    const motor = new Maestro(db, name);
    const get = (key: string) =>
      db.records.get(motor.base + key + ".yaml")?.spec;
    const hold = (reason: string) =>
      record(stopped(s, "HELD", reason), "SCHEDULE_HELD");
    const found = get("mission");
    if (!found) {
      motor.plan(s.graph, s.loop);
      if (!get("mission")) return hold("PLAN_BLOCKED");
    } else if (
      !same(get("dag")?.tasks, s.graph.tasks) ||
      !same(get("loop"), s.loop)
    )
      return hold("MISSION_ID_TAKEN");
    else {
      const reason =
        found.state !== "PLANNING"
          ? "ALREADY_RUN"
          : this.moved(db, name)
            ? "SOURCE_CHANGED"
            : null;
      if (reason) {
        return record(
          skip(s, due, { ...earlier, [reason]: 1 }),
          "SCHEDULE_SKIPPED",
        );
      }
    }
    const counted = Object.keys(earlier).length
      ? skip(s, due - s.everyMinutes * 60_000, earlier)
      : s;
    record(
      {
        ...counted,
        cursor: iso(due),
        runs: s.runs + 1,
        last: { due: iso(due), mission: name },
      },
      "SCHEDULE_OCCURRENCE",
    );
    const start = Math.max(due, Date.now() + lead);
    this.started = Object.fromEntries(
      Object.entries({ ...this.started, [s.name]: due })
        .sort(([, a], [, b]) => b - a)
        .slice(0, marks),
    );
    this.queue.submit(db, s.name, name, iso(start), iso(latest));
  }
}
