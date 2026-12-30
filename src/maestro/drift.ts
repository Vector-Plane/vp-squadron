import { budget } from "../assurance/planning.js";
import {
  commandOutcome,
  continuityView,
  openCommand,
} from "../domain/continuity.js";
import type { MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import { isAgentTask, type AgentSupport } from "../domain/execution.js";
import { audit, decide, enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import { importCustody } from "../storage/quarantine.js";
import { AgentStart } from "./agent-start.js";
import { examine, type Gate } from "./admission.js";
import { Maestro } from "./index.js";
import { PauseSignal } from "./pause.js";
import { reviewLoops, type ReviewLoop } from "./review-loop.js";

// Warns that a mission or its source moved away from the plan. It reports what
// admission would refuse, but it authorizes, pauses and replans nothing.
// The source scan is synchronous and can be slow. Call it from a CLI process,
// never from the loop of the supervisor or the Control Center.

export type DriftKind =
  | "SOURCE_CHANGED"
  | "LOCKS_CHANGED"
  | "POLICY_CHANGED"
  | "CHECKPOINT_UNSETTLED"
  | "BUDGET_AT_RISK"
  | "TASK_BLOCKED"
  | "PAUSE_PENDING"
  | "COMMAND_UNRESOLVED"
  | "DELIVERY_UNRESOLVED"
  | "SETTINGS_INVALID"
  | "IMPORT_CUSTODY"
  | "AGENT_TASKS"
  | "REVIEW_LOOP";
export interface Alert {
  kind: DriftKind;
  // BLOCKING: a run or resume refuses now. UNKNOWN: it could not be observed.
  severity: "BLOCKING" | "WARNING" | "UNKNOWN";
  expected: unknown;
  observed: unknown;
  nextAction: string;
}

interface Source {
  revision: string;
  fingerprint: string;
}
interface Expected {
  source: Source;
  locks: Data;
}
interface AgentState {
  tasks: string[];
  // Tasks whose reviewed prompt, limits or opt-in changed after the plan.
  changed: string[];
  // Why a task would wait while the others go on. Null: not readable.
  held: Record<string, string> | null;
}
interface Observed {
  // Null when the workspace could not be read.
  source: Source | null;
  // The last recorded discovery. Admission compares it with the plan too.
  inventory: Source | null;
  // Null when the installed skills or plugins could not be read.
  locks: Data | null;
  policyHash: string;
  // Actions that a run or resume needs and the policy no longer allows.
  denied: string[];
  // Null before the mission starts.
  checkpoint: string | null;
  remainingMs: number;
  limitMs: number;
  pending: number;
  // What admission refuses now, with its own reason.
  refusals: ReadonlyMap<Gate, string>;
  taskBlocked: boolean;
  // Quarantine status of a restored or imported copy.
  custody: string | null;
  agents: AgentState;
  loops: ReviewLoop[];
}

const watched = new Set(["PLANNING", "RUNNING", "SUSPENDED", "VERIFYING"]);
// A mission that stopped for a changed project resumes once it is restored.
const isWatched = ({ state, reason }: Data) =>
  watched.has(state) || (state === "BLOCKED" && reason === "WORKSPACE_DRIFT");
const riskShare = 0.2;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const sourceOf = ({ revision, fingerprint }: Data): Source => ({
  revision,
  fingerprint,
});

function sourceAlerts(plan: Source, now: Observed): Alert[] {
  const kind = "SOURCE_CHANGED";
  if (!now.source)
    return [
      {
        kind,
        severity: "UNKNOWN",
        expected: plan,
        observed: null,
        nextAction:
          "The source could not be read. Check permissions and policy, then check again",
      },
    ];
  if (!same(plan, now.source))
    return [
      {
        kind,
        severity: "BLOCKING",
        expected: plan,
        observed: now.source,
        nextAction:
          "Review the changes. Restore the planned source, or run discover and plan a new mission ID",
      },
    ];
  if (!same(plan, now.inventory))
    return [
      {
        kind,
        severity: "BLOCKING",
        expected: plan,
        observed: now.inventory,
        nextAction:
          "The source matches the plan, but the recorded inventory does not. Run discover, then check again",
      },
    ];
  return [];
}

// Skill, plugin and lock digests also cover the policy. After a policy change
// only the packages that still resolve and the requirements are comparable, so
// that the change is not reported as a changed skill or plugin too.
function comparable(own: Data, other: Data, agentTasks: string[]) {
  const { plugin, requirements, status } = own;
  // agentAlerts reports the reviewed content of agent tasks.
  const skills = own.skills.map((s: Data) => ({
    ...s,
    ...(agentTasks.includes(s.task) ? { pinned: null } : {}),
  }));
  if (own.policyHash === other.policyHash)
    return { skills, plugin, requirements, status };
  const packages = (l: Data) => l.skills.map((s: Data) => s.locks);
  const theirs = packages(other);
  return {
    skills: packages(own).filter(
      (locks: Data[], i: number) => locks.length && theirs[i]?.length,
    ),
    requirements,
  };
}

function lockAlerts(plan: Data, { locks: now, agents }: Observed): Alert[] {
  const kind = "LOCKS_CHANGED";
  if (!now)
    return [
      {
        kind,
        severity: "UNKNOWN",
        expected: plan.digest,
        observed: null,
        nextAction:
          "The installed skills or plugins could not be read. Review them, then check again",
      },
    ];
  const planned: Data = comparable(plan, now, agents.tasks);
  const current: Data = comparable(now, plan, agents.tasks);
  const changed = Object.keys(planned).filter(
    (k) => !same(planned[k], current[k]),
  );
  if (!changed.length) return [];
  const pick = (from: Data) =>
    Object.fromEntries(
      changed.map((k) => [
        k,
        typeof from[k] === "object"
          ? digest(JSON.stringify(from[k]))
          : (from[k] ?? null),
      ]),
    );
  return [
    {
      kind,
      severity: "BLOCKING",
      expected: pick(planned),
      observed: pick(current),
      nextAction:
        "Review the changed skill, plugin or requirement. Restore it or plan a new mission ID",
    },
  ];
}

function policyAlerts(plan: Data, now: Observed): Alert[] {
  if (plan.policyHash === now.policyHash && !now.denied.length) return [];
  return [
    {
      kind: "POLICY_CHANGED",
      severity: "BLOCKING",
      expected: { policyHash: plan.policyHash, denied: [] },
      observed: { policyHash: now.policyHash, denied: now.denied },
      nextAction:
        "Review the policy and the active profile. Restore them and check again, or plan a new mission ID under the current policy",
    },
  ];
}

function checkpointAlerts({ checkpoint }: Observed): Alert[] {
  if (checkpoint === null || checkpoint === "CONSISTENT") return [];
  const interrupted = checkpoint === "INTERRUPTED";
  return [
    {
      kind: "CHECKPOINT_UNSETTLED",
      severity: interrupted ? "WARNING" : "BLOCKING",
      expected: "CONSISTENT",
      observed: checkpoint,
      nextAction: interrupted
        ? "A writer stopped mid-transition. Confirm that none is active, then use mission resume"
        : "Review mission status and reconcile the checkpoint before any resume",
    },
  ];
}

// The exact time changes on every check, so it is not part of the alert.
function budgetAlerts({ remainingMs, limitMs, pending }: Observed): Alert[] {
  const spent = remainingMs <= 0;
  if (!spent && !(pending && remainingMs < limitMs * riskShare)) return [];
  return [
    {
      kind: "BUDGET_AT_RISK",
      severity: spent ? "BLOCKING" : "WARNING",
      expected: "AT_LEAST_20_PERCENT_LEFT",
      observed: spent ? "EXHAUSTED" : "BELOW_20_PERCENT",
      nextAction: spent
        ? "The time budget is spent. Review the scope and plan a new mission ID"
        : "Little time is left for the pending tasks. Review the scope before you continue",
    },
  ];
}

// Refusals that compare nothing with the plan.
function refusalAlerts(now: Observed): Alert[] {
  const alert = (
    kind: DriftKind,
    observed: string,
    nextAction: string,
  ): Alert => ({
    kind,
    severity: "BLOCKING",
    expected: null,
    observed,
    nextAction,
  });
  const { refusals, custody, taskBlocked } = now;
  const pause = refusals.get("PAUSE");
  const commands = refusals.get("COMMANDS");
  const delivery = refusals.get("DELIVERY");
  return [
    ...(taskBlocked
      ? [
          alert(
            "TASK_BLOCKED",
            "BLOCKED",
            "A task is blocked, so a resume is refused. Review the blocker and create a new mission ID",
          ),
        ]
      : []),
    ...(pause ? [alert("PAUSE_PENDING", "PENDING", pause)] : []),
    ...(commands ? [alert("COMMAND_UNRESOLVED", "OPEN", commands)] : []),
    ...(delivery ? [alert("DELIVERY_UNRESOLVED", "OPEN", delivery)] : []),
    ...(refusals.has("SETTINGS")
      ? [
          alert(
            "SETTINGS_INVALID",
            "INVALID",
            "Correct .squadron/config/documentation-policy.yaml, then check again",
          ),
        ]
      : []),
    ...(custody
      ? [
          alert(
            "IMPORT_CUSTODY",
            custody,
            "Nothing runs in this copy. Review recovery release",
          ),
        ]
      : []),
  ];
}

function agentAlerts({ agents, refusals }: Observed): Alert[] {
  const { changed, held } = agents;
  const refusal = refusals.get("AGENTS") ?? null;
  const blocked = refusal !== null || changed.length > 0;
  if (!blocked && held && !Object.keys(held).length) return [];
  return [
    {
      kind: "AGENT_TASKS",
      severity: blocked ? "BLOCKING" : held ? "WARNING" : "UNKNOWN",
      expected: { refusal: null, changed: [], held: {} },
      observed: { refusal, changed, held },
      nextAction:
        refusal ??
        (changed.length
          ? "A prompt, agent setting or the agent opt-in changed after the plan. Restore it, or plan a new mission ID"
          : held
            ? "These tasks would wait while the others go on. Decide the request shown by intent history, settle an open cost with agents settle, replace an exposed login, and review agents allow and agents usage"
            : "The conditions of the agent tasks could not be read. Review agents usage, then check again"),
    },
  ];
}

// The plan already says how often a result may repeat.
const loopAlerts = ({ loops }: Observed): Alert[] =>
  loops.map(({ nextAction, threshold, ...observed }) => ({
    kind: "REVIEW_LOOP",
    severity: "WARNING",
    expected: { equalResultsBelow: threshold },
    observed,
    nextAction,
  }));

export function compare(expected: Expected, observed: Observed): Alert[] {
  return [
    ...sourceAlerts(expected.source, observed),
    ...lockAlerts(expected.locks, observed),
    ...policyAlerts(expected.locks, observed),
    ...checkpointAlerts(observed),
    ...budgetAlerts(observed),
    ...refusalAlerts(observed),
    ...agentAlerts(observed),
    ...loopAlerts(observed),
  ];
}

// The CLI settles a receipt that the journal can prove before it runs or
// resumes. Only the others refuse the mission.
function unsettled(db: MissionJournal, mission: string, resume: boolean) {
  return [...db.records].some(
    ([path, r]) =>
      openCommand(path, r) &&
      r.spec.mission === mission &&
      commandOutcome(db, path, resume) === null,
  );
}

function agentState(
  records: Maestro,
  locks: Data | null,
  held: () => Record<string, string>,
): AgentState {
  const graph = records.get("dag") as Graph;
  const pin = (from: Data, id: string) =>
    from.skills.find((s: Data) => s.task === id)?.pinned;
  const planned = records.get("locks");
  const tasks = graph.tasks.filter(isAgentTask).map((t) => t.id);
  const changed = tasks.filter(
    (id) => locks && pin(planned, id) !== pin(locks, id),
  );
  if (!tasks.length) return { tasks, changed, held: {} };
  try {
    return { tasks, changed, held: held() };
  } catch {
    return { tasks, changed, held: null };
  }
}

function observe(
  db: MissionJournal,
  name: string,
  state: string,
  agents: AgentSupport,
): Observed {
  const resume = state !== "PLANNING";
  const denied = [
    resume ? "mission.resume" : "mission.run",
    "inventory",
    "docs.read",
  ].filter(
    (action) =>
      decide(db, action, name, { mission: name }).decision !== "ALLOW",
  );
  const { checkpoint, resumeRefusal } = continuityView(db)(name);
  const { status, sequence } = checkpoint;
  const live = (db.writerStatus()?.expires ?? 0) > Date.now();
  // A live writer passes through INTERRUPTED between two commits.
  const settled =
    (!resume && sequence === null) || (live && status === "INTERRUPTED");
  const funds = budget(db, name);
  const { wallLimitMs, recoveryReserveMs } = funds.current();
  const records = new Maestro(db, name);
  const { refusals, locks, source, prior } = examine(
    { db, records, resume, agents },
    funds,
    new PauseSignal(records.flag, resume),
  );
  // A running mission owns its open receipt and any pause request.
  if (live) refusals.delete("PAUSE");
  // The writer can be committing a delivery, also one of another mission.
  if (live) refusals.delete("DELIVERY");
  // Its own calls are active too.
  if (live) refusals.delete("AGENTS");
  if (live || !unsettled(db, name, resume)) refusals.delete("COMMANDS");
  return {
    source: source && sourceOf(source),
    inventory: prior ? sourceOf(prior) : null,
    locks,
    policyHash: decide(db, "mission.inspect", name).policyHash,
    denied,
    checkpoint: settled ? null : status,
    remainingMs: funds.remaining(),
    limitMs: wallLimitMs - recoveryReserveMs,
    pending: (records.get("dag") as Graph).tasks.filter(
      (t) => records.get("tasks/" + t.id).state !== "COMPLETED",
    ).length,
    refusals,
    taskBlocked: resume && resumeRefusal === "TASK_BLOCKED",
    custody: importCustody(db.root)?.status ?? null,
    loops: reviewLoops(db.records, name),
    agents: agentState(records, locks, () =>
      new AgentStart(
        {
          ...{ db, records, funds },
          mission: records.get("mission"),
          graph: records.get("dag") as Graph,
          pins: records.get("locks"),
        },
        agents,
        null,
      ).held(live),
    ),
  };
}

const statusOf = (alerts: Alert[]) =>
  alerts.some((a) => a.severity === "UNKNOWN")
    ? "UNKNOWN"
    : alerts.length
      ? "DRIFTED"
      : "ALIGNED";

export function missionDrift(
  db: MissionJournal,
  name: string,
  execute: boolean,
  agents: AgentSupport,
) {
  enforce(db, "mission.inspect", name, { mission: name });
  const get = (key: string) => {
    const found = db.records.get("missions/" + name + "/" + key + ".yaml");
    check(found, "Missing " + key + " for " + name);
    return found.spec;
  };
  const mission = get("mission");
  const active = isWatched(mission);
  const alerts = active
    ? compare(
        { source: sourceOf(mission), locks: get("locks") },
        observe(db, name, mission.state, agents),
      )
    : [];
  const status = active ? statusOf(alerts) : "ENDED";
  const path = "operations/drift/" + name + ".yaml";
  const result = { steps: ["mission drift"], mission: name, status, alerts };
  const prior = db.records.get(path)?.spec;
  // An ended mission only replaces an earlier result.
  const changed = prior ? !same(prior, result) : active;
  if (execute && changed)
    db.commit([
      audit(db, enforce(db, "report.write", name, { mission: name })),
      db.change(path, "Operation", "drift-" + name, result, "MISSION_DRIFT"),
    ]);
  return {
    status,
    mission: name,
    state: mission.state,
    alerts,
    record: !execute ? "NOT_REQUESTED" : changed ? "RECORDED" : "UNCHANGED",
  };
}
