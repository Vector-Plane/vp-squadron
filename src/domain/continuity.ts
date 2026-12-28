import type { Data, Entry } from "./record.js";
import type { MissionJournal } from "./journal.js";
import { schedule, type Graph } from "../graph/index.js";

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

// The journal has already checked predecessor, sequence, digest and parent.
// Compare against the prefix immediately before publication, never the moving tip.
export function checkpointIntegrity(records: Records, cp: Data): Integrity {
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

// A command in the control center owns exactly its current durable receipt.
// Never accept a user-supplied exemption or suppress another request.
function commandCounts(records: Records, own?: Entry) {
  const counts = new Map<string, number>();
  for (const [path, r] of records) {
    if (
      !path.startsWith("operations/center/") ||
      typeof r.spec.mission !== "string" ||
      r === own
    )
      continue;
    if (
      ["PENDING", "REVIEW_REQUIRED"].includes(r.spec.status) ||
      (r.spec.status === "PAUSE_REQUESTED" && r.spec.outcome !== "PAUSED")
    )
      counts.set(r.spec.mission, (counts.get(r.spec.mission) ?? 0) + 1);
  }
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

// One ordered projection per read, including when the center lists many missions.
export function continuityView(db: View) {
  const cut = new Map<string, Entry>();
  const latest = new Map<
    string,
    { cp: Data; integrity: Integrity; dag?: Entry }
  >();
  for (const {
    spec: { path, record },
  } of db.events) {
    if (record.kind === "Checkpoint") {
      const cp = record.spec;
      latest.set(cp.mission, {
        cp,
        integrity: checkpointIntegrity(cut, cp),
        dag: cut.get("missions/" + cp.mission + "/dag.yaml"),
      });
    } else if (
      path.startsWith("missions/") ||
      path.startsWith("operations/budgets/")
    )
      cut.set(path, record);
  }
  const commands = commandCounts(db.records);
  return (mission: string) => {
    const last = latest.get(mission);
    const cp = last?.cp;
    const state = db.records.get("missions/" + mission + "/mission.yaml")?.spec
      .state;
    const status = !last
      ? "MISSING"
      : last.integrity !== "CONSISTENT"
        ? last.integrity
        : stillBound(db.records, last.cp, last.dag)
          ? "CONSISTENT"
          : "STALE";
    const pending = commands.get(mission) ?? 0;
    const nextAction = pending
      ? "CHECK_COMMAND_RECEIPTS"
      : state === "PLANNING" && !last
        ? "REVIEW_PLAN"
        : status !== "CONSISTENT"
          ? "RECONCILE_CHECKPOINT"
          : state === "FINISHED"
            ? "REVIEW_EVIDENCE"
            : state === "SUSPENDED"
              ? "AWAIT_EXPLICIT_RESUME"
              : state === "BLOCKED"
                ? "REVIEW_BLOCKER"
                : "CHECK_WRITER_AND_PROGRESS";
    return {
      schemaVersion: 1,
      checkpoint: {
        status,
        sequence: cp?.sequence ?? null,
        reason: cp && phases.has(cp.reason) ? cp.reason : null,
      },
      unresolvedCommands: pending,
      nextAction,
      independentAcceptance: "UNKNOWN",
      externalEffects: "UNKNOWN",
      automaticDispatch: false,
    } as const;
  };
}
