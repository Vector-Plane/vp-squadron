import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import { commandPhase } from "../domain/continuity.js";
import { decide } from "../governance/index.js";
import { check } from "../policies/files.js";
import { Journal, openSettled } from "../storage/journal.js";
import { Maestro } from "./index.js";
import { missionSource, requireSource, SourceDenied } from "./source.js";
import {
  iso,
  latestDue,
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

export const scheduleCheckMs = 5000;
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
      state === "ACTIVE" &&
      last?.mission === mission &&
      !last.notStarted &&
      !last.reviewed,
  );

export function pendingReceipts(db: Journal, mission: string) {
  const planning =
    db.records.get("missions/" + mission + "/mission.yaml")?.spec.state ===
    "PLANNING";
  return [...db.records].filter(
    ([path, { spec }]) =>
      path.startsWith("operations/center/") &&
      spec.mission === mission &&
      (commandPhase(spec) !== "SETTLED" ||
        (planning &&
          spec.status === "INTERRUPTED" &&
          ["run", "resume", "submit"].includes(spec.action))),
  );
}

export function previousMission(db: Journal, s: Schedule) {
  const { last } = s;
  if (!last || !s.cursor || !Number.isInteger(s.runs) || s.runs < 1) return;
  const due = Date.parse(last.due);
  const cursor = Date.parse(s.cursor);
  // A later skip or activation may have advanced the cursor past this run.
  if (
    !Number.isSafeInteger(due) ||
    !Number.isSafeInteger(cursor) ||
    due > cursor ||
    latestDue(s, due) !== due ||
    latestDue(s, cursor) !== cursor ||
    iso(due) !== last.due ||
    iso(cursor) !== s.cursor ||
    occurrenceMission(s.name, due) !== last.mission
  )
    return;
  return db.records.get("missions/" + last.mission + "/mission.yaml");
}

function previousOf(
  db: Journal,
  s: Schedule,
  waiting: OccurrenceQueue["waiting"],
): Previous {
  if (!s.last) return s.runs === 0 ? "NONE" : "UNKNOWN";
  const { mission, notStarted } = s.last;
  const state = previousMission(db, s)?.spec.state;
  if (!state) return "UNKNOWN";
  if (waiting(mission) === "QUEUED") return "OPEN";
  if (state === "RUNNING" || state === "VERIFYING" || state === "SUSPENDED")
    return "OPEN";
  const pending = pendingReceipts(db, mission);
  if (pending.some(([, r]) => commandPhase(r.spec) !== "SETTLED"))
    return "UNKNOWN";
  if (s.last.reviewed) {
    if (!pending.length) return "NONE";
    // An interruption is settled as a command, but only a later activation
    // can confirm that its uncertain execution was reviewed.
    const review = db.events.findLast(
      ({ spec }) =>
        spec.path === schedulePath(s.name) &&
        spec.action === "SCHEDULE_ACTIVE" &&
        spec.record.spec.last?.mission === mission &&
        spec.record.spec.last.reviewed,
    );
    if (!review) return "UNKNOWN";
    const paths = new Set(pending.map(([path]) => path));
    const changed = db.events.some(
      ({ spec }) =>
        spec.sequence > review.spec.sequence && paths.has(spec.path),
    );
    return changed ? "UNKNOWN" : "NONE";
  }
  if (pending.length) return "UNKNOWN";
  if (state === "PLANNING") return notStarted ? "NONE" : "IDLE";
  if (state === "FINISHED") return "FINISHED";
  if (state === "BLOCKED") return "BLOCKED";
  return "OPEN";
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
    let next = now + scheduleCheckMs;
    this.observe();
    this.stale = !this.watcher;
    try {
      this.view ??= openSettled(this.root);
      this.view.follow();
      this.queue.guard(this.view);
      const all = schedules(this.view);
      const active = all.filter((s) => s.state === "ACTIVE");
      this.active = active.map((s) => s.name);
      for (const key of this.refused.keys())
        if (!active.some((s) => s.definition === key)) this.refused.delete(key);
      for (const mission of this.queue.unclaimed())
        if (
          !permitted(this.view, mission) &&
          !pendingReceipts(this.view, mission).length &&
          !all.some(
            (s) =>
              s.state === "HELD" &&
              (s.reason === "PLAN_BLOCKED" ||
                s.reason === "POLICY_CHANGED" ||
                s.reason === "OUTCOME_UNKNOWN") &&
              s.last?.mission === mission,
          )
        )
          this.queue.retire(mission);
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
        } catch (error) {
          if (error instanceof SourceDenied) continue;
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
    const path = schedulePath(s.name);
    const record = (next: Schedule, event: string) =>
      db.commit([
        db.change(path, "Operation", "schedule-" + s.name, next, event),
      ]);
    try {
      check(same(db.records.get(path)?.spec, s), "Schedule changed");
      if (action.act === "HOLD" || action.act === "END") {
        const state = action.act === "HOLD" ? "HELD" : "ENDED";
        record(stopped(s, state, action.reason), "SCHEDULE_" + state);
      } else if (action.act === "SKIP")
        record(skip(s, action.due, action.reasons), "SCHEDULE_SKIPPED");
      else if (action.act === "NOT_STARTED") {
        const last = s.last!;
        // A claim or receipt can advance independently of the schedule.
        if (previousOf(db, s, this.queue.waiting) !== "IDLE") return;
        const binding = this.authorize(db, s, last.mission);
        const reason = this.moved(db, last.mission, binding)
          ? "SOURCE_CHANGED"
          : "NOT_STARTED";
        // Keep the queued intent until the comparison is authorized and complete.
        requireSource(db, { mission: last.mission }, binding);
        this.queue.retire(last.mission);
        requireSource(db, { mission: last.mission }, binding);
        const next = skip(s, Date.parse(last.due), { [reason]: 1 });
        record(
          { ...next, last: { ...last, notStarted: true } },
          "SCHEDULE_SKIPPED",
        );
      } else this.run(db, s, action, record);
    } catch (error) {
      // A denial after an occurrence was recorded leaves that decision intact.
      if (
        !(error instanceof SourceDenied) ||
        !same(db.records.get(path)?.spec, s)
      )
        throw error;
      record(stopped(s, "HELD", "PLAN_BLOCKED"), "SCHEDULE_HELD");
    } finally {
      db.close();
    }
  }
  private authorize(db: Journal, s: Schedule, mission: string) {
    const binding = requireSource(db, { mission });
    if (binding.policyHash !== s.policyHash)
      throw new SourceDenied("Schedule policy changed");
    return binding;
  }
  // Whether the source differs from the one this mission was planned from.
  private moved(
    db: Journal,
    mission: string,
    binding: ReturnType<typeof requireSource>,
  ) {
    const plan = db.records.get("missions/" + mission + "/mission.yaml")?.spec;
    const source = missionSource(db, { mission }, undefined, binding);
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
    const binding = this.authorize(db, s, name);
    const motor = new Maestro(db, name);
    const get = (key: string) =>
      db.records.get(motor.base + key + ".yaml")?.spec;
    const hold = (reason: string) =>
      record(stopped(s, "HELD", reason), "SCHEDULE_HELD");
    const found = get("mission");
    if (!found) {
      motor.plan(s.graph, s.loop, binding);
      if (!get("mission")) return hold("PLAN_BLOCKED");
    } else if (
      !same(get("dag")?.tasks, s.graph.tasks) ||
      !same(get("loop"), s.loop)
    )
      return hold("MISSION_ID_TAKEN");
    else {
      if (found.state === "PLANNING" && pendingReceipts(db, name).length)
        return hold("OUTCOME_UNKNOWN");
      const reason =
        found.state !== "PLANNING"
          ? "ALREADY_RUN"
          : this.moved(db, name, binding)
            ? "SOURCE_CHANGED"
            : null;
      if (reason) {
        requireSource(db, { mission: name }, binding);
        return record(
          skip(s, due, { ...earlier, [reason]: 1 }),
          "SCHEDULE_SKIPPED",
        );
      }
    }
    requireSource(db, { mission: name }, binding);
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
    requireSource(db, { mission: name }, binding);
    this.started = Object.fromEntries(
      Object.entries({ ...this.started, [s.name]: due })
        .sort(([, a], [, b]) => b - a)
        .slice(0, marks),
    );
    this.queue.submit(db, s.name, name, iso(start), iso(latest));
  }
}
