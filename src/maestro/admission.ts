import { missionRegistry, requireSource } from "./source.js";
import { route } from "../agents/index.js";
import { budget, lock } from "../assurance/planning.js";
import { continuityView, unresolvedCommands } from "../domain/continuity.js";
import { deliveries, unsettled } from "../domain/delivery.js";
import {
  isAgentTask,
  lostAttempt,
  type AgentSupport,
} from "../domain/execution.js";
import type { Change, Lease, MissionJournal } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import {
  type collect,
  commit,
  projections,
  settings,
} from "../intelligence/registry.js";
import { check } from "../policies/files.js";
import type { Loop } from "./index.js";
import type { PauseSignal } from "./pause.js";

// The records of one mission. Maestro implements it.
export interface MissionRecords {
  readonly name: string;
  readonly base: string;
  get(key: string): Data;
  change(key: string, kind: string, data: Data, action?: string): Change;
}

// What one execution holds from its lease until it ends.
export interface Execution {
  readonly db: MissionJournal;
  readonly records: MissionRecords;
  readonly lease: Lease;
  readonly funds: ReturnType<typeof budget>;
  readonly pause: PauseSignal;
  readonly resume: boolean;
  readonly agents?: AgentSupport;
}

export interface Admitted extends Execution {
  // The mission as it was when this execution was admitted.
  readonly sourceBinding: ReturnType<typeof requireSource>;
  readonly mission: Data;
  readonly graph: Graph;
  readonly loop: Loop;
  readonly pins: Data;
  readonly prior: Data;
  readonly registry: ReturnType<typeof collect>;
  readonly maxPackItems: number;
  readonly routing: ReturnType<typeof route>;
  // Refuses when a pinned skill, plugin or policy changed since the plan.
  recheck(): void;
}

const inventory = "discovery/inventory.yaml";

type Subject = Pick<Execution, "db" | "records" | "resume" | "agents">;

function permit({ db, records: { name }, resume }: Subject, mission: Data) {
  check(
    resume
      ? continuityView(db)(name).resumeRefusal !== "MISSION_STATE"
      : mission.state === "PLANNING",
    "Check mission state or use resume",
  );
  const scope = { mission: name };
  const decision = enforce(
    db,
    resume ? "mission.resume" : "mission.run",
    name,
    scope,
  );
  requireSource(db, scope, decision);
  enforce(db, "docs.read", name, scope);
  return decision;
}

function checkProgress({ db, records: { name }, resume }: Subject) {
  const refusal = resume ? continuityView(db)(name).resumeRefusal : null;
  check(
    refusal !== "TASK_BLOCKED" && (resume || !lostAttempt(db.records, name)),
    "Escalated. Review the blocker and create a new mission ID",
  );
  check(
    !refusal,
    "Checkpoint missing, stale or incomplete. Reconcile before resume",
  );
}

function checkPause({ resume }: Subject, pause: PauseSignal) {
  check(
    !pause.pending(),
    resume
      ? "Pause requested while the mission was starting. Nothing ran. Use mission resume to continue"
      : "Pending pause requires reconciliation",
  );
}

function checkDeliveries({ db }: Subject) {
  check(
    !deliveries(db.records).some((d) => unsettled(d.delivery)),
    "A delivery stopped before its commit was confirmed. Use delivery status, then delivery reconcile. Nothing ran",
  );
}

function checkReceipt(
  { db, records: { name }, resume }: Subject,
  receipt: Entry,
) {
  check(
    receipt === db.events.at(-1)?.spec.record &&
      receipt.spec.category === "control-command" &&
      receipt.spec.status === "PENDING" &&
      receipt.spec.mission === name &&
      receipt.spec.action === (resume ? "resume" : "run"),
    "Mismatched command receipt",
  );
}

function checkCommands({ db, records: { name } }: Subject, receipt?: Entry) {
  check(
    unresolvedCommands(db.records, name, receipt) === 0,
    "Unresolved command. Check mission status. Use mission resume to take over an interrupted run, or restart the supervisor or Workbench that issued it. Use recovery settle for a receipt from an imported copy",
  );
}

// Every refusal here keeps the mission as it is.
function checkAgents({ records: { name }, agents }: Subject, { tasks }: Graph) {
  if (!tasks.some(isAgentTask)) return;
  check(
    agents,
    "This command cannot run agent tasks. Use mission run or mission resume",
  );
  // A provider without a place would hold back the tasks of every other one.
  const named = tasks.filter(isAgentTask).flatMap((t) => t.agent.providers);
  for (const provider of named) {
    const places = agents.limits?.concurrent?.(provider) ?? 1;
    check(
      Number.isSafeInteger(places) && places > 0,
      "Allow at least one call at a time for " + provider + ". Nothing ran",
    );
  }
  const active = agents.book.active(name);
  check(
    !active.length,
    "Another process still runs agent call " +
      active[0] +
      ". Wait for it to end. Nothing ran",
  );
}

function checkFunds(funds: Execution["funds"]) {
  check(
    funds.remaining() > 0,
    "Mission wall budget exhausted. Review scope and replan.",
  );
}

function checkPins(pins: Data, live: ReturnType<typeof lock>) {
  check(
    live.status === "RESOLVED" && pins.digest === live.digest,
    "Locked skill, plugin or policy changed. Agent limits, prompts and the request count too. Use mission drift to see the difference. Restore the planned version to continue this mission, or plan a new one",
  );
}

function pinCheck(
  { db, records: { name } }: Execution,
  graph: Graph,
  pins: Data,
) {
  return () => {
    enforce(db, "docs.read", name, { mission: name });
    checkPins(pins, lock(db, graph, name));
  };
}

function checkWorkspace(
  mission: Data,
  prior: Data | undefined,
  { current }: ReturnType<typeof collect>,
): asserts prior is Data {
  check(
    prior &&
      prior.revision === mission.revision &&
      current.revision === mission.revision &&
      current.fingerprint === mission.fingerprint &&
      prior.fingerprint === mission.fingerprint,
    "Workspace drift. Reconcile and plan a new mission",
  );
}

// Reads the workspace again and compares it with the plan and the inventory.
function observeWorkspace(
  { db, lease, records }: Execution,
  mission: Data,
  binding: ReturnType<typeof requireSource>,
) {
  const prior = db.records.get(inventory)?.spec;
  const registry = missionRegistry(db, records.name, binding);
  const maxPackItems = settings(db.root).maxPackItems;
  db.heartbeat(lease, 30000);
  checkWorkspace(mission, prior, registry);
  return { prior, registry, maxPackItems };
}

export type Gate =
  | "PERMIT"
  | "PROGRESS"
  | "PAUSE"
  | "DELIVERY"
  | "COMMANDS"
  | "AGENTS"
  | "BUDGET"
  | "LOCKS"
  | "SETTINGS"
  | "WORKSPACE";

// Runs the checks of admit without a lease or a write, and reports every
// refusal instead of the first. A new check in admit belongs here too.
export function examine(
  subject: Subject,
  funds: Execution["funds"],
  pause: PauseSignal,
) {
  const { db, records } = subject;
  const mission = records.get("mission");
  const refusals = new Map<Gate, string>();
  const probe = <T>(gate: Gate, run: () => T): T | null => {
    try {
      return run();
    } catch (error) {
      refusals.set(gate, error instanceof Error ? error.message : gate);
      return null;
    }
  };
  probe("PERMIT", () => permit(subject, mission));
  probe("PROGRESS", () => checkProgress(subject));
  probe("PAUSE", () => checkPause(subject, pause));
  probe("DELIVERY", () => checkDeliveries(subject));
  probe("COMMANDS", () => checkCommands(subject));
  const graph = records.get("dag") as Graph;
  probe("AGENTS", () => checkAgents(subject, graph));
  probe("BUDGET", () => checkFunds(funds));
  const locks = probe("LOCKS", () => lock(db, graph, records.name));
  if (locks) probe("LOCKS", () => checkPins(records.get("locks"), locks));
  probe("SETTINGS", () => settings(db.root));
  // A denied inventory also denies reading the source.
  const registry = probe("WORKSPACE", () => {
    enforce(db, "inventory", records.name, { mission: records.name });
    return missionRegistry(db, records.name);
  });
  const prior = db.records.get(inventory)?.spec;
  if (registry)
    probe("WORKSPACE", () => {
      checkWorkspace(mission, prior, registry);
    });
  return { refusals, locks, source: registry?.current ?? null, prior };
}

// Every refusal happens before the first commit of this execution. The order of
// the checks decides which refusal an operator sees, so it is part of the
// contract.
export function admit(
  execution: Execution,
  onLease: ((lease: Lease) => void) | undefined,
  receipt: Entry | undefined,
  sourceBinding: ReturnType<typeof requireSource>,
): Admitted {
  const { db, records, lease, funds, pause, resume } = execution;
  db.current();
  const mission = records.get("mission"),
    graph = records.get("dag") as Graph,
    loop = records.get("loop") as Loop;
  const decision = permit(execution, mission);
  requireSource(db, { mission: records.name }, sourceBinding, decision);
  checkProgress(execution);
  checkPause(execution, pause);
  checkDeliveries(execution);
  if (receipt) checkReceipt(execution, receipt);
  checkCommands(execution, receipt);
  checkAgents(execution, graph);
  checkFunds(funds);
  const pins = records.get("locks");
  const checkLock = pinCheck(execution, graph, pins);
  const recheck = () => {
    checkLock();
    requireSource(db, { mission: records.name }, decision);
  };
  recheck();
  const workspace = observeWorkspace(execution, mission, sourceBinding);
  check(
    !pause.pending() && funds.remaining() > 0,
    "Admission expired or paused. Nothing ran. Check mission status before mission resume",
  );
  recheck();
  onLease?.(lease);
  // Keep a pause open until the mission itself leaves SUSPENDED.
  // An interrupted admission must not start the clock.
  const resumed =
    funds.current().status === "SUSPENDED" ? "SUSPENDED" : "RECOVERING";
  requireSource(db, { mission: records.name }, decision);
  db.commit(
    [audit(db, decision), funds.update(resume ? resumed : "PREFLIGHT")],
    lease,
  );
  pause.dropSuperseded();
  const changes = projections(db.root, db.records, workspace.registry);
  requireSource(db, { mission: records.name }, decision);
  commit(db, changes, lease);
  const routing = route({ role: "discovery", effort: "LOW" });
  check(
    routing.selected === "local-ast",
    "Local inventory qualification unavailable; export a handoff",
  );
  return {
    ...execution,
    ...workspace,
    sourceBinding,
    mission,
    graph,
    loop,
    pins,
    routing,
    recheck,
  };
}
