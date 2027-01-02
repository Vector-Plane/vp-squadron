import type { Graph, Task } from "../graph/index.js";
import { digest } from "../policies/files.js";
import type { Change, Lease, ProjectView } from "./journal.js";
import type { ChatOffer } from "./chat.js";
import type { Data, Entry } from "./record.js";

// Runs one task from its recorded state. The task record is the only result, so
// a crash and a normal return are read in the same way.
export interface TaskExecutor {
  execute(task: Task): Promise<void>;
}

// Why a task waits for the operator while independent work continues.
export type Hold = "REVIEW" | "SETTLE_COST" | "DECIDE" | "CHAT";
export type TaskEnd =
  | { end: "DONE" }
  | { end: "HELD"; hold: Hold }
  | { end: "FAILED"; reason: string };

// Reads how the execution of a task ended from its record. A held task names its
// hold in the same commit that stops it and drops it when it advances.
export function taskEnd({ state, hold, reason }: Data): TaskEnd {
  if (state === "COMPLETED") return { end: "DONE" };
  if (hold && state !== "BLOCKED") return { end: "HELD", hold };
  return { end: "FAILED", reason: String(reason ?? state) };
}

// The operator's choices for one agent task. Providers are tried in this order.
export interface AgentSpec {
  providers: string[];
  prompt: string;
  paths: string[];
  // The most that one call may cost.
  budgetUsd: number;
  // The most that every attempt of this task may cost together.
  totalUsd?: number;
  wallMs: number;
  // selected (default): only chosen files. commit: the whole revision.
  reach?: "selected" | "commit";
  // Offered as well, if the revision has them.
  files?: string[];
}
export type AgentTask = Task & { action: "handoff"; agent: AgentSpec };
// A handoff without an agent stays manual.
export const isAgentTask = (task: Task): task is AgentTask =>
  task.action === "handoff" && !!(task as Partial<AgentTask>).agent;
// The tasks before this one, direct or not, dependencies first.
export function tasksBefore(graph: Graph, task: Task): Task[] {
  const found: Task[] = [];
  const seen = new Set<string>();
  const visit = ({ depends }: Task) => {
    for (const id of depends) {
      const before = graph.tasks.find((t) => t.id === id);
      if (!before || seen.has(id)) continue;
      seen.add(id);
      visit(before);
      found.push(before);
    }
  };
  visit(task);
  return found;
}
// Their accepted diffs are the starting point of the agent of this task.
export const agentSources = (graph: Graph, task: Task): string[] =>
  tasksBefore(graph, task)
    .filter(isAgentTask)
    .map(({ id }) => id);
// The default offers the chosen files only.
export const reachOf = ({ agent }: AgentTask) => agent.reach ?? "selected";
// The operator's own limits for this project, read by the plan and the runner.
export const agentOptIn = ".squadron/policies/agent-runner.yaml";
// A pause waits for a running call, so this also bounds that wait.
export const maxAgentWallMs = 120000;
// Creating the checkout and reviewing it take time outside the call itself.
export const agentMarginMs = 30000;

// Why a task that is ready cannot use a free slot.
export type SlotReason =
  | "PROVIDER_LIMIT"
  | "COST_CEILING"
  | "UNRESOLVED_COST"
  | "WRITE_CONFLICT"
  | "LOW_DISK"
  | "PAUSING";

// What the operator allows beside the calls already running in the mission.
// Without it a mission makes one call at a time.
export interface AgentLimits {
  // Simultaneous calls of one provider. One when not configured.
  concurrent?(provider: string): number | undefined;
  // A program that cannot stop itself at its ceiling runs with no other call.
  exclusive?(provider: string): boolean;
  // False when the task only has an operator answer to apply or to wait for. It
  // then needs no provider and no limit refuses it. True when absent.
  needsCall?(task: AgentTask): boolean;
  // Asked before every start and once per second while a slot is empty, so both
  // must be cheap.
  refusal?(
    task: AgentTask,
  ): "COST_CEILING" | "UNRESOLVED_COST" | "LOW_DISK" | null;
}

// One accepted diff that another run left.
export interface RunInput {
  run: string;
  diffDigest: string;
}
// One leg of one attempt. The run ID derives from the attempt and the leg, so
// the same leg cannot produce two runs.
export interface RunRequest {
  run: string;
  mission: string;
  task: AgentTask;
  // Every task before it, direct or not. Their results can be told to it.
  follows: string[];
  attemptId: string;
  leg: number;
  provider: string;
  baseRevision: string;
  // Applied to the revision in this order before the agent starts. The diff of
  // this run does not contain them.
  inputs: RunInput[];
  // The run or decision subject that led to this one.
  causedBy: string | null;
  // Digests of the lessons that the plan showed. No other lesson is sent.
  lessons: string[];
  // Every earlier attempt and leg counts. null: the plan states no such limit.
  ceilings: { taskMicroUsd: number | null; missionMicroUsd: number | null };
}
// What the reservation records. Never the prompt or the login.
export interface RunIntent {
  request: RunRequest;
  ceilingMicroUsd: number;
  pins: Data;
}
// The adapter may keep the login and other private material in its own subtype.
export interface PreparedRun {
  refusal: null;
  intent: RunIntent;
}
// Refused before any reservation, so it has no cost.
export interface RunRefusal {
  refusal: string;
}

export type CostBasis =
  "MEASURED" | "DECLARED" | "NOT_STARTED" | "UNKNOWN" | "NOT_METERED";
export interface RunResult {
  status: "REVIEW_REQUIRED" | "REJECTED" | "FAILED" | "INCONCLUSIVE";
  reason: string;
  costBasis: CostBasis;
  costMicroUsd: number | null;
  diffDigest: string | null;
  // Other observations of the adapter, recorded with the run.
  observed: Data;
}

export interface SummaryOmitted {
  omitted: string;
  // Of the text that did not fit.
  bytes?: number;
  leftOut?: undefined;
  reasonsLeftOut?: undefined;
  reasonFits?: boolean;
}
// A timer alone cannot interrupt synchronous setup. Mission adapters must
// recheck authority at the process boundary, including offline probes.
export interface AgentSupervision {
  readonly signal: AbortSignal;
  readonly checkOwner: () => void;
  readonly beforeSpawn: () => void;
}

export interface AgentTasks {
  // One synchronous reading of many tasks. They share the settings, the policy
  // and the revision that it finds first. It must not start or record anything.
  reading<T>(read: () => T): T;
  plan(
    task: AgentTask,
    provider: string,
    // What the next call starts from. Without the optional part: the current
    // revision, without accepted diffs, and every active lesson.
    start: Pick<RunRequest, "mission" | "follows"> &
      Partial<Pick<RunRequest, "baseRevision" | "inputs" | "lessons">> & {
        // Not recorded yet. The summary says whether it will be told.
        reason?: { attempt: number; value: string };
      },
  ): {
    blockers: string[];
    ceilingMicroUsd: number;
    // Absent when the provider cannot be used. Null when it was not measured.
    promptBytes?: number | null;
    // Of the whole text that the call sends.
    inputBytes?: number;
    // Why a size is missing. The blockers can have other causes.
    unmeasured?: string;
    // Only for a selection: how many files are offered, the size of their list,
    // and why others are not.
    offered?: { files: number; bytes: number; omitted: Record<string, number> };
    // Only if the opt-in sends lessons: their text, and why others are not sent.
    lessons?: { sent: Data[]; omitted: Record<string, number>; digest: string };
    // Only if the opt-in tells agents about the mission: the exact text, or why
    // there is none.
    summary?:
      | {
          text: string;
          bytes: number;
          leftOut?: number;
          reasonsLeftOut?: number;
          reasonFits?: boolean;
        }
      | SummaryOmitted;
    // Only for a task of an editor chat.
    chat?: ChatOffer;
  };
  // The part of prepare that starts no agent program and writes nothing.
  refusal(run: RunRequest): string | null;
  prepare(
    run: RunRequest,
    supervision: AgentSupervision,
  ): Promise<PreparedRun | RunRefusal>;
  // Null without valid agent limits in the project.
  optInDigest(mission?: string): string | null;
  // Changes with the total limit and the quotas of the operator.
  limitDigest(): string;
  // Providers of the opt-in, while the operator consent is current.
  consented(mission?: string): string[];
  // The supervisor may observe the lease. Settlement stays with the run book.
  execute(run: PreparedRun, supervision: AgentSupervision): Promise<RunResult>;
  // The exact reviewed bytes, or null when they are missing or different.
  diff(run: string, diffDigest: string): { file: string; bytes: Buffer } | null;
}

// Every call is one commit under the lease of the caller, and the private
// operator record follows it. That record has its own lock, so a call waits and
// `others` is built only when nothing can change before the commit.
export interface RunBook {
  find(run: string): Data | undefined;
  // Open runs of the mission whose process still lives outside this one.
  active(mission: string): string[];
  reserve(run: RunIntent, others: () => Change[], lease: Lease): Promise<void>;
  // Committed immediately before the process is created. Without it, a run whose
  // owner died is proven not started.
  dispatched(run: string, lease: Lease): Promise<void>;
  settle(
    run: string,
    result: RunResult,
    others: () => Change[],
    lease: Lease,
  ): Promise<void>;
}

// Everything Maestro needs to run agent tasks. Without it a plan refuses them.
export interface AgentSupport {
  tasks: AgentTasks;
  book: RunBook;
  // Absent: one call at a time. The operator states no higher number yet.
  limits?: AgentLimits;
  // Asked before every reservation. Absent: no such condition in this build.
  readiness?(
    db: ProjectView & { readonly events: readonly Entry[] },
    mission: string,
  ): { status: "APPROVED" | "BLOCKED"; reason: string | null };
}

export const runPath = (run: string) =>
  "operations/agent-runs/" + run + ".yaml";

// A task or handover index alone cannot identify another attempt's result.
export function matchesTaskRun(
  records: ReadonlyMap<string, Entry>,
  mission: string,
  id: string,
  attempt: unknown,
  run: Data,
) {
  return (
    typeof run.run === "string" &&
    run.run.length > 0 &&
    typeof run.attemptId === "string" &&
    run.attemptId.length > 0 &&
    records.get(runPath(run.run))?.spec === run &&
    run.mission === mission &&
    run.task === id &&
    run.attemptId === attempt
  );
}

// What a record keeps of it. The facts stay in their own records, where a later
// restriction still reaches them.
export const withoutText = ({ text: _, ...kept }: Data): Data => kept;
// What one recorded call was told about its mission. A call that never started
// was told nothing. Null when the opt-in sent nothing.
export function summaryReceived({ run, context, costBasis }: Data) {
  if (!context?.summary) return null;
  const none = costBasis === "NOT_STARTED";
  return {
    run: String(run),
    ...(none ? { omitted: "NOT_STARTED" } : context.summary),
  } as Data;
}
// The lessons that one recorded call received, and why it did not get others. A
// call that never started received none. Null when the opt-in sent none.
export function lessonsReceived({ run, context, costBasis }: Data) {
  if (!context?.lessons) return null;
  const { sent, omitted } = context.lessons;
  const none = costBasis === "NOT_STARTED";
  return { run: String(run), sent: (none ? [] : sent) as Data[], omitted };
}
// No build writes an assignment without its attempt, but an imported journal can
// hold one. An answer and a start both name the attempt, so neither is possible.
export const attemptMissing = ({ state, attemptId }: Data) =>
  ["ASSIGNED", "IN_PROGRESS"].includes(state) && !attemptId;
// A mission that never ran has no checkpoint to refuse it, so a first start asks this.
export const lostAttempt = (
  records: ReadonlyMap<string, Entry>,
  mission: string,
) =>
  [...records.values()].some(
    ({ kind, spec }) =>
      kind === "Task" && spec.mission === mission && attemptMissing(spec),
  );
// An unknown status or cost counts as open.
export const openRun = ({ status, costBasis }: Data) =>
  !["REVIEW_REQUIRED", "REJECTED", "FAILED", "INCONCLUSIVE"].includes(status) ||
  !["MEASURED", "DECLARED", "NOT_STARTED"].includes(costBasis);

// Whether the plan allows one more attempt after the current one.
export const attemptsLeft = (task: Data, { maxAttempts, costBudget }: Data) =>
  task.attempt < Math.min(maxAttempts, costBudget);

// Everything an answer applies to. A different revision, plan, attempt or
// content is a different subject and refuses an earlier answer.
export interface Subject {
  kind: "DIFF" | "QUESTION" | "RETRY";
  mission: string;
  task: string;
  attemptId: string | null;
  revision: string;
  fingerprint: string;
  lockDigest: string;
  // Digest of the diff, of the question with its options or of the run result.
  content: string;
}
// The only record of an operator answer. Runs and tasks refer to it by subject.
export interface Decision {
  subject: string;
  // accept, reject, retry or the key of one option. Never free text.
  answer: string;
  reviewer: "OPERATOR";
  // Absent on answers from builds without the typed code.
  confirmation?: "TYPED_IN_TERMINAL";
  formalApproval: false;
}
// The field order is fixed here, not by the caller.
export const subjectDigest = (s: Subject) =>
  digest(
    JSON.stringify([
      s.kind,
      s.mission,
      s.task,
      s.attemptId,
      s.revision,
      s.fingerprint,
      s.lockDigest,
      s.content,
    ]),
  );
export const decisionPath = (subject: string) =>
  "operations/decisions/" + subject.slice(0, 16) + ".yaml";

// The program wrote the login it was given into its output or its files.
export const leakedLogin = ({ reason, violations }: Data) =>
  /^CREDENTIAL_IN_/.test(String(reason)) ||
  (Array.isArray(violations) && violations.includes("CREDENTIAL_IN_FILES"));
