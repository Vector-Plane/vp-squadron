import type { Data, Entry } from "./record.js";
import type { MissionJournal } from "./journal.js";
import { schedule, type Graph } from "../graph/index.js";
import { mayStillSend } from "./chat.js";
import {
  attemptMissing,
  leakedLogin,
  matchesTaskRun,
  openRun,
  runPath,
} from "./execution.js";

type Records = ReadonlyMap<string, Entry>;
type View = Pick<MissionJournal, "records" | "events">;
type Integrity = "CONSISTENT" | "UNSUPPORTED" | "INCONSISTENT";
const equal = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

const phases = new Map([
  ["START", "RUNNING"],
  ["RECOVERY_COMPLETED", "RUNNING"],
  ["WAVE", "RUNNING"],
  ["PAUSED", "SUSPENDED"],
  ["ESCALATED", "BLOCKED"],
  ["BUDGET_EXHAUSTED", "BLOCKED"],
  ["FINISHED", "FINISHED"],
  ["RECOVERED_FINALIZATION", "FINISHED"],
]);

function validUsage(u: Data, graph: Graph, mission: string) {
  if (
    u.mission !== mission ||
    !u.attempts ||
    typeof u.attempts !== "object" ||
    Array.isArray(u.attempts) ||
    ![u.started, u.capacity, u.attemptLimit, u.wallLimitMs].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    !Number.isSafeInteger(u.recoveryReserveMs) ||
    u.recoveryReserveMs < 0 ||
    u.recoveryReserveMs >= u.wallLimitMs ||
    // Absent on records written before pauses were measured.
    (u.pausedMs !== undefined &&
      (!Number.isSafeInteger(u.pausedMs) || u.pausedMs < 0))
  )
    return false;
  const attempts = Object.values<Data>(u.attempts);
  const tasks = new Set(graph.tasks.map((t) => t.id));
  return (
    u.charged === attempts.length &&
    u.charged <= u.attemptLimit &&
    u.reserved === attempts.filter((a) => a?.status === "RESERVED").length &&
    u.reserved <= u.capacity &&
    attempts.every(
      (a) =>
        a &&
        tasks.has(a.task) &&
        typeof a.session === "string" &&
        a.session.length > 0 &&
        a.units === 1 &&
        Number.isSafeInteger(a.started) &&
        a.started > 0 &&
        a.worker === "native-local" &&
        ["RESERVED", "INTERRUPTED", "OBSERVED", "REJECTED", "UNMET"].includes(
          a.status,
        ),
    )
  );
}

const sessionPhases = new Map([
  ["SUSPENDED", "PAUSED"],
  ["FINISHED", "COMPLETED"],
  ["BLOCKED", "FAILED"],
  ["RUNNING", "ACTIVE"],
  ["VERIFYING", "ACTIVE"],
]);

export const runs = "operations/agent-runs/";
function runsOf(records: Records, mission: string) {
  const own: Data[] = [];
  for (const [path, { spec }] of records)
    if (path.startsWith(runs) && spec.mission === mission) own.push(spec);
  return own;
}
// Agent calls of one mission whose result or cost is not known yet.
export const openRuns = (records: Records, mission: string): string[] =>
  runsOf(records, mission)
    .filter(openRun)
    .map((spec) => String(spec.run));

// Whether a suspended mission waits for a decision or was paused on request.
// Null when the last run left no suspension. Earlier builds recorded every
// suspension as a pause, and it still reads as one.
export function suspension(
  checkpoint: Data | undefined,
): "PAUSED" | "WAITING" | null {
  if (checkpoint?.reason !== "PAUSED") return null;
  return checkpoint.suspension === "WAITING" ? "WAITING" : "PAUSED";
}

// The journal has already checked predecessor, sequence, digest and parent.
// Compare against the prefix immediately before publication, never the moving tip.
// A caller that checks many checkpoints passes the agent runs of that prefix, so
// they are not searched among all records each time.
export function checkpointIntegrity(
  records: Records,
  cp: Data,
  agentRuns = records,
): Integrity {
  if (
    cp.protocol !== "3.0.0" ||
    cp.executor !== "native-local" ||
    (cp.cutVersion !== undefined && cp.cutVersion !== 1) ||
    !cp.lockDigest ||
    !cp.resourceUsage ||
    !phases.has(cp.reason)
  )
    return "UNSUPPORTED";
  const base = "missions/" + cp.mission + "/";
  const get = (key: string) => records.get(base + key + ".yaml")?.spec;
  const plan = get("mission");
  const session = get("sessions/" + cp.session);
  const dag = get("dag") as Graph | undefined;
  const usage = records.get("operations/budgets/" + cp.mission + ".yaml");
  if (
    !plan ||
    !session ||
    !dag ||
    usage?.kind !== "Budget" ||
    plan.session !== cp.session ||
    session.session !== cp.session ||
    session.mission !== cp.mission ||
    plan.fingerprint !== cp.fingerprint ||
    plan.revision !== cp.revision ||
    get("locks")?.digest !== cp.lockDigest ||
    !equal(get("loop"), cp.budget) ||
    !equal(usage.spec, cp.resourceUsage) ||
    !validUsage(usage.spec, dag, cp.mission) ||
    !Number.isSafeInteger(cp.lease?.fence) ||
    cp.lease.fence < 1 ||
    !Array.isArray(cp.ambiguous) ||
    cp.ambiguous.length !== 0 ||
    !equal(cp.openRuns ?? [], openRuns(agentRuns, cp.mission)) ||
    !(
      plan.state === phases.get(cp.reason) ||
      (cp.reason === "WAVE" && plan.state === "VERIFYING")
    )
  )
    return "INCONSISTENT";
  if (session.state !== sessionPhases.get(plan.state)) return "INCONSISTENT";
  if (
    cp.reason === "WAVE" &&
    (cp.cutVersion === 1 || cp.waveIndex !== undefined)
  ) {
    const wave = schedule(dag).waves[cp.waveIndex];
    const completed = new Set(cp.completed);
    if (
      !Number.isSafeInteger(cp.waveIndex) ||
      !wave ||
      !wave.every((id) => completed.has(id))
    )
      return "INCONSISTENT";
  }
  const attempts = dag.tasks.map((t) => get("tasks/" + t.id));
  const done: string[] = [],
    pending: string[] = [];
  for (const [i, t] of attempts.entries()) {
    if (!t || t.task !== dag.tasks[i].id || t.mission !== cp.mission)
      return "INCONSISTENT";
    (t.state === "COMPLETED" ? done : pending).push(t.task);
  }
  return equal(cp.attempts, attempts) &&
    equal(cp.completed, done) &&
    equal(cp.pending, pending) &&
    !(plan.state === "FINISHED" && pending.length)
    ? "CONSISTENT"
    : "INCONSISTENT";
}

// The only list of command receipt states. A state that is not listed is
// unknown. A caller that needs a settled receipt must compare with SETTLED,
// because openCommand is also false for an unknown state.
const openStates = new Set(["PENDING", "REVIEW_REQUIRED"]);
const settledStates = new Set([
  "RECORDED",
  "REJECTED",
  "BLOCKED",
  "PLANNING",
  "RUNNING",
  "SUSPENDED",
  "VERIFYING",
  "FINISHED",
  "CANCELLED",
  "INTERRUPTED",
]);

export function commandPhase(receipt: Data): "OPEN" | "SETTLED" | "UNKNOWN" {
  const { status, outcome } = receipt;
  if (status === "PAUSE_REQUESTED")
    return outcome === "PAUSED" ? "SETTLED" : "OPEN";
  if (openStates.has(status)) return "OPEN";
  return settledStates.has(status) ? "SETTLED" : "UNKNOWN";
}

export function openCommand(path: string, r: Entry) {
  return (
    path.startsWith("operations/center/") &&
    typeof r.spec.mission === "string" &&
    commandPhase(r.spec) === "OPEN"
  );
}

// Last sequence that came from the source in the latest released import, or 0.
// Later local records say nothing about what the source did with a request it
// received up to here.
export function importedThrough(events: readonly Entry[]): number {
  const released = events.findLast((e) => e.spec.action === "CUSTODY_RELEASED");
  return released?.spec.record.spec.import.sequence ?? 0;
}

// A receipt first recorded at the source of an imported copy. Only the operator
// can close it, because the source may have continued after the copy was taken.
export function importedCommand(events: readonly Entry[], path: string) {
  const { sequence } = events.find((e) => e.spec.path === path)!.spec;
  return sequence <= importedThrough(events);
}

// The run or resume that a pause was aimed at. A request turns PENDING again for
// each execution it starts, and no other request can while that one holds the
// writer lease. So the latest PENDING one before the pause owns it.
export function pausedCommand(events: readonly Entry[], pause: string) {
  const first = events.findIndex((e) => e.spec.path === pause);
  const { mission } = events[first].spec.record.spec;
  return events.slice(0, first).findLast(({ spec: { path, record } }) => {
    const { spec } = record;
    return (
      path.startsWith("operations/center/") &&
      spec.mission === mission &&
      ["run", "resume"].includes(spec.action) &&
      spec.status === "PENDING"
    );
  })?.spec.path as string | undefined;
}

// A command owns exactly its current durable receipt, whether the control
// center or the supervisor issued it.
// Never accept a user-supplied exemption or suppress another request.
function commandCounts(records: Records, own?: Entry) {
  const counts = new Map<string, number>();
  for (const [path, r] of records)
    if (r !== own && openCommand(path, r))
      counts.set(r.spec.mission, (counts.get(r.spec.mission) ?? 0) + 1);
  return counts;
}

export function unresolvedCommands(
  records: Records,
  mission: string,
  own?: Entry,
) {
  return commandCounts(records, own).get(mission) ?? 0;
}

function stillBound(records: Records, cp: Data, dag: Entry | undefined) {
  const base = "missions/" + cp.mission + "/";
  const get = (key: string) => records.get(base + key + ".yaml")?.spec;
  const plan = get("mission");
  const usage = records.get("operations/budgets/" + cp.mission + ".yaml")?.spec;
  const before = cp.resourceUsage;
  const session = get("sessions/" + cp.session);
  return (
    plan &&
    session &&
    session.session === cp.session &&
    session.mission === cp.mission &&
    sessionPhases.has(plan.state) &&
    session.state === sessionPhases.get(plan.state) &&
    (plan.state !== "BLOCKED" || phases.get(cp.reason) === "BLOCKED") &&
    plan.session === cp.session &&
    plan.revision === cp.revision &&
    plan.fingerprint === cp.fingerprint &&
    cp.lockDigest === get("locks")?.digest &&
    equal(cp.budget, get("loop")) &&
    records.get(base + "dag.yaml") === dag &&
    dag &&
    usage &&
    validUsage(usage, dag.spec as Graph, cp.mission) &&
    [
      "mission",
      "started",
      "capacity",
      "attemptLimit",
      "wallLimitMs",
      "recoveryReserveMs",
    ].every((k) => before[k] === usage[k]) &&
    (before.pausedMs ?? 0) <= (usage.pausedMs ?? 0) &&
    Object.entries<Data>(before.attempts).every(([key, a]) => {
      const current = usage.attempts[key];
      return (
        current &&
        current.task === a.task &&
        current.units === a.units &&
        current.started === a.started &&
        (["RESERVED", "INTERRUPTED"].includes(a.status) || equal(a, current))
      );
    }) &&
    cp.completed.every(
      (id: string) => get("tasks/" + id)?.state === "COMPLETED",
    ) &&
    (plan.state !== "SUSPENDED" || cp.reason === "PAUSED") &&
    (plan.state !== "FINISHED" || phases.get(cp.reason) === "FINISHED")
  );
}

// Commits of a writer that died between a checkpoint and the next one, in order.
const commits = new Map([
  // Current format, written by Maestro.run: admission, new session, takeover.
  ["Budget:PREFLIGHT", "b"],
  ["Budget:RECOVERING", "b"],
  ["Budget:SUSPENDED", "b"],
  ["Session:CREATED", "c"],
  ["Session:INTERRUPTED Mission:SUSPENDED Session:CREATED", "t"],
  // Legacy format. Before 3e68cda a takeover, run, activation and pause were
  // committed ahead of their checkpoint. Nothing writes these shapes anymore.
  ["Session:INTERRUPTED Mission:SUSPENDED", "i"],
  ["Mission:RUNNING Session:CREATED Budget:ACTIVE", "r"],
  ["Mission:RUNNING Session:CREATED Budget:RECOVERING", "r"],
  ["Session:ACTIVE", "a"],
  ["Mission:SUSPENDED Session:PAUSED Budget:SUSPENDED", "p"],
]);
const started = /^(?:bc?)*ra?(?:b[ct]?)*$/;
const continued = /^(?:p|ra?|i(?:ra?)?|t)(?:b[ct]?)*$/;

// Accept later records only when they are exactly those transitions, each one
// changing nothing else, on top of a prefix that was still bound.
function interruptedTransition(
  events: View["events"],
  mission: string,
  last?: { cp: Data; dag?: Entry },
) {
  const base = "missions/" + mission + "/";
  const budget = "operations/budgets/" + mission + ".yaml";
  const own = events.filter(
    ({ spec: { path } }) => path.startsWith(base) || path === budget,
  );
  const batches: Entry[][] = [];
  for (const e of own) {
    const open = batches.at(-1);
    if (open && open[0].spec.correlation === e.spec.correlation) open.push(e);
    else batches.push([e]);
  }
  const has = (batch: Entry[], path: string) =>
    batch.some((e) => e.spec.path === path);
  const first = batches.findIndex(
    (b) =>
      has(b, base + "mission.yaml") &&
      (!last || b[0].spec.sequence > last.cp.sequence),
  );
  if (first < 0) return false;
  // Without a checkpoint the prefix is the plan itself.
  const start = last ? first : first + 1;
  const cut = new Map<string, Entry>();
  for (const e of batches.slice(0, start).flat())
    cut.set(e.spec.path, e.spec.record);
  if (last && !stillBound(cut, last.cp, last.dag)) return false;
  const plan = () => cut.get(base + "mission.yaml")!.spec;
  if (!last && plan().state !== "PLANNING") return false;

  let sequence = "";
  for (const batch of batches.slice(start)) {
    const kind = commits.get(
      batch
        .map(
          ({ spec: { record: r } }) =>
            r.kind + ":" + (r.kind === "Budget" ? r.spec.status : r.spec.state),
        )
        .join(" "),
    );
    if (!kind) return false;
    sequence += kind;
    const before = plan();
    for (const {
      spec: { path, record },
    } of batch) {
      const prior = cut.get(path)?.spec;
      const next = record.spec;
      if (record.kind === "Budget") {
        if (!onlyInterrupts(cut.get(path), record)) return false;
      } else if (record.kind === "Mission") {
        const { state, session } = next;
        if (!equal({ ...prior, state, session }, next)) return false;
      } else if (
        path !== base + "sessions/" + next.session + ".yaml" ||
        next.mission !== mission ||
        !equal(
          prior
            ? { ...prior, state: next.state }
            : {
                state: "CREATED",
                mission,
                executor: "local-read-only",
                routing: next.routing,
                session: next.session,
              },
          next,
        ) ||
        next.routing?.selected !== "local-ast" ||
        (next.state === "INTERRUPTED" && next.session !== before.session)
      )
        return false;
      cut.set(path, record);
    }
    // The last session record of these commits belongs to the mission's writer.
    if (
      "rapt".includes(kind) &&
      batch.findLast((e) => e.spec.record.kind === "Session")!.spec.record.spec
        .session !== plan().session
    )
      return false;
  }
  const dag = cut.get(base + "dag.yaml");
  const usage = cut.get(budget)?.spec;
  return !!(
    (last ? continued : started).test(sequence) &&
    dag &&
    usage &&
    validUsage(usage, dag.spec as Graph, mission)
  );
}

// Admission, takeover and pause close open reservations and charge nothing.
// Paused time grows only while a recorded pause was open.
function onlyInterrupts(prior: Entry | undefined, record: Entry) {
  const usage = record.spec;
  if (!prior)
    return (
      equal([usage.attempts, usage.charged, usage.reserved], [{}, 0, 0]) &&
      equal([usage.providerCost, usage.modelTokens], [null, null]) &&
      usage.networkRequests === 0 &&
      !usage.pausedMs
    );
  const before = prior.spec;
  const open =
    before.status === "SUSPENDED"
      ? Date.parse(record.metadata.createdAt) -
        Date.parse(prior.metadata.createdAt)
      : 0;
  const added = (usage.pausedMs ?? 0) - (before.pausedMs ?? 0);
  const keys = Object.keys(before.attempts);
  return (
    added >= 0 &&
    added <= Math.max(0, open) &&
    equal(
      {
        ...before,
        attempts: usage.attempts,
        reserved: 0,
        elapsedMs: usage.elapsedMs,
        pausedMs: usage.pausedMs,
        status: usage.status,
      },
      usage,
    ) &&
    equal(keys, Object.keys(usage.attempts)) &&
    keys.every((k) => {
      const a = before.attempts[k];
      const b = usage.attempts[k];
      return (
        equal(a, b) ||
        (a.status === "RESERVED" &&
          equal({ ...a, status: "INTERRUPTED", ended: b.ended }, b))
      );
    })
  );
}

const resumable = new Set(["RUNNING", "SUSPENDED", "BLOCKED", "VERIFYING"]);

// A pause can be recorded in the same cut as a terminal task failure.
export const taskBlocksResume = (task: Data) =>
  task.state === "BLOCKED" || attemptMissing(task);

export function hasBlockedTask(records: Records, mission: string) {
  const base = "missions/" + mission + "/";
  const graph = records.get(base + "dag.yaml")?.spec as Graph;
  return graph.tasks.some(({ id }) =>
    taskBlocksResume(records.get(base + "tasks/" + id + ".yaml")?.spec ?? {}),
  );
}

// The only rule for whether an explicit resume can continue a mission. Leases,
// open receipts, policy and budget are separate admission checks.
function resumeRefusal(records: Records, mission: string, checkpoint: string) {
  const base = "missions/" + mission + "/";
  const get = (key: string) => records.get(base + key + ".yaml")?.spec;
  if (!resumable.has(get("mission")?.state)) return "MISSION_STATE";
  if (!["CONSISTENT", "INTERRUPTED"].includes(checkpoint)) return "CHECKPOINT";
  return hasBlockedTask(records, mission) ? "TASK_BLOCKED" : null;
}

// A safety stop can be recorded before the mission reaches BLOCKED.
// Keep receipt and checkpoint recovery first. This hint grants no authority.
export function exposureRecorded(records: Records, mission: string) {
  const base = "missions/" + mission + "/";
  const graph = records.get(base + "dag.yaml")?.spec as Graph | undefined;
  return graph?.tasks.some(({ id }) => {
    const task = records.get(base + "tasks/" + id + ".yaml")?.spec;
    // ASSIGNED can carry a project-wide refusal before any run was reserved.
    if (
      task?.reason === "LOGIN_LEAKED" &&
      ["REVIEWING", "VERIFYING", "RETRYING", "IMPLEMENTED", "BLOCKED"].includes(
        task.state,
      )
    )
      return true;
    // A held result can predate the task marker on older journals.
    if (!task?.hold || !task.run || ["READY", "ASSIGNED"].includes(task.state))
      return false;
    const run = records.get(runPath(task.run))?.spec;
    return (
      !!run &&
      run.run === task.run &&
      matchesTaskRun(records, mission, id, task.attemptId, run) &&
      leakedLogin(run)
    );
  });
}

// One ordered projection per read, including when the center lists many missions.
export function continuityView(db: View) {
  const cut = new Map<string, Entry>();
  const latest = new Map<
    string,
    { cp: Data; integrity: Integrity; dag?: Entry }
  >();
  const agentRuns = new Map<string, Entry>();
  // Replay has checked every cut. Only the last one describes a mission.
  const final = new Map<string, Entry>();
  for (const { spec } of db.events)
    if (spec.record.kind === "Checkpoint")
      final.set(spec.record.spec.mission, spec.record);
  for (const {
    spec: { path, record },
  } of db.events) {
    if (record.kind === "Checkpoint") {
      const cp = record.spec;
      if (final.get(cp.mission) !== record) continue;
      latest.set(cp.mission, {
        cp,
        integrity: checkpointIntegrity(cut, cp, agentRuns),
        dag: cut.get("missions/" + cp.mission + "/dag.yaml"),
      });
    } else if (
      path.startsWith("missions/") ||
      path.startsWith("operations/budgets/") ||
      path.startsWith(runs)
    ) {
      cut.set(path, record);
      if (path.startsWith(runs)) agentRuns.set(path, record);
    }
  }
  const commands = commandCounts(db.records);
  const known = new Map(
    [...db.records].filter(([path]) => path.startsWith(runs)),
  );
  return (mission: string) => {
    const last = latest.get(mission);
    const cp = last?.cp;
    const state = db.records.get("missions/" + mission + "/mission.yaml")?.spec
      .state;
    const recorded = !last
      ? "MISSING"
      : last.integrity !== "CONSISTENT"
        ? last.integrity
        : stillBound(db.records, last.cp, last.dag)
          ? "CONSISTENT"
          : "STALE";
    const status =
      (recorded === "STALE" || (!last && state && state !== "PLANNING")) &&
      interruptedTransition(db.events, mission, last)
        ? "INTERRUPTED"
        : recorded;
    const pending = commands.get(mission) ?? 0;
    const refusal = resumeRefusal(db.records, mission, status);
    const nextAction = pending
      ? "CHECK_COMMAND_RECEIPTS"
      : state === "PLANNING" && !last
        ? "REVIEW_PLAN"
        : status !== "CONSISTENT" && status !== "INTERRUPTED"
          ? "RECONCILE_CHECKPOINT"
          : state === "FINISHED"
            ? "REVIEW_EVIDENCE"
            : refusal === "TASK_BLOCKED" ||
                state === "BLOCKED" ||
                (state === "SUSPENDED" && exposureRecorded(db.records, mission))
              ? "REVIEW_BLOCKER"
              : state === "SUSPENDED"
                ? "AWAIT_EXPLICIT_RESUME"
                : "CHECK_WRITER_AND_PROGRESS";
    return {
      schemaVersion: 1,
      checkpoint: {
        status,
        sequence: cp?.sequence ?? null,
        reason: cp && phases.has(cp.reason) ? cp.reason : null,
      },
      unresolvedCommands: pending,
      resumeRefusal: refusal,
      nextAction,
      independentAcceptance: "UNKNOWN",
      externalEffects: !runsOf(known, mission).length
        ? "NONE"
        : runsOf(known, mission).some(mayStillSend)
          ? "OPEN"
          : "SETTLED",
      automaticDispatch: false,
    } as const;
  };
}

// Decide what an open receipt's request did, from the journal alone. The caller
// must first establish that no writer lease is live. An open receipt blocks
// every other dispatch, so later mission records belong to its own request.
// Null means the journal cannot prove a result.
export function commandOutcome(db: View, path: string, takeover: boolean) {
  if (importedCommand(db.events, path)) return null;
  const { mission, action, recovers } = db.records.get(path)!.spec;
  const base = "missions/" + mission + "/";
  const first = db.events.findIndex((e) => e.spec.path === path) + 1;
  // A session that was only created has not changed the mission or any task.
  const executed = db.events.some(
    ({ spec: { sequence, path: p, record: r } }) =>
      sequence > first &&
      p.startsWith(base) &&
      !(r.kind === "Session" && r.spec.state === "CREATED"),
  );
  // Rejecting a recovery would also discard the execution it recovers.
  if (action !== "pause" && !recovers && !executed) return "REJECTED";
  const state = db.records.get(base + "mission.yaml")?.spec.state;
  if (action === "plan") return state ? "RECORDED" : "BLOCKED";
  const { checkpoint, resumeRefusal } = continuityView(db)(mission);
  if (
    ["SUSPENDED", "FINISHED", "BLOCKED"].includes(state) &&
    checkpoint.status === "CONSISTENT" &&
    checkpoint.sequence! > first
  )
    return String(state);
  // A blocked task only refuses the resume. The execution still ended here.
  return takeover && (!resumeRefusal || resumeRefusal === "TASK_BLOCKED")
    ? "INTERRUPTED"
    : null;
}
