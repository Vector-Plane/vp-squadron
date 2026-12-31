import { isGuided, notCounted } from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";

// Pure accounting of agent runs. All money is an integer of micro USD.

export const runRecords = "operations/agent-runs/";

export const bases = [
  // Reserved, but the journal change is not confirmed. Nothing has started.
  "INTENT",
  "RESERVED",
  // The run ended without a measured cost.
  "UNKNOWN",
  // Kept by an earlier build, which stored only the value.
  "UNRECORDED",
  "MEASURED",
  "DECLARED",
  "NOT_STARTED",
] as const;
// The work of an editor chat. Nobody can say what it cost. This one stays in
// the journal, because an earlier build refuses a private record that has it.
export const notMetered = "NOT_METERED";
type Basis = (typeof bases)[number] | typeof notMetered;

// What is known about the cost of one run, wherever it was recorded.
export interface Entry {
  run: string | null;
  agent: string | null;
  mission: string | null;
  task: string | null;
  // First event of the journal that reserved the run.
  origin: string | null;
  // Grows with every change of this run in any copy of the project.
  revision: number;
  basis: Basis;
  // Counted value: the reservation until a cost is known.
  microUsd: number;
  reservedMicroUsd: number;
  // The program stops itself at the call ceiling.
  capped: boolean;
  owner: { pid: number; start: string } | null;
  at: string | null;
  tokenCount: number | null;
  elapsedMs: number | null;
  failure: string | null;
}
export type Entries = Map<string, Entry>;
type Alive = (entry: Entry) => boolean;

export const maxMicroUsd = 1e15;
const amountOf = (value: unknown) =>
  Number.isSafeInteger(value) &&
  Number(value) >= 0 &&
  Number(value) <= maxMicroUsd
    ? Number(value)
    : null;
export const sum = (entries: Iterable<Entry>) =>
  [...entries].reduce((total, entry) => total + entry.microUsd, 0);

export const isSettled = ({ basis }: Entry) =>
  ["MEASURED", "DECLARED", "NOT_STARTED"].includes(basis);
// Every state that a run record can have. A later build can add another.
export const runStates: ReadonlySet<unknown> = new Set([
  "RESERVED",
  "DISPATCHED",
  "FAILED",
  "INCONCLUSIVE",
  "REJECTED",
  "REVIEW_REQUIRED",
]);
export const isActive = (entry: Entry, alive: Alive) =>
  ["INTENT", "RESERVED"].includes(entry.basis) && alive(entry);
// The program may have been charged, and nobody is left to say how much.
export const isUnresolved = (entry: Entry, alive: Alive) =>
  entry.basis === "UNKNOWN" || (entry.basis === "RESERVED" && !alive(entry));

// An unreadable cost is open, and an unreadable reservation exceeds every ceiling.
export function entryOf(spec: Data, origin: string, at: string | null): Entry {
  const cost = ["MEASURED", "DECLARED", "NOT_STARTED"].includes(spec.costBasis)
    ? amountOf(spec.costMicroUsd)
    : null;
  const guided = isGuided(spec);
  const reservedMicroUsd = guided
    ? 0
    : (amountOf(spec.reservedMicroUsd) ?? maxMicroUsd);
  const { pid, start } = spec.runner ?? {};
  const used = [spec.inputTokens, spec.outputTokens].map(amountOf);
  return {
    run: String(spec.run),
    agent: spec.agent ?? null,
    mission: spec.mission ?? null,
    task: spec.task ?? null,
    origin,
    revision: amountOf(spec.costRevision) ?? 0,
    basis: guided
      ? notMetered
      : cost !== null
        ? spec.costBasis
        : ["RESERVED", "DISPATCHED"].includes(spec.status)
          ? "RESERVED"
          : "UNKNOWN",
    microUsd: guided ? 0 : (cost ?? reservedMicroUsd),
    reservedMicroUsd,
    capped: spec.containment?.spend !== "NONE",
    owner: Number.isSafeInteger(pid) && start ? { pid, start } : null,
    at: spec.reservedAt ?? at,
    tokenCount: used.includes(null) ? null : used[0]! + used[1]!,
    elapsedMs: amountOf(spec.elapsedMs),
    failure: spec.failure ?? null,
  };
}

// The later revision wins, so an old copy cannot bring back an old value. At
// the same revision, doubt wins: an open cost and the higher value.
export function newer(a: Entry | undefined, b: Entry): Entry {
  if (!a) return b;
  if (a.revision !== b.revision) return a.revision > b.revision ? a : b;
  const rank = (e: Entry) =>
    ["RESERVED", "UNKNOWN"].includes(e.basis)
      ? 0
      : ["INTENT", "UNRECORDED"].includes(e.basis)
        ? 2
        : 1;
  return {
    ...(rank(a) <= rank(b) ? a : b),
    microUsd: Math.max(a.microUsd, b.microUsd),
  };
}

export interface Ceiling {
  level: "CALL" | "TASK" | "MISSION" | "PROJECT" | "OPERATOR";
  limitMicroUsd: number;
  committedMicroUsd: number;
}
const refusal = {
  CALL: "CALL_CEILING",
  TASK: "TASK_CEILING",
  MISSION: "MISSION_CEILING",
  PROJECT: "TOTAL_CEILING",
  OPERATOR: "OPERATOR_CEILING",
} as const;
// Every ceiling that the asked amount would pass, from the narrowest.
export const exceeded = (ceilings: Ceiling[], askedMicroUsd: number) =>
  ceilings
    .filter((c) => !(c.committedMicroUsd + askedMicroUsd <= c.limitMicroUsd))
    .map((c) => refusal[c.level]);
// Every leg and attempt of the task or mission counts. Settled or not.
export const committedBy = (
  entries: Iterable<Entry>,
  scope: { mission: string; task?: string },
) =>
  sum(
    [...entries].filter(
      (e) =>
        e.mission === scope.mission &&
        (scope.task === undefined || e.task === scope.task),
    ),
  );

export const usd = (value: number) => (value / 1e6).toFixed(6);
// Never a closed figure while one cost is open.
export function totals(entries: Iterable<Entry>, alive: Alive) {
  const all = [...entries];
  const part = (keep: (e: Entry) => boolean) => sum(all.filter(keep));
  const confirmed = {
    // The program's own figure. An estimate for a subscription login.
    measuredMicroUsd: part((e) => e.basis === "MEASURED"),
    declaredMicroUsd: part((e) => e.basis === "DECLARED"),
  };
  const unconfirmed = {
    inFlightMicroUsd: part((e) => isActive(e, alive)),
    unknownMicroUsd: part((e) => isUnresolved(e, alive)),
    interruptedBeforeStartMicroUsd: part(
      (e) => e.basis === "INTENT" && !alive(e),
    ),
    unrecordedMicroUsd: part((e) => e.basis === "UNRECORDED"),
  };
  const confirmedMicroUsd = sum(all.filter(isSettled));
  const unconfirmedMicroUsd = sum(all.filter((e) => !isSettled(e)));
  const complete = all.every(isSettled);
  const chats = all.filter((e) => e.basis === notMetered).length;
  const open = all.some((e) => !isSettled(e) && e.basis !== notMetered);
  return {
    runs: all.length,
    countedMicroUsd: confirmedMicroUsd + unconfirmedMicroUsd,
    confirmedMicroUsd,
    unconfirmedMicroUsd,
    confirmed,
    unconfirmed,
    // Runs of an editor chat. Their cost is unknown and not in any sum here.
    notMeteredRuns: chats,
    complete,
    summary:
      "US$ " +
      usd(confirmedMicroUsd) +
      " confirmed" +
      (open
        ? ", plus US$ " +
          usd(unconfirmedMicroUsd) +
          " reserved without confirmation. The real cost can be higher"
        : "") +
      (chats ? ". " + notCounted : ""),
  };
}

// A count that the program did not give stays null. It is never zero.
export interface ModelUsage {
  model: string | null;
  freshInputTokens: number | null;
  cacheWriteTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
}
export const categories = [
  "freshInputTokens",
  "cacheWriteTokens",
  "cacheReadTokens",
  "outputTokens",
] as const;
const tally = (values: (number | null)[]) => {
  const known = values.filter((n) => n !== null);
  return {
    known: known.length ? known.reduce((a, b) => a + b, 0) : null,
    missing: values.length - known.length,
  };
};

// Journal records of runs that may have used tokens.
export function tokensOf(specs: Data[]) {
  const used = specs.filter((s) => s.costBasis !== "NOT_STARTED");
  interface Group {
    agent: string;
    model: string | null;
    basis: string;
    rows: ModelUsage[];
  }
  const groups = new Map<string, Group>();
  for (const spec of used) {
    const named: string[] = spec.modelsReported ?? [];
    const rows: ModelUsage[] = spec.modelUsage?.length
      ? spec.modelUsage
      : [
          {
            model: named.length === 1 ? named[0] : null,
            freshInputTokens: spec.freshInputTokens ?? null,
            cacheWriteTokens: spec.cacheWriteTokens ?? null,
            cacheReadTokens: spec.cacheReadTokens ?? null,
            outputTokens: spec.outputTokens ?? null,
          },
        ];
    for (const row of rows) {
      // Without a name from the program, only the request is known.
      const basis = row.model === null ? "REQUESTED" : "REPORTED";
      const model = row.model ?? spec.model ?? null;
      const key = JSON.stringify([spec.agent, model, basis]);
      const group: Group = groups.get(key) ?? {
        agent: spec.agent,
        model,
        basis,
        rows: [],
      };
      group.rows.push(row);
      groups.set(key, group);
    }
  }
  const ofRuns = (name: string) =>
    tally(used.map((s) => amountOf(s[name] ?? null)));
  return {
    runs: used.length,
    // Input includes both cache categories.
    inputTokens: ofRuns("inputTokens"),
    ...Object.fromEntries(categories.map((name) => [name, ofRuns(name)])),
    // The program's own division. Do not add it to the totals of the runs.
    byModel: [...groups.values()].map(({ rows, ...group }) => ({
      ...group,
      ...Object.fromEntries(
        categories.map((name) => [
          name,
          tally(rows.map((row) => amountOf(row[name]))),
        ]),
      ),
    })),
  };
}

export const windows = { "5h": 5 * 3600_000, "7d": 7 * 86400_000 } as const;
export interface Quota {
  agent: string;
  window: keyof typeof windows;
  calls: number;
}
// Local count only. The provider can count other use of the same account.
export function quotas(
  entries: Iterable<Entry>,
  declared: Quota[],
  now: number,
) {
  const calls = [...entries].filter(
    (e) => !["INTENT", "NOT_STARTED"].includes(e.basis),
  );
  return ["claude", "codex"].flatMap((agent) =>
    (Object.keys(windows) as (keyof typeof windows)[]).map((window) => {
      const own = calls.filter((e) => e.agent === agent);
      // A time after now means a changed clock. It still counts.
      const inside = own.filter(
        (e) => e.at !== null && Date.parse(e.at) > now - windows[window],
      );
      const limit =
        declared.find((q) => q.agent === agent && q.window === window)?.calls ??
        null;
      const exhaustedAt =
        inside
          .filter((e) => e.failure === "QUOTA")
          .map((e) => e.at!)
          .sort()
          .at(-1) ?? null;
      return {
        agent,
        window,
        calls: inside.length,
        tokens: tally(inside.map((e) => e.tokenCount)),
        elapsedMs: inside.reduce((t, e) => t + (e.elapsedMs ?? 0), 0),
        limitBasis: exhaustedAt
          ? "OBSERVED"
          : limit === null
            ? "UNKNOWN"
            : "DECLARED",
        limitCalls: limit,
        exhaustedAt,
        percent:
          limit === null || exhaustedAt
            ? null
            : Math.floor((inside.length * 100) / limit),
      };
    }),
  );
}
// Runs without an agent or a time cannot be placed in a window.
export const undated = (entries: Iterable<Entry>) =>
  [...entries].filter((e) => e.agent === null || e.at === null).length;
