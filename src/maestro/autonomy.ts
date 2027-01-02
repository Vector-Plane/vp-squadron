import { setTimeout as delay } from "node:timers/promises";
import { readiness, requestOf } from "../assurance/history.js";
import { budget, lock } from "../assurance/planning.js";
import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import {
  continuityView,
  hasBlockedTask,
  importedThrough,
  openRuns,
  suspension,
} from "../domain/continuity.js";
import {
  isAgentTask,
  runPath,
  type AgentSupport,
  type Hold,
} from "../domain/execution.js";
import { blocksWork } from "../domain/chat.js";
import type { Change, MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import { audit, decide, enforce, policy } from "../governance/index.js";
import { dispatchPlan, type Graph } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import { AgentStart } from "./agent-start.js";
import { answerTo, exposureStop, pending } from "./decision.js";
import { Maestro } from "./index.js";
import type { AdvanceSignal } from "./pause.js";
import { rulesChanged } from "./session.js";

// ASSISTED takes one step for each operator command. CONTINUOUS also takes the
// following steps until something stops it. Both have the same steps, limits
// and stops. A mode never accepts a diff, settles a cost, confirms a commit or
// changes a budget, a deadline or a permission.
export const modes = ["ASSISTED", "CONTINUOUS"] as const;
export type Mode = (typeof modes)[number];

export type Step =
  "START_TASK" | "RESUME" | "PREPARE_DELIVERY" | "CHECK_DELIVERY";
export type Phase =
  | "PLANNED"
  | "RUNNING"
  // Suspended because every remaining task waited for the operator.
  | "WAITING"
  // Suspended on request of the operator.
  | "PAUSED"
  // The execution ended without a result.
  | "INTERRUPTED"
  // Another writer holds the journal.
  | "BUSY"
  | "BLOCKED"
  | "FINISHED";
export type Limit =
  | "PAUSE_REQUESTED"
  | "DEADLINE"
  | "COST_CEILING"
  | "UNRESOLVED_COST"
  | "OUT_OF_SCOPE"
  | "LOGIN_LEAKED"
  | "CONSENT_MISSING"
  | "POLICY_DENIED"
  | "AGENT_UNAVAILABLE"
  | "INTENT_NOT_APPROVED"
  | "INTENT_CHANGED"
  | "POLICY_CHANGED"
  | "LOCK_CHANGED";
// NONE means that a finished mission can still prepare its delivery.
export type DeliveryPhase =
  | "NONE"
  | "CONFLICT"
  | "PREPARED"
  | "CHECKING"
  | "CHECKS_FAILED"
  | "READY"
  | "REVOKED"
  | "COMMITTING"
  | "NEEDS_DECISION"
  | "STALE"
  | "DISCARDED"
  | "COMMITTED";
export interface AutonomyState {
  phase: Phase;
  // A suspended mission keeps the actual pause origin even if it cannot resume.
  taskBlocked?: boolean;
  // A task has all its inputs, and no hold or limit stops it.
  ready: boolean;
  // What the operator has not answered. Each holds its task, the dependents and
  // later writers of the same resources.
  holds: readonly Hold[];
  // Limits that stop only their own task.
  barred: readonly Limit[];
  // Limits that stop the whole mission.
  limits: readonly Limit[];
  // Null when nothing can deliver this mission.
  delivery: DeliveryPhase | null;
}
export type Stop =
  | Limit
  | "CHECKPOINT_UNSETTLED"
  | "MISSION_PAUSED"
  | "MISSION_INTERRUPTED"
  | "MISSION_BUSY"
  | "MISSION_BLOCKED"
  | "MISSION_FINISHED"
  // Only at the end of a wait. No decision is possible without the rules.
  | "POLICY_UNREADABLE"
  | "TASKS_RUNNING"
  | "NOTHING_READY"
  // The last step changed no task, so repeating it would not help.
  | "NO_PROGRESS"
  | "REVIEW_DIFF"
  | "SETTLE_COST"
  | "DECIDE"
  // Only the task of an editor chat is left.
  | "CHAT_WORK"
  | "RESOLVE_CONFLICT"
  | "DELIVERY_BUSY"
  | "CHECKS_FAILED"
  | "CONFIRM_COMMIT"
  | "APPROVAL_REVOKED"
  | "RECONCILE_COMMIT"
  | "DELIVERY_STALE"
  | "DELIVERY_DISCARDED"
  // The commit message is a text of the operator.
  | "MESSAGE_NEEDED"
  // The delivery refused the step. The result has its reason.
  | "DELIVERY_REFUSED"
  | "DELIVERED"
  | "UNKNOWN_STATE";
// An OPERATOR step needs one command of the operator for itself.
export type Next =
  | { step: Step; by: "OPERATOR" | "SQUADRON"; stop: null }
  | { step: null; by: null; stop: Stop };

type Outcome = { step: Step } | { stop: Stop };
const phases: Record<Exclude<Phase, "FINISHED">, Outcome> = {
  PLANNED: { step: "START_TASK" },
  RUNNING: { step: "START_TASK" },
  WAITING: { step: "RESUME" },
  PAUSED: { stop: "MISSION_PAUSED" },
  INTERRUPTED: { stop: "MISSION_INTERRUPTED" },
  BUSY: { stop: "MISSION_BUSY" },
  BLOCKED: { stop: "MISSION_BLOCKED" },
};
const deliveries: Record<DeliveryPhase, Outcome> = {
  NONE: { step: "PREPARE_DELIVERY" },
  PREPARED: { step: "CHECK_DELIVERY" },
  CONFLICT: { stop: "RESOLVE_CONFLICT" },
  CHECKING: { stop: "DELIVERY_BUSY" },
  CHECKS_FAILED: { stop: "CHECKS_FAILED" },
  READY: { stop: "CONFIRM_COMMIT" },
  // The operator revoked the approval, so it cannot be committed.
  REVOKED: { stop: "APPROVAL_REVOKED" },
  COMMITTING: { stop: "RECONCILE_COMMIT" },
  NEEDS_DECISION: { stop: "RECONCILE_COMMIT" },
  STALE: { stop: "DELIVERY_STALE" },
  DISCARDED: { stop: "DELIVERY_DISCARDED" },
  COMMITTED: { stop: "DELIVERED" },
};
// A state written by a later version is never a reason to continue.
const found = <K extends string>(table: Record<K, Outcome>, key: K): Outcome =>
  Object.hasOwn(table, key) ? table[key] : { stop: "UNKNOWN_STATE" };

function outcome(state: AutonomyState): Outcome {
  const { phase, ready, holds, barred, limits, delivery } = state;
  if (state.taskBlocked && (phase === "WAITING" || phase === "PAUSED"))
    return { stop: "MISSION_BLOCKED" };
  const finished = phase === "FINISHED";
  const base: Outcome = !finished
    ? found(phases, phase)
    : delivery === null
      ? { stop: "MISSION_FINISHED" }
      : found(deliveries, delivery);
  if ("stop" in base) return base;
  if (limits.length) return { stop: limits[0] };
  if (finished) return base;
  if (holds.includes("SETTLE_COST")) return { stop: "SETTLE_COST" };
  if (ready) return base;
  if (holds.includes("REVIEW")) return { stop: "REVIEW_DIFF" };
  if (holds.some((hold) => hold !== "CHAT")) return { stop: "DECIDE" };
  if (barred.length) return { stop: barred[0] };
  if (holds.length) return { stop: "CHAT_WORK" };
  return { stop: phase === "RUNNING" ? "TASKS_RUNNING" : "NOTHING_READY" };
}

// The mode decides only who takes the step, never which step is allowed.
export function nextStep(state: AutonomyState, mode: Mode): Next {
  const next = outcome(state);
  if ("stop" in next) return { step: null, by: null, stop: next.stop };
  const by = mode === "CONTINUOUS" ? "SQUADRON" : "OPERATOR";
  return { step: next.step, by, stop: null };
}

const lifetimeMs = 24 * 60 * 60 * 1000;
const recordPath = (mission: string) =>
  "operations/autonomy/" + mission + ".yaml";
interface AutonomyJournal extends MissionJournal {
  readonly seq: number;
  follow(): void;
}
export interface DeliveryView {
  // Null until a delivery is prepared.
  id: string | null;
  phase: DeliveryPhase;
  // Why the owner settings refuse every step of a delivery now, or null.
  refusal: string | null;
}
// What the journal alone cannot show. Each source is read before every step.
export interface AutonomySources {
  // Digest of the agent limits of the project, or null without valid ones.
  optInDigest(): string | null;
  // Absent: this build runs no agent task.
  agents?: AgentSupport;
  // Null or absent when nothing can deliver this mission.
  delivery?(): DeliveryView | null;
}
// There is no step that accepts a diff or confirms a commit. Without
// PREPARE_DELIVERY the operator gave no commit message.
export type DeliverySelection = Pick<DeliveryView, "id" | "phase"> & {
  sequence: number;
  verifyConsent: () => void;
};
export type Steps = Partial<
  Record<Step, (selection: DeliverySelection | null) => Promise<unknown>>
>;
interface StepRefusal {
  step: Step;
  reason: string;
  paths?: string[];
  detail?: string;
}
function stepRefusal(step: Step, result: unknown): StepRefusal | null {
  if (step !== "PREPARE_DELIVERY" && step !== "CHECK_DELIVERY") return null;
  const { status, reason, paths, detail } = result as Data;
  if (status !== "BLOCKED") return null;
  return { step, reason, ...(paths && { paths }), ...(detail && { detail }) };
}
// Another process took the journal between the reading and the step.
const leaseBusy = (error: unknown) =>
  error instanceof Error &&
  /^(?:Stale sequence|Maestro lease busy)/.test(error.message);
function policyReadable(db: AutonomyJournal) {
  try {
    policy(db);
    return true;
  } catch {
    return false;
  }
}
const halted = (stop: Stop): Next => ({ step: null, by: null, stop });
// Nothing about the mission can be decided or trusted without its rules.
const withoutPolicy = {
  status: "BLOCKED",
  next: halted("POLICY_UNREADABLE"),
  refused: [],
  delivery: null,
  current: {
    mode: "ASSISTED",
    reason: "POLICY_UNREADABLE",
    expiresAt: null,
  } satisfies Effective,
};
// How often one command may continue after an answer.
const maxContinuations = 10;
const pollMs = 1000;
// The settings outside the journal are read again this often while it waits.
const reviewMs = 15000;
export interface Patience {
  minutes: number;
  // Called when a wait begins, with the tasks that need an answer.
  waiting(tasks: string[]): void;
}
const answerable: ReadonlySet<unknown> = new Set(["REVIEW_DIFF", "DECIDE"]);
// What the operator does with a delivery that is ready.
const deliveryNext = (view: DeliveryView | null) =>
  view && {
    ...{ id: view.id, phase: view.phase },
    ...(view.phase === "READY"
      ? { next: "delivery commit --id " + view.id + " --execute" }
      : {}),
  };
// Reasons that mean the request itself changed after its approval.
const changedIntent = new Set([
  "REQUEST_ALTERED",
  "MISSION_REPLACED",
  "PLAN_NOT_BOUND",
  "CHANGE_UNDECIDED",
]);
// What the shared reading of a start says to the operator. These reasons
// concern every task of the mission. The others stop only the task that waits.
const missionWide: Readonly<Record<string, Limit>> = {
  UNRESOLVED_COST: "UNRESOLVED_COST",
  LOGIN_LEAKED: "LOGIN_LEAKED",
  OPERATOR_CONSENT_MISSING: "CONSENT_MISSING",
  JOURNAL_HISTORY_CHANGED: "CONSENT_MISSING",
  POLICY_DENY: "POLICY_DENIED",
  NO_AGENT_SUPPORT: "AGENT_UNAVAILABLE",
};
const wide = (reason: string): Limit[] =>
  Object.hasOwn(missionWide, reason)
    ? [missionWide[reason]]
    : /^PROJECT_(OPT_IN|STATE)_/.test(reason)
      ? ["CONSENT_MISSING"]
      : [];
const narrow = (reason: string): Limit =>
  reason.endsWith("_CEILING")
    ? "COST_CEILING"
    : reason === "MISSION_BUDGET_EXHAUSTED"
      ? "DEADLINE"
      : ["PATH_NOT_IN_OPT_IN", "PROTECTED_PATH"].includes(reason)
        ? "OUT_OF_SCOPE"
        : "AGENT_UNAVAILABLE";
// Why a task that needs an agent would wait now.
interface Refused {
  task: string;
  reasons: string[];
}
export interface Effective {
  mode: Mode;
  // Why a recorded CONTINUOUS does not apply.
  reason:
    | "NOT_SET"
    | "INVALID"
    | "IMPORTED"
    | "EXPIRED"
    | "PROJECT_CHANGED"
    | "LOCK_CHANGED"
    | "OPT_IN_CHANGED"
    | "POLICY_CHANGED"
    | "POLICY_UNREADABLE"
    | null;
  expiresAt: string | null;
}

// The mode of one mission. Everything is read again on each call, so a caller
// must ask before every step and must not keep an answer.
export class MissionAutonomy {
  private readonly path: string;
  private readonly advancing: AdvanceSignal;
  constructor(
    private readonly db: AutonomyJournal,
    private readonly mission: string,
    private readonly sources: AutonomySources,
  ) {
    this.path = recordPath(mission);
    this.advancing = new Maestro(db, mission).advance;
  }
  private spec(key: string): Data {
    const record = this.db.records.get(
      "missions/" + this.mission + "/" + key + ".yaml",
    );
    check(record, "Unknown mission. Run mission plan first");
    return record.spec;
  }
  private liveLock() {
    return lock(this.db, this.spec("dag") as Graph, this.mission);
  }
  // Consent holds for exactly these conditions.
  private bindings() {
    const { digest: lockDigest, policyHash } = this.liveLock();
    return {
      project: digest(this.db.root),
      policyHash,
      optInDigest: this.sources.optInDigest(),
      lockDigest,
    };
  }
  private latest() {
    return this.db.events.findLast((e) => e.spec.path === this.path);
  }
  effective(now = Date.now()): Effective {
    this.db.follow();
    const event = this.latest();
    const strict = (reason: Effective["reason"]): Effective => ({
      mode: "ASSISTED",
      reason,
      expiresAt: null,
    });
    if (!event) return strict("NOT_SET");
    const { spec } = event.spec.record;
    if (spec.mode === "ASSISTED") return strict(null);
    if (this.advancing.lowerings(event.spec.digest)) return strict(null);
    const start = Date.parse(spec.grantedAt),
      end = Date.parse(spec.expiresAt);
    if (
      spec.mode !== "CONTINUOUS" ||
      spec.mission !== this.mission ||
      !(end > start && end - start <= lifetimeMs)
    )
      return strict("INVALID");
    if (event.spec.sequence <= importedThrough(this.db.events))
      return strict("IMPORTED");
    // A clock that moved back must not extend the consent.
    if (now < start || now >= end) return strict("EXPIRED");
    const live = this.bindings();
    if (spec.project !== live.project) return strict("PROJECT_CHANGED");
    if (spec.policyHash !== live.policyHash) return strict("POLICY_CHANGED");
    if (spec.optInDigest !== live.optInDigest) return strict("OPT_IN_CHANGED");
    if (spec.lockDigest !== live.lockDigest) return strict("LOCK_CHANGED");
    return { mode: "CONTINUOUS", reason: null, expiresAt: spec.expiresAt };
  }
  next(state: AutonomyState): Next {
    // Check the journal only for a proposed continuation. The inbox shares
    // one continuity projection across missions and calls observe() alone.
    if (
      state.phase === "WAITING" &&
      !state.taskBlocked &&
      !state.limits.length &&
      continuityView(this.db)(this.mission).resumeRefusal === "CHECKPOINT"
    )
      return { step: null, by: null, stop: "CHECKPOINT_UNSETTLED" };
    return nextStep(state, this.effective().mode);
  }
  private busy() {
    const writer = this.db.writerStatus();
    return !!writer && writer.expires > Date.now();
  }
  // Asked between runs, so that a consent never covers work already started.
  private stopped() {
    const { state } = this.spec("mission");
    check(
      !this.busy() && ["PLANNING", "SUSPENDED", "FINISHED"].includes(state),
      "CONTINUOUS can be recorded only while the mission is stopped. Use mission pause, or review a blocked or interrupted mission first",
    );
  }
  private entry(
    decision: ReturnType<typeof enforce>,
    mode: Mode,
    fields: Data,
  ) {
    const { db, mission } = this;
    return [
      audit(db, decision),
      db.change(
        this.path,
        "HostRecord",
        "autonomy-" + mission,
        {
          ...{ category: "autonomy", status: "RECORDED", mission, mode },
          ...{ expiresAt: null, confirm: null, ...fields },
          decision: decision.id,
        },
        "AUTONOMY_" + mode,
      ),
    ];
  }
  // A mission can start between the checks and the commit.
  private record(changes: Change[]) {
    const { db } = this;
    try {
      db.project();
      db.commit(changes);
    } catch (error) {
      const seen = db.seq;
      db.follow();
      this.stopped();
      check(
        db.seq === seen,
        "The journal changed during this request. The mode is unchanged. Review a fresh preview",
      );
      throw error;
    }
  }
  // Always allowed. The request applies to the next step at once, whatever the
  // journal, the policy or the project settings allow now.
  private lower({ execute, confirm }: { execute: boolean; confirm?: string }) {
    const { db, mission } = this;
    check(confirm === undefined, "Returning to ASSISTED needs no confirmation");
    db.follow();
    // Refuses a mission that nobody planned.
    this.spec("mission");
    const event = this.latest();
    const mode: Mode = event?.spec.record.spec.mode ?? "ASSISTED";
    if (!execute)
      return {
        ...{ status: "PREVIEW", mission, current: { mode } },
        ...{ requested: "ASSISTED", next: "Repeat with --execute." },
      };
    if (event && mode !== "ASSISTED") this.advancing.lower(event.spec.digest);
    const unrecorded = this.recordLowered();
    db.follow();
    const last = this.latest()?.spec;
    // CONTINUOUS was recorded meanwhile. The request covers it too.
    if (
      last &&
      last.digest !== event?.spec.digest &&
      last.record.spec.mode !== "ASSISTED"
    )
      this.advancing.lower(last.digest);
    return {
      status: unrecorded === null ? "RECORDED" : "REQUESTED",
      ...(unrecorded === null ? {} : { unrecorded }),
      ...{ mission, current: this.effective(), sequence: db.seq },
    };
  }
  // Returns why the journal has no record yet. The request stays valid.
  private recordLowered(): string | null {
    const { db, mission } = this;
    if (this.busy()) return "Another writer is active";
    try {
      const decision = enforce(db, "report.write", mission, { mission });
      db.project();
      db.commit(
        this.entry(decision, "ASSISTED", {
          grantedAt: new Date().toISOString(),
        }),
      );
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }
  private screen(subject: string, now: Effective): Screen {
    return {
      command: "mission autonomy",
      subject,
      answer: "CONTINUOUS",
      facts: {
        mission: this.mission,
        "mode now": now.mode + (now.reason ? ", " + now.reason : ""),
        "new mode": "CONTINUOUS",
        lasts: `${lifetimeMs / 3600000} hours at most. It ends earlier if the plan, the policy or the limits of the agents change`,
        effect:
          "One mission advance then takes every next step of this plan without asking you, with its agent calls and their cost",
        "still yours": "Every diff, every open cost and every commit",
      },
      texts: [
        {
          title: "The whole plan",
          text: JSON.stringify(this.spec("dag"), null, 2),
        },
      ],
    };
  }
  // Without execute, only shows what a change needs.
  change(
    mode: Mode,
    options: {
      execute: boolean;
      confirm?: string;
      confirmation?: Confirmation;
    },
  ) {
    if (mode === "ASSISTED") return this.lower(options);
    const { db, mission } = this;
    const before = this.effective();
    const decision = enforce(db, "report.write", mission, { mission });
    this.stopped();
    const live = this.bindings();
    enforce(db, "mission.run", mission, { mission });
    enforce(db, "mission.resume", mission, { mission });
    check(
      live.lockDigest === this.spec("locks").digest,
      "The request, a skill, a plugin or the policy changed after planning. Plan a new mission",
    );
    // The previous record makes each code valid for one change only. A request
    // for ASSISTED that has no record yet ends an earlier code too.
    const previous = this.latest()?.spec.digest ?? null;
    const lowerings = previous ? this.advancing.lowerings(previous) : 0;
    const confirm = digest(
      JSON.stringify(["autonomy", mission, mode, live, previous, lowerings]),
    );
    if (!options.execute)
      return {
        status: "PREVIEW",
        ...{ mission, current: before, requested: mode, confirm },
        validForHours: lifetimeMs / 3600000,
        next: "Repeat with --execute in a terminal. You still review every diff, settle every cost and confirm every commit.",
      };
    check(
      options.confirm === undefined || options.confirm === confirm,
      "Confirmation does not match this change. Review a fresh preview",
    );
    const open = unconfirmed(
      this.screen(confirm, before),
      options.confirmation,
    );
    if (open) return open;
    const now = Date.now();
    this.record(
      this.entry(decision, mode, {
        ...live,
        grantedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + lifetimeMs).toISOString(),
        confirm,
        ...typedInTerminal,
      }),
    );
    return {
      status: "RECORDED",
      mission,
      current: this.effective(),
      sequence: db.seq,
    };
  }
  // A null refusal list means start eligibility was not assessed.
  recordedObstacles() {
    this.db.follow();
    const graph = this.spec("dag") as Graph;
    const limits = this.recordedLimits(graph);
    if (
      graph.tasks.some(({ id }) =>
        exposureStop(
          pending(this.db.records, this.mission, id),
          this.spec("tasks/" + id),
        ),
      )
    )
      limits.push("LOGIN_LEAKED");
    const grant = decide(this.db, "mission.plan", this.mission);
    if (this.spec("locks").policyHash !== grant.policyHash)
      limits.push("POLICY_CHANGED");
    if (budget(this.db, this.mission).remaining() <= 0) limits.push("DEADLINE");
    return { limits, refused: null };
  }
  private recordedLimits(graph: Graph) {
    const { db, mission } = this;
    const limits = this.intentLimit(graph);
    if (this.advancing.requested()) limits.unshift("PAUSE_REQUESTED");
    if (
      openRuns(db.records, mission).some((run) =>
        blocksWork(db.records.get(runPath(run))!.spec),
      )
    )
      limits.push("UNRESOLVED_COST");
    return limits;
  }
  // The state between two runs. Whether an agent task is held, needs a call or
  // may start comes from the reading that the executor itself uses.
  observe(): AutonomyState & {
    refused: Refused[];
    view: DeliveryView | null;
  } {
    const { db, mission } = this;
    db.follow();
    const { state } = this.spec("mission");
    const graph = this.spec("dag") as Graph;
    const phase = this.busy() ? "BUSY" : this.between(state);
    const { order } = dispatchPlan(graph);
    const done = new Set(
      order
        .map(({ task }) => task.id)
        .filter((id) => this.spec("tasks/" + id).state === "COMPLETED"),
    );
    const start = this.agentStart(graph);
    const waiting = start?.held(false) ?? {};
    const reasonOf = (id: string) =>
      Object.hasOwn(waiting, id) ? waiting[id] : null;
    const exposed = new Set<string>();
    const refused = order.flatMap(({ task }): Refused[] => {
      if (!isAgentTask(task) || done.has(task.id)) return [];
      const record = this.spec("tasks/" + task.id);
      if (exposureStop(pending(db.records, mission, task.id), record))
        exposed.add(task.id);
      const first = reasonOf(task.id);
      const all = start?.blockers(task) ?? ["NO_AGENT_SUPPORT"];
      // A task in review needs no call, but a reason of the mission counts.
      const reasons = first
        ? [...new Set([first, ...all])]
        : all.filter((reason) => wide(reason).length);
      if (exposed.has(task.id) && !reasons.includes("LOGIN_LEAKED"))
        reasons.unshift("LOGIN_LEAKED");
      return reasons.length ? [{ task: task.id, reasons }] : [];
    });
    const holds: Hold[] = [],
      barred: Limit[] = [];
    const limits = this.recordedLimits(graph);
    if (phase !== "FINISHED") {
      limits.push(...this.missionLimits());
      limits.push(...refused.flatMap((r) => r.reasons.flatMap(wide)));
    }
    let ready = false;
    for (const { task, after } of order) {
      if (done.has(task.id) || exposed.has(task.id)) continue;
      const waits = pending(db.records, mission, task.id);
      const calls = isAgentTask(task) && !!start?.needsCall(task);
      const reason = reasonOf(task.id);
      if (waits && !calls && !answerTo(db.records, waits)) {
        const settled = waits.reason !== "SETTLE_COST_FIRST";
        holds.push(
          waits.hold === "SETTLE_COST" && settled ? "DECIDE" : waits.hold,
        );
      } else if (![...task.depends, ...after].every((id) => done.has(id)))
        continue;
      else if (reason !== null) barred.push(narrow(reason));
      else ready = true;
    }
    const view = this.sources.delivery?.() ?? null;
    if (view?.refusal) limits.push(...wide(view.refusal));
    const delivery = view?.phase ?? null;
    const taskBlocked =
      state === "SUSPENDED" && hasBlockedTask(db.records, mission);
    return {
      phase,
      taskBlocked,
      ready: ready && !taskBlocked,
      holds,
      barred,
      limits,
      delivery,
      refused,
      view,
    };
  }
  private agentStart(graph: Graph) {
    const { agents } = this.sources;
    if (!agents) return null;
    const { db, mission: name } = this;
    const run = { db, records: new Maestro(db, name), funds: budget(db, name) };
    const mission = this.spec("mission"),
      pins = this.spec("locks");
    return new AgentStart({ ...run, mission, graph, pins }, agents, null);
  }
  private between(state: string): Phase {
    if (state === "PLANNING") return "PLANNED";
    if (state === "BLOCKED" || state === "FINISHED") return state;
    if (state !== "SUSPENDED") return "INTERRUPTED";
    const base = "missions/" + this.mission + "/checkpoints/";
    const last = this.db.events.findLast((e) => e.spec.path.startsWith(base));
    return suspension(last?.spec.record.spec) ?? "INTERRUPTED";
  }
  // A mission of local observers can run without a request. Once a request
  // exists, it must be approved.
  private intentLimit(graph: Graph): Limit[] {
    if (
      !requestOf(this.db.records, this.mission) &&
      !graph.tasks.some(isAgentTask)
    )
      return [];
    const { reason } = readiness(this.db, this.mission);
    if (!reason) return [];
    return [
      changedIntent.has(reason) ? "INTENT_CHANGED" : "INTENT_NOT_APPROVED",
    ];
  }
  private missionLimits(): Limit[] {
    const pins = this.spec("locks"),
      live = this.liveLock();
    const found: Limit[] = [];
    if (budget(this.db, this.mission).remaining() <= 0) found.push("DEADLINE");
    if (pins.policyHash !== live.policyHash) found.push("POLICY_CHANGED");
    if (pins.digest !== live.digest || live.status !== "RESOLVED")
      found.push("LOCK_CHANGED");
    return found;
  }
  // The mode, the next step and what stops it, read now.
  position() {
    const state = this.observe();
    return {
      current: this.effective(),
      next: this.next(state),
      refused: state.refused,
      delivery: deliveryNext(state.view),
    };
  }
  // Tells whether a step changed the work, whatever it reported.
  private progress() {
    const graph = this.spec("dag") as Graph;
    const tasks = graph.tasks.map((t) => {
      const { state, hold, attempt, reason } = this.spec("tasks/" + t.id);
      return [state, hold, attempt, reason];
    });
    const delivery = this.sources.delivery?.() ?? null;
    return JSON.stringify([tasks, delivery]);
  }
  // The mode still holds, under the consent that the wait began with. A later
  // CONTINUOUS belongs to a later command.
  private continuing(consent: string | undefined) {
    return (
      this.effective().mode === "CONTINUOUS" &&
      (consent === undefined || this.latest()?.spec.digest === consent)
    );
  }
  // Tasks without an answer. Null when one of them had a failed or refused
  // call, because the operator reviews that before anything else continues.
  private unanswered(): string[] | null {
    const { db, mission } = this;
    const open = (this.spec("dag") as Graph).tasks.flatMap(({ id }) => {
      const waits = pending(db.records, mission, id);
      return waits && waits.hold !== "CHAT" && !answerTo(db.records, waits)
        ? [{ id, kind: waits.subject.kind }]
        : [];
    });
    return open.some(({ kind }) => kind === "RETRY")
      ? null
      : open.map(({ id }) => id);
  }
  // Returns null when a step became possible, or why the wait ended. It holds
  // no lease, so the operator can answer, pause or run the mission elsewhere.
  private async answered(
    over: () => boolean,
    patience: Patience,
    consent: string | undefined,
  ) {
    let told = false;
    for (;;) {
      const next = this.next(this.observe());
      if (!this.continuing(consent)) return "MODE_ENDED";
      if (over()) return "TIME";
      if (next.step) return null;
      if (!answerable.has(next.stop)) return next.stop;
      const tasks = this.unanswered();
      if (!tasks) return "CALL_FAILED";
      if (!told) patience.waiting(tasks);
      told = true;
      const { seq } = this.db;
      const review = performance.now() + reviewMs;
      do {
        await delay(pollMs);
        this.db.follow();
      } while (
        this.db.seq === seq &&
        !this.advancing.own() &&
        !over() &&
        performance.now() < review
      );
      // The files of a commit appear just after it.
      if (this.db.seq !== seq) await delay(pollMs);
    }
  }
  // With patience, a review or a question does not end the command. The answer
  // of the operator lets it go on, within the same mode, limits and stops.
  async advance(steps: Steps, patience?: Patience) {
    check(
      !patience || this.effective().mode === "CONTINUOUS",
      "Use --wait only with CONTINUOUS. See mission autonomy",
    );
    const consent = patience && this.latest()?.spec.digest;
    this.advancing.begin();
    let result = await this.take(steps, true, consent);
    if (!patience) return result;
    this.advancing.wait();
    const ms = patience.minutes * 60_000;
    // Either clock can end it, so a changed one never extends it.
    const mono = performance.now() + ms,
      wall = Date.now() + ms;
    const over = () => performance.now() >= mono || Date.now() >= wall;
    let continued = 0;
    let ended: string | null = null;
    // The end of the journal when the last step began.
    let began: number | null = null;
    while (!ended)
      try {
        began = null;
        if (!answerable.has(result.next.stop))
          ended = result.next.stop ?? "MODE_ENDED";
        else if (continued === maxContinuations) ended = "CONTINUATIONS";
        else {
          ended = await this.answered(over, patience, consent);
          // The last step was read before the wait.
          if (ended) result = { ...result, ...this.position() };
        }
        if (ended) break;
        const { taken } = result;
        began = this.db.seq;
        result = await this.take(steps, false, consent);
        result.taken.unshift(...taken);
        if (result.taken.length && result.status === "STOPPED")
          result.status = "ADVANCED";
        continued++;
        // The mode or a limit changed just before the step.
        if (result.next.step) ended = "MODE_ENDED";
      } catch (error) {
        // A step that recorded something reports its own error.
        if (
          policyReadable(this.db) ||
          (began !== null && this.db.seq !== began)
        )
          throw error;
        ended = "POLICY_UNREADABLE";
        result = { ...result, ...withoutPolicy };
      }
    return { ...result, continuation: { continued, ended } };
  }
  // The command of the operator covers the first step in both modes. Each other
  // step needs a mode, a state and limits read after the previous one.
  private async take(
    steps: Steps,
    commanded: boolean,
    consent: string | undefined,
  ) {
    const taken: Step[] = [];
    let refusals: unknown;
    let state = this.observe();
    // next() and continuing() can follow a newer journal than the observation.
    let sequence = this.db.seq;
    let next = this.next(state);
    let refusal: StepRefusal | null = null;
    while (next.step && (commanded || this.continuing(consent))) {
      const take = steps[next.step];
      if (!take && next.step === "PREPARE_DELIVERY") {
        next = halted("MESSAGE_NEEDED");
        break;
      }
      check(take, "This build cannot take the step " + next.step);
      const before = this.progress();
      const seen = this.db.seq;
      const explicit = commanded && taken.length === 0;
      const original = consent ?? this.latest()?.spec.digest;
      const verifyConsent = () => {
        if (!explicit) {
          check(
            original && this.continuing(original),
            "Continuous consent changed. Review mission autonomy",
          );
          const grant = this.latest()!.spec.record.spec;
          const now = Date.now();
          check(
            now >= Date.parse(grant.grantedAt) &&
              now < Date.parse(grant.expiresAt),
            "Continuous consent expired. Review mission autonomy",
          );
        }
        check(!this.advancing.requested(), "Advance paused or cancelled");
      };
      let result: unknown;
      try {
        result = await take(
          state.view
            ? {
                sequence,
                id: state.view.id,
                phase: state.view.phase,
                verifyConsent,
              }
            : null,
        );
      } catch (error) {
        // Read before the events of other processes are added.
        const recorded = this.db.seq !== seen;
        // The pause came before the step recorded anything.
        this.db.follow();
        if (this.advancing.own() && this.db.seq === seen) {
          next = halted("PAUSE_REQUESTED");
          break;
        }
        if (leaseBusy(error)) {
          // The result of a step that began is not saved, so it is an error.
          if (recorded) throw error;
          state = this.observe();
          next = halted("MISSION_BUSY");
          break;
        }
        if (
          this.db.seq === seen ||
          this.spec("mission").reason !== rulesChanged
        )
          throw error;
        state = this.observe();
        next = this.next(state);
        // Restored meanwhile. The operator still decides whether to continue.
        if (next.step) next = halted("LOCK_CHANGED");
        break;
      }
      // Starts that the step refused. Reading the state does not find them all.
      ({ refusals } = result as Data);
      refusal = stepRefusal(next.step, result);
      // The operator stopped it, so it is not done.
      const stopped = (result as Data).status === "INTERRUPTED";
      if (!refusal && !stopped) taken.push(next.step);
      state = this.observe();
      sequence = this.db.seq;
      next = this.next(state);
      if (refusal && next.step) {
        const conflict = refusal.reason === "CONFLICT";
        next = halted(conflict ? "RESOLVE_CONFLICT" : "DELIVERY_REFUSED");
      }
      if (next.by !== "SQUADRON" || !this.continuing(consent)) break;
      if (this.progress() === before) next = halted("NO_PROGRESS");
    }
    const event = this.latest();
    if (event && this.advancing.lowerings(event.spec.digest))
      this.recordLowered();
    return {
      status: refusal ? "BLOCKED" : taken.length ? "ADVANCED" : "STOPPED",
      mission: this.mission,
      taken,
      next,
      refused: state.refused,
      ...(refusal ? { refusal } : {}),
      ...(refusals ? { refusals } : {}),
      delivery: deliveryNext(state.view),
      current: this.effective(),
    };
  }
}

// Read-only.
export const autonomyPosition = (autonomy: MissionAutonomy) => ({
  status: "OBSERVED",
  ...autonomy.position(),
});

// Read-only without a requested mode.
export function autonomyCommand(
  autonomy: MissionAutonomy,
  options: {
    mode?: string;
    execute: boolean;
    confirm?: string;
    confirmation?: Confirmation;
  },
) {
  const { mode, ...change } = options;
  if (mode !== undefined) {
    check(
      (modes as readonly string[]).includes(mode),
      "Use --mode ASSISTED or --mode CONTINUOUS",
    );
    return autonomy.change(mode as Mode, change);
  }
  return autonomyPosition(autonomy);
}
