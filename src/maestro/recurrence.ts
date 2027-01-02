import type { Data } from "../domain/record.js";
import type { Graph, Task } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import type { Loop } from "./index.js";
import { lifetime } from "./schedule.js";

// Rules of a recurring schedule. Pure functions: the clock and every
// observation are arguments. Instants are UTC and the interval is fixed, so a
// change of local time or of daylight saving never moves, repeats or drops one.

const minute = 60_000;
const longest = 30 * 24 * 60 * minute;

export interface Schedule {
  steps: string[];
  name: string;
  state: "DRAFT" | "ACTIVE" | "HELD" | "ENDED";
  reason: string | null;
  graph: Graph;
  loop: Loop;
  // Digest of everything an operator reviews: work, dates and limits.
  definition: string;
  anchor: string;
  everyMinutes: number;
  windowMinutes: number;
  until: string;
  maxRuns: number;
  runs: number;
  // Latest instant already decided. It never moves back.
  cursor: string | null;
  last: {
    due: string;
    mission: string;
    // The operator reactivated the schedule after this occurrence.
    reviewed?: true;
    notStarted?: true;
  } | null;
  skipped: Record<string, number>;
  lastSkip: { due: string; reasons: Record<string, number> } | null;
  // What the operator consented to. Any other value holds the schedule.
  policyHash: string | null;
  custody: string | null;
  // How the consent of an active schedule arrived. Absent on earlier builds.
  confirmation?: "TYPED_IN_TERMINAL";
}

export const schedulePath = (name: string) =>
  "operations/schedules/" + name + ".yaml";
export const iso = (ms: number) => new Date(ms).toISOString();

function instant(value: unknown, what: string) {
  const ms = Date.parse(String(value));
  check(
    Number.isSafeInteger(ms) && iso(ms) === value && ms % minute === 0,
    what + " must be a whole UTC minute, such as 2027-01-31T09:00:00.000Z",
  );
  return ms;
}
function whole(value: unknown, what: string, min: number, max: number) {
  const n = Number(value);
  check(
    Number.isInteger(n) && n >= min && n <= max,
    `${what} must be a whole number from ${min} to ${max}`,
  );
  return n;
}

const native = new Set<Task["action"]>(["inventory", "digest", "wait"]);
export const nativeOnly = (graph: Graph) =>
  graph.tasks.every((t) => native.has(t.action) && !("agent" in t));

const definitionOf = (s: Omit<Schedule, "definition">) =>
  digest(
    JSON.stringify([
      s.name,
      s.graph,
      s.loop,
      s.anchor,
      s.everyMinutes,
      s.windowMinutes,
      s.until,
      s.maxRuns,
    ]),
  );
export const intact = (s: Schedule) =>
  s.definition === definitionOf(s) && nativeOnly(s.graph);

export function defineSchedule(
  input: Data,
  graph: Graph,
  loop: Loop,
  now: number,
): Schedule {
  const name = String(input.name);
  check(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,16}$/.test(name),
    "Use a schedule name of up to 17 letters, digits, dashes or underscores",
  );
  check(
    nativeOnly(graph),
    "A schedule runs only inventory, digest and wait tasks. Agent tasks and handoffs are refused",
  );
  const every = whole(input.every, "--every", 15, 7 * 24 * 60);
  const anchor = instant(input.start, "--start");
  const until = instant(input.until, "--until");
  check(
    until > now && until > anchor && until <= now + longest,
    "--until must follow --start and be within 30 days",
  );
  const draft: Omit<Schedule, "definition"> = {
    steps: ["schedule"],
    name,
    state: "DRAFT",
    reason: null,
    graph,
    loop,
    anchor: iso(anchor),
    everyMinutes: every,
    // An occurrence never outlives its interval, so one at most can wait.
    windowMinutes: whole(
      input.window,
      "--window",
      1,
      Math.min(every, lifetime / minute),
    ),
    until: iso(until),
    maxRuns: whole(input.runs, "--runs", 1, 1000),
    runs: 0,
    cursor: null,
    last: null,
    skipped: {},
    lastSkip: null,
    policyHash: null,
    custody: null,
  };
  return { ...draft, definition: definitionOf(draft) };
}

// Latest instant at or before now, or null before the first one.
export function latestDue(s: Schedule, now: number) {
  const anchor = Date.parse(s.anchor);
  const step = s.everyMinutes * minute;
  const last = Math.ceil((Date.parse(s.until) - anchor) / step) - 1;
  const k = Math.min(last, Math.floor((now - anchor) / step));
  return k < 0 ? null : anchor + k * step;
}
const decided = (s: Schedule) =>
  s.cursor
    ? Date.parse(s.cursor)
    : Date.parse(s.anchor) - s.everyMinutes * minute;

export function upcoming(s: Schedule, now: number, count: number) {
  const step = s.everyMinutes * minute;
  const from = Math.max(latestDue(s, now) ?? -Infinity, decided(s)) + step;
  return Array.from({ length: count }, (_, i) => from + i * step).filter(
    (due) => due < Date.parse(s.until),
  );
}
// Consent ends with the schedule, also in the middle of a start window.
export const latestStart = (s: Schedule, due: number) =>
  Math.min(due + s.windowMinutes * minute, Date.parse(s.until));

// The same occurrence always has the same mission ID, so a crash cannot turn
// one occurrence into two missions.
export const occurrenceMission = (name: string, due: number) =>
  name + "-" + iso(due).slice(0, 16).replace(/[-:]/g, "");

export type Previous =
  // OPEN: waiting, running or paused. IDLE: planned and in no queue.
  "NONE" | "OPEN" | "IDLE" | "BLOCKED" | "UNKNOWN" | "FINISHED";
export interface Facts {
  now: number;
  policyHash: string;
  custody: string;
  previous: Previous;
  // Distinct undecided instants this supervisor tried to start in vain.
  refused: readonly number[];
  // The latest due instant that this host queued, kept outside the journal.
  started: number | null;
}
export type Action =
  | { act: "HOLD"; reason: string }
  | { act: "END"; reason: string }
  | { act: "SKIP"; due: number; reasons: Record<string, number> }
  | { act: "NOT_STARTED" }
  | { act: "RUN"; due: number; latest: number; earlier: Record<string, number> };

// Decides the one next step of an active schedule, or null. Past instants are
// only counted. Nothing here can start more than the latest one.
export function nextAction(s: Schedule, f: Facts): Action | null {
  if (s.state !== "ACTIVE") return null;
  const hold = (reason: string): Action => ({ act: "HOLD", reason });
  if (s.custody !== f.custody) return hold("JOURNAL_REPLACED");
  // The journal forgot an occurrence that was queued: an older copy is in place.
  if (
    f.started !== null &&
    f.started >= Date.parse(s.anchor) &&
    f.started > decided(s)
  )
    return hold("JOURNAL_REPLACED");
  if (!intact(s)) return hold("DEFINITION_CHANGED");
  if (s.policyHash !== f.policyHash) return hold("POLICY_CHANGED");
  if (f.previous === "BLOCKED") return hold("OCCURRENCE_BLOCKED");
  if (f.previous === "UNKNOWN") return hold("OUTCOME_UNKNOWN");
  if (f.previous === "IDLE") return { act: "NOT_STARTED" };
  const open = f.previous === "OPEN";
  if (s.runs >= s.maxRuns && !open)
    return { act: "END", reason: "LIMIT_REACHED" };
  const due = latestDue(s, f.now);
  if (due === null || due <= decided(s))
    return f.now >= Date.parse(s.until) && !open
      ? { act: "END", reason: "EXPIRED" }
      : null;
  const cursor = decided(s);
  const missed = (due - cursor) / (s.everyMinutes * minute) - 1;
  const latest = latestStart(s, due);
  const refused = f.refused.filter((d) => d > cursor && d < due).length;
  const earlier: Record<string, number> = {};
  if (refused) earlier.START_REFUSED = refused;
  if (missed > refused) earlier.NOT_SERVED = missed - refused;
  if (open)
    return { act: "SKIP", due, reasons: { ...earlier, PREVIOUS_OPEN: 1 } };
  if (f.now >= latest) {
    const reason = f.refused.includes(due) ? "START_REFUSED" : "NOT_SERVED";
    return {
      act: "SKIP",
      due,
      reasons: { ...earlier, [reason]: (earlier[reason] ?? 0) + 1 },
    };
  }
  return { act: "RUN", due, latest, earlier };
}

export function skip(
  s: Schedule,
  due: number,
  reasons: Record<string, number>,
): Schedule {
  const skipped = { ...s.skipped };
  for (const [k, n] of Object.entries(reasons))
    skipped[k] = (skipped[k] ?? 0) + n;
  return {
    ...s,
    cursor: iso(Math.max(due, decided(s))),
    skipped,
    lastSkip: { due: iso(due), reasons },
  };
}

// Stopping needs no code, so the record does not repeat how the consent arrived.
export function stopped(
  { confirmation: _, ...s }: Schedule,
  state: "HELD" | "ENDED",
  reason: string,
): Schedule {
  return { ...s, state, reason };
}

// New consent starts at the present. Instants that passed while the schedule
// was not active are neither run nor counted.
export function activated(
  s: Schedule,
  now: number,
  policyHash: string,
  custody: string,
): Schedule {
  return {
    ...s,
    state: "ACTIVE",
    reason: null,
    cursor: iso(Math.max(latestDue(s, now) ?? -Infinity, decided(s))),
    policyHash,
    custody,
  };
}
