import { importedThrough } from "../domain/continuity.js";
import { deliveryAt } from "../domain/delivery.js";
import { isAgentTask } from "../domain/execution.js";
import type { Data, Entry } from "../domain/record.js";
import {
  dispatchPlan,
  readyTasks,
  type Graph,
  type Planned,
  type Task,
} from "../graph/index.js";
import {
  answerTo,
  chatNow,
  pending,
  type Pending,
} from "../maestro/decision.js";
import type { TaskChecks, TaskFacts, Waits, Why } from "./contracts.js";

const codes: Partial<Record<Why, string[]>> = {
  QUESTION: ["OPERATOR_QUESTION"],
  REJECTED: ["Rejected by the operator"],
  COST_NOT_SETTLED: [
    "SETTLE_COST_FIRST",
    "UNRESOLVED_COST",
    "COST_UNKNOWN",
    "UNCAPPED_RUN_OPEN",
  ],
  COST_CEILING: ["COST_ABOVE_CEILING", "CALL_CEILING_UNENFORCEABLE"],
  BUDGET_USED: ["Mission budget exhausted", "MISSION_BUDGET_EXHAUSTED"],
  DEADLINE: ["Deadline reached before observation", "deadline", "DEADLINE"],
  ATTEMPTS_USED: ["ATTEMPTS_EXHAUSTED"],
  POLICY_DENIED: [
    "Capability denied",
    "POLICY_DENY",
    "LESSONS_DENIED",
    "SUMMARY_DENIED",
    "PROFILE_CI_CD",
  ],
  LOGIN_LEAKED: ["LOGIN_LEAKED"],
  CONSENT_MISSING: [
    "OPERATOR_CONSENT_MISSING",
    "AGENT_NOT_IN_OPT_IN",
    "CHAT_NOT_IN_OPT_IN",
    "JOURNAL_HISTORY_CHANGED",
  ],
  REQUEST_NOT_APPROVED: [
    "REQUEST_NOT_READY",
    "REQUEST_MISSING",
    "REQUEST_ALTERED",
    "REQUEST_REJECTED",
    "UNRESOLVED_AMBIGUITY",
    "MISSION_REPLACED",
    "PLAN_NOT_BOUND",
    "NOT_APPROVED",
    "CHANGE_UNDECIDED",
    "IMPORTED_DECISION",
  ],
  AGENT_UNAVAILABLE: [
    "NO_PROVIDER_LEFT",
    "PROVIDER_NOT_LISTED",
    "PROGRAM_NOT_FOUND",
    "PROGRAM_OPTIONS_MISSING",
    "PROGRAM_INSPECTION_FAILED",
    "LOGIN_MISSING_OR_EXPIRING",
    "LOGIN_USES_API_KEY",
    "SANDBOX_UNAVAILABLE",
    "CONTAINMENT_UNENFORCEABLE",
    "UNKNOWN_AGENT",
    "NETWORK_DOWN",
    "EGRESS_NOT_OPENED",
    "WORKTREE_NOT_CREATED",
    "WORKTREE_NOT_REMOVED",
  ],
  AGENT_FAILED: [
    "PROGRAM_REPORTED_FAILURE",
    "PROCESS_TREE_UNKNOWN",
    "NO_FINAL_REPORT",
    "WORKTREE_UNREADABLE",
    "DIFF_INCOMPLETE",
    "UNEXPECTED_EXIT",
    "OUTPUT_LIMIT",
    "RUNNER_FAILED",
  ],
  AGENT_LIMIT: ["PROVIDER_LIMIT", "UNCAPPED_RUN_NEEDS_EXCLUSIVITY"],
  OUT_OF_SCOPE: [
    "PATH_NOT_IN_OPT_IN",
    "PATH_OUTSIDE_SCOPE",
    "PROTECTED_PATH",
    "HIDDEN_PATH",
    "UNSAFE_FILE_TYPE",
    "UNSUPPORTED_FILE_NAME",
    "TOO_MANY_CHANGES",
  ],
  INPUT_NOT_USABLE: [
    "CONTEXT_UNAVAILABLE",
    "BASE_REVISION_CHANGED",
    "PROMPT_UNSUPPORTED_OR_SENSITIVE",
    "CHAT_TEXT_TOO_LONG",
  ],
  RESULT_DIFFERS: ["unmet observation"],
  DOCS_MISSING: ["Matching version evidence required"],
  MANUAL_STEP: ["manual intervention required"],
  INTERRUPTED: [
    "RUNNER_INTERRUPTED",
    "CANCELLED",
    "START_NOT_RECORDED",
    "NOT_STARTED",
    "ATTEMPT_MISSING",
    "RUN_MISSING",
  ],
  LOW_DISK: ["LOW_DISK"],
  PAUSING: ["PAUSING"],
};
const exact = new Map(
  Object.entries(codes).flatMap(([why, reasons]) =>
    reasons.map((reason): [string, Why] => [reason, why as Why]),
  ),
);
const forms: [RegExp, Why][] = [
  [/^CREDENTIAL_IN_/, "LOGIN_LEAKED"],
  [/^PROJECT_(OPT_IN|STATE)_/, "CONSENT_MISSING"],
  [/^INPUT_/, "INPUT_NOT_USABLE"],
  [/^FINDINGS_/, "AGENT_FAILED"],
  [/_CEILING$/, "COST_CEILING"],
];
function whyOf(reason: unknown): Why {
  // Some codes name a program or a check after a colon.
  const [text] = String(reason).split(":", 1);
  return (
    exact.get(text) ?? forms.find(([form]) => form.test(text))?.[1] ?? "OTHER"
  );
}
// What the owner has to do. A hand-over that stopped in the middle is repeated
// with the same command, and work that is out of time can still be returned.
function whyOwner(records: History["records"], asked: Pending): Why {
  if (asked.subject.kind === "QUESTION") return "QUESTION";
  if (asked.hold !== "CHAT") return whyOf(asked.reason);
  const { chat } = chatNow(records, asked);
  return chat && ["HANDED_OVER", "EXPIRED"].includes(chat.state)
    ? "IN_EDITOR"
    : "CHAT_OFFERED";
}

interface History {
  readonly records: ReadonlyMap<string, Entry>;
  readonly events: readonly Entry[];
}
// The last change that was prepared for each mission. One that came with an
// import says nothing about this project.
function lastChanges({ events, records }: History) {
  const found = new Map<string, Data>();
  // Only a project with deliveries pays for reading the history.
  if (![...records].some(([path, record]) => deliveryAt(path, record)))
    return found;
  const paths = new Map<string, string>(),
    recorded = new Map<string, number>();
  for (const { spec } of events) {
    const made = deliveryAt(spec.path, spec.record);
    if (!made) continue;
    recorded.set(spec.path, spec.sequence);
    if (spec.action === "DELIVERY_PREPARED" && made.delivery.kind === "CHANGE")
      paths.set(made.delivery.mission, spec.path);
  }
  const through = importedThrough(events);
  for (const [mission, path] of paths)
    if (recorded.get(path)! > through)
      found.set(mission, records.get(path)!.spec);
  return found;
}

function counted(
  of: TaskChecks["of"],
  results: Data[],
  good: string,
  bad: string,
): TaskChecks | undefined {
  const count = (status: string) =>
    results.filter((r) => r.status === status).length;
  const passed = count(good),
    failed = count(bad);
  return passed + failed ? { of, passed, failed } : undefined;
}

export interface MissionReading {
  mission: string;
  graph: Graph;
  budget: Data;
  session: unknown;
  // Whether this mission holds the writer lease now.
  executing: boolean;
  // Tasks whose attempt is known to be under way.
  active: ReadonlySet<string>;
}
const most = 8;
const isTime = (text: string) =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(text) &&
  Number.isFinite(Date.parse(text));
// A record never changes, and the page asks every few seconds, so its time is
// checked once.
const times = new WeakMap<Entry, string | null>();
function sinceOf(record: Entry) {
  let found = times.get(record);
  if (found === undefined) {
    const { createdAt } = record.metadata;
    times.set(record, (found = isTime(createdAt) ? createdAt : null));
  }
  return found;
}

// The order of the executor, and the tasks that must end before each one. A plan
// never changes, so it is worked out once.
interface Plan {
  order: readonly Planned[];
  after: ReadonlyMap<string, string[]>;
}
const plans = new WeakMap<Task[], Plan>();
function planOf(graph: Graph) {
  let found = plans.get(graph.tasks);
  if (!found) {
    const { order } = dispatchPlan(graph);
    const after = new Map(order.map((item) => [item.task.id, item.after]));
    plans.set(graph.tasks, (found = { order, after }));
  }
  return found;
}

type TaskRecords = ReadonlyMap<string, Entry | undefined>;
export const taskRecords = (
  records: History["records"],
  mission: string,
  tasks: readonly Task[],
): TaskRecords =>
  new Map(
    tasks.map(({ id }) => [
      id,
      records.get("missions/" + mission + "/tasks/" + id + ".yaml"),
    ]),
  );

// Reads the facts of each task from existing records, for one answer.
export class TaskReader {
  private changes?: ReturnType<typeof lastChanges>;
  constructor(
    private readonly history: History,
    // How the answer names a task.
    private readonly label: (id: string) => string,
  ) {}
  // A caller that already looked the records up passes them.
  read(
    seen: MissionReading,
    entries: TaskRecords = taskRecords(
      this.history.records,
      seen.mission,
      seen.graph.tasks,
    ),
  ): (task: Task) => TaskFacts {
    const { mission, budget } = seen;
    const waits = this.waits(seen, (id) => entries.get(id)?.spec);
    const attempts = Object.values<Data>(budget.attempts ?? {});
    return (task) => {
      const record = entries.get(task.id);
      if (!record) return {};
      const { state, reason, run } = record.spec;
      // A task record changes only when its state does.
      const since = sinceOf(record);
      const waiting = waits(task, state);
      const checks = isAgentTask(task)
        ? this.delivered(mission, run)
        : counted(
            "TASK",
            attempts.filter((attempt) => attempt.task === task.id),
            "OBSERVED",
            "UNMET",
          );
      return {
        ...(since ? { since } : {}),
        ...(state === "BLOCKED" && reason ? { blocked: whyOf(reason) } : {}),
        ...(waiting ? { waits: waiting } : {}),
        ...(checks ? { checks } : {}),
      };
    };
  }
  // The order of the reasons is the one of the executor: an answer first, then
  // the tasks before it, then a free slot. A recorded reason of the slot shows
  // that nothing else holds its task.
  private waits(
    seen: MissionReading,
    specOf: (id: string) => Data | undefined,
  ) {
    const { records } = this.history;
    const { mission, graph, budget, active } = seen;
    // Only a task that still waits needs the plan.
    const writersOf = (id: string) => planOf(graph).after.get(id)!.filter(open);
    const stateOf = (id: string) => specOf(id)?.state;
    const completed = (id: string) => stateOf(id) === "COMPLETED";
    const open = (id: string) => !completed(id);
    const by = (ids: string[]) => ({
      by: ids.slice(0, most).map(this.label),
    });
    // A task that never started waits for no answer.
    const held = (id: string, state: string) =>
      state === "PENDING" ? null : pending(records, mission, id);
    // This execution started it, so it has a slot or gave it back.
    const taken = (id: string) => specOf(id)?.session === seen.session;
    const busy = (id: string) => {
      const state = stateOf(id);
      if (state === "PENDING") return false;
      if (taken(id)) return true;
      const asked = held(id, state);
      if (!asked || answerTo(records, asked)) return false;
      // An assigned one starts again without an answer, unless a chat has it.
      return state !== "ASSIGNED" || asked.hold === "CHAT";
    };
    // The task that the recorded reason of an empty slot is about, which is the
    // first ready one. A start refused again after a resume can leave no record,
    // so a later task may be the one, and then nothing is said.
    const { vacancy } = budget;
    const explain = () => {
      if (!seen.executing || vacancy?.session !== seen.session)
        return undefined;
      const ready = readyTasks(planOf(graph).order, completed, busy);
      const [first] = ready;
      return first && (stateOf(first.task.id) === "PENDING" || !ready[1])
        ? first.task.id
        : undefined;
    };
    // A conflict is read from the plan, for each task.
    const explained =
      vacancy?.reason === "WRITE_CONFLICT" ? undefined : explain();
    return (task: Task, state: string): Waits | undefined => {
      if (state === "COMPLETED" || state === "BLOCKED") return undefined;
      if (task.id === explained && !writersOf(task.id).length)
        return {
          for: "SLOT",
          why: whyOf(vacancy.reason),
          ...(vacancy.by?.length ? by(vacancy.by) : {}),
        };
      const asked = held(task.id, state);
      // The executor writes this one just before each reservation.
      const starting = seen.executing && asked?.reason === "START_NOT_RECORDED";
      if (asked && !starting && !answerTo(records, asked))
        return asked.subject.kind === "DIFF"
          ? { for: "REVIEWER" }
          : {
              for: "OWNER",
              why: whyOwner(records, asked),
            };
      if (active.has(task.id))
        return isAgentTask(task) ? { for: "AGENT" } : undefined;
      const needs = task.depends.filter(open);
      if (needs.length) return { for: "DEPENDENCY", ...by(needs) };
      const writers = writersOf(task.id);
      if (writers.length) return { for: "LOCK", ...by(writers) };
      if (!seen.executing) return { for: "MISSION" };
      if (state !== "PENDING" && taken(task.id)) return undefined;
      // Otherwise it starts in a moment, or its reason is not recorded.
      return active.size >= graph.parallel ? { for: "SLOT" } : undefined;
    };
  }
  private delivered(mission: string, run: unknown) {
    if (!run) return undefined;
    this.changes ??= lastChanges(this.history);
    const change = this.changes.get(mission);
    return change?.runs.some((r: Data) => r.run === run)
      ? counted("DELIVERY", change.checks, "PASSED", "FAILED")
      : undefined;
  }
}
