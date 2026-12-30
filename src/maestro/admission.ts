import { route } from "../agents/index.js";
import { budget, lock } from "../assurance/planning.js";
import { continuityView, unresolvedCommands } from "../domain/continuity.js";
import { isAgentTask, type AgentSupport } from "../domain/execution.js";
import type { Change, Lease, MissionJournal } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import {
  collect,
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

function permit({ db, records: { name }, resume }: Execution, mission: Data) {
  const refusal = resume ? continuityView(db)(name).resumeRefusal : null;
  check(
    resume ? refusal !== "MISSION_STATE" : mission.state === "PLANNING",
    "Check mission state or use resume",
  );
  const scope = { mission: name };
  const decision = enforce(
    db,
    resume ? "mission.resume" : "mission.run",
    name,
    scope,
  );
  enforce(db, "inventory", name, scope);
  enforce(db, "docs.read", name, scope);
  if (resume) {
    check(
      refusal !== "TASK_BLOCKED",
      "Escalated. Review the blocker and create a new mission ID",
    );
    check(
      !refusal,
      "Checkpoint missing, stale or incomplete. Reconcile before resume",
    );
  }
  return decision;
}

function checkRequests(
  { db, records: { name }, pause, resume }: Execution,
  receipt?: Entry,
) {
  check(
    !pause.pending(),
    resume
      ? "Pause requested while the mission was starting. Nothing ran. Use mission resume to continue"
      : "Pending pause requires reconciliation",
  );
  if (receipt)
    check(
      receipt === db.events.at(-1)?.spec.record &&
        receipt.spec.category === "control-command" &&
        receipt.spec.status === "PENDING" &&
        receipt.spec.mission === name &&
        receipt.spec.action === (resume ? "resume" : "run"),
      "Mismatched command receipt",
    );
  check(
    unresolvedCommands(db.records, name, receipt) === 0,
    "Unresolved command. Check mission status. Use mission resume to take over an interrupted run, or restart the supervisor or Control Center that issued it. Use recovery settle for a receipt from an imported copy",
  );
}

// Every refusal here keeps the mission as it is.
function checkAgents(
  { records: { name }, agents }: Execution,
  { tasks }: Graph,
) {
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

function pinCheck(
  { db, records: { name } }: Execution,
  graph: Graph,
  pins: Data,
) {
  return () => {
    enforce(db, "inventory", name, { mission: name });
    enforce(db, "docs.read", name, { mission: name });
    const live = lock(db, graph, name);
    check(
      live.status === "RESOLVED" && pins.digest === live.digest,
      "Locked skill, plugin or policy changed. Reconcile and replan.",
    );
  };
}

// Reads the workspace again and compares it with the plan and the inventory.
function observeWorkspace({ db, lease }: Execution, mission: Data) {
  const prior = db.records.get(inventory)?.spec;
  const registry = collect(db.root, db.records);
  const maxPackItems = settings(db.root).maxPackItems;
  db.heartbeat(lease, 30000);
  check(
    prior &&
      prior.revision === mission.revision &&
      registry.current.revision === mission.revision &&
      registry.current.fingerprint === mission.fingerprint &&
      prior.fingerprint === mission.fingerprint,
    "Workspace drift. Reconcile and plan a new mission",
  );
  return { prior, registry, maxPackItems };
}

// Every refusal happens before the first commit of this execution. The order of
// the checks decides which refusal an operator sees, so it is part of the
// contract.
export function admit(
  execution: Execution,
  onLease?: (lease: Lease) => void,
  receipt?: Entry,
): Admitted {
  const { db, records, lease, funds, pause, resume } = execution;
  db.current();
  const mission = records.get("mission"),
    graph = records.get("dag") as Graph,
    loop = records.get("loop") as Loop;
  const decision = permit(execution, mission);
  checkRequests(execution, receipt);
  checkAgents(execution, graph);
  check(
    funds.remaining() > 0,
    "Mission wall budget exhausted. Review scope and replan.",
  );
  const pins = records.get("locks");
  const recheck = pinCheck(execution, graph, pins);
  recheck();
  const workspace = observeWorkspace(execution, mission);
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
  db.commit(
    [audit(db, decision), funds.update(resume ? resumed : "PREFLIGHT")],
    lease,
  );
  pause.dropSuperseded();
  commit(db, projections(db.root, db.records, workspace.registry), lease);
  const routing = route({ role: "discovery", effort: "LOW" });
  check(
    routing.selected === "local-ast",
    "Local inventory qualification unavailable; export a handoff",
  );
  return {
    ...execution,
    ...workspace,
    mission,
    graph,
    loop,
    pins,
    routing,
    recheck,
  };
}
