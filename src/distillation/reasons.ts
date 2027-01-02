import { boundaries } from "../adapters/runner/programs.js";

// Every reason that the product writes for a stop or a wait. A form is not
// enough to show one: any text in capitals has the form of a code.
export const reasons = {
  mission: [
    "PAUSED",
    "ESCALATED",
    "BUDGET_EXHAUSTED",
    "WORKSPACE_DRIFT",
    "PLAN_RULES_CHANGED",
    "SERVICE_STOPPED",
  ],
  task: [
    "OPERATOR_QUESTION",
    "START_NOT_RECORDED",
    "RUNNER_INTERRUPTED",
    "RUNNER_FAILED",
    "NOT_STARTED",
    "PROVIDER_NOT_LISTED",
    "NO_PROVIDER_LEFT",
    "ATTEMPTS_EXHAUSTED",
    "MISSION_BUDGET_EXHAUSTED",
    "SETTLE_COST_FIRST",
    "RUN_MISSING",
    // Not recorded. An imported task was started and names no attempt.
    "ATTEMPT_MISSING",
    "REQUEST_NOT_READY",
    "CHAT_WORK",
  ],
  provider: ["QUOTA", "UNAVAILABLE", "AUTH", "LOGIN_LEAKED"],
  run: [
    "CREDENTIAL_IN_FILES",
    "CREDENTIAL_IN_OUTPUT",
    "PROCESS_TREE_UNKNOWN",
    "CANCELLED",
    "DEADLINE",
    "LOW_DISK",
    "NETWORK_DOWN",
    "OUTPUT_LIMIT",
    "NO_FINAL_REPORT",
    "WORKTREE_UNREADABLE",
    "WORKTREE_NOT_CREATED",
    "WORKTREE_NOT_REMOVED",
    "PROTECTED_PATH",
    "UNSAFE_FILE_TYPE",
    "PATH_OUTSIDE_SCOPE",
    "HIDDEN_PATH",
    "TOO_MANY_CHANGES",
    "UNSUPPORTED_FILE_NAME",
    "DIFF_INCOMPLETE",
    "COST_ABOVE_CEILING",
    "PROGRAM_REPORTED_FAILURE",
    "UNEXPECTED_EXIT",
    "COST_UNKNOWN",
    "UNREVIEWED_CHANGE",
    "EGRESS_NOT_OPENED",
    // A run that reviewed the change of another run.
    "FINDINGS_MISSING",
    "FINDINGS_INVALID",
    "FINDINGS_EXCESSIVE",
    "FINDINGS_OUTSIDE_CHANGE",
    // The hand-over of a task to an editor chat.
    "RELEASED",
    "ABANDONED",
    "NO_CHANGES",
    "HIDDEN_NAME",
    "TOO_LARGE",
    "MCP_CONFIG_CHANGED",
    "SECRET_FOUND",
    "COPY_MISSING",
  ],
  start: [
    "POLICY_DENY",
    "LESSONS_DENIED",
    "SUMMARY_DENIED",
    "PROFILE_CI_CD",
    "SANDBOX_UNAVAILABLE",
    "PROGRAM_NOT_FOUND",
    "PROGRAM_INSPECTION_FAILED",
    "PROGRAM_OPTIONS_MISSING",
    "LOGIN_USES_API_KEY",
    "LOGIN_MISSING_OR_EXPIRING",
    "PROMPT_UNSUPPORTED_OR_SENSITIVE",
    "PATH_NOT_IN_OPT_IN",
    "CONTAINMENT_UNENFORCEABLE",
    "UNRESOLVED_COST",
    "UNCAPPED_RUN_OPEN",
    "UNCAPPED_RUN_NEEDS_EXCLUSIVITY",
    "RUN_ID_USED",
    "UNKNOWN_AGENT",
    "AGENT_NOT_IN_OPT_IN",
    "CHAT_NOT_IN_OPT_IN",
    "CHAT_TEXT_TOO_LONG",
    "BASE_REVISION_CHANGED",
    "CONTEXT_UNAVAILABLE",
    "INPUT_UNAVAILABLE",
    "INPUT_DIFF_UNAVAILABLE_OR_CHANGED",
    "INPUT_NOT_ACCEPTED",
    "INPUT_BASE_CHANGED",
    "INPUT_IMPORTED",
    "INPUT_CONFLICT",
    "INPUT_PROTECTED_PATH",
    "OPERATOR_CONSENT_MISSING",
    "JOURNAL_HISTORY_CHANGED",
    "PROJECT_OPT_IN_MISSING",
    "PROJECT_OPT_IN_UNTRUSTED",
    "PROJECT_STATE_FROM_REPOSITORY",
    "PROJECT_OPT_IN_TRACKED_OR_NO_REPOSITORY",
    "PROJECT_OPT_IN_INVALID",
    "PROJECT_OPT_IN_DISABLED",
  ],
  ceiling: [
    "CALL_CEILING",
    "CALL_CEILING_UNENFORCEABLE",
    "TASK_CEILING",
    "MISSION_CEILING",
    "TOTAL_CEILING",
    "OPERATOR_CEILING",
  ],
  request: [
    "REQUEST_MISSING",
    "REQUEST_ALTERED",
    "UNRESOLVED_AMBIGUITY",
    "MISSION_REPLACED",
    "PLAN_NOT_BOUND",
    "NOT_APPROVED",
    "REQUEST_REJECTED",
    "CHANGE_UNDECIDED",
    "IMPORTED_DECISION",
  ],
} as const;

export const rejected = "REJECTED_BY_OPERATOR";
// Not recorded text. The attempt ended without a reason of its own.
export const interrupted = "ATTEMPT_INTERRUPTED";
// Sentences that the product writes in the same field.
export const sentences: Readonly<Record<string, string>> = {
  "Rejected by the operator": rejected,
  "Mission budget exhausted": "MISSION_BUDGET_EXHAUSTED",
  "Capability denied": "CAPABILITY_DENIED",
  "Matching version evidence required": "VERSION_EVIDENCE_REQUIRED",
  "Deadline reached before observation": "DEADLINE",
  deadline: "DEADLINE",
  "manual intervention required": "MANUAL_WORK",
  "unmet observation": "UNMET_OBSERVATION",
};
// Why a plan was refused. Some end in the name of a task.
export const blockers: Readonly<Record<string, string>> = {
  "Unresolved high-risk intent": "UNRESOLVED_INTENT",
  "Missing required task": "REQUIRED_TASK_MISSING",
  "Loop exceeds runtime limits": "LOOP_LIMITS",
  "No eligible inventory executor": "NO_INVENTORY_EXECUTOR",
  "Missing capability or denied task": "TASK_NOT_ALLOWED",
  "Minimum workload exceeds budget": "WORKLOAD_ABOVE_BUDGET",
  "Missing scoped version evidence": "VERSION_EVIDENCE_REQUIRED",
  "Unresolved skill or plugin lock": "LOCK_UNRESOLVED",
  INVALID_MISSION_BUDGET: "INVALID_MISSION_BUDGET",
  INVALID_QUESTION: "INVALID_QUESTION",
  INVALID_AGENT_TASK: "INVALID_AGENT_TASK",
  AGENT_TASKS_UNAVAILABLE: "AGENT_TASKS_UNAVAILABLE",
  CHAT_MUST_BE_ALONE: "CHAT_MUST_BE_ALONE",
  ONE_CHAT_TASK: "ONE_CHAT_TASK",
  CHAT_NEEDS_SELECTED_FILES: "CHAT_NEEDS_SELECTED_FILES",
  CHAT_HAS_NO_LIMITS: "CHAT_HAS_NO_LIMITS",
};
export const planned = [
  "mission.plan",
  "inventory",
  "mission.run",
  "docs.read",
];
const listed = new Set<string>(Object.values(reasons).flat());

// What a reason of this mission may name after its colon.
export type Named = (suffix: string) => boolean;
export type Reason = { reason: string | null; detail?: string };

export function reasonOf(value: unknown, named: Named): Reason {
  if (value === undefined || value === null) return { reason: null };
  const text = String(value);
  if (Object.hasOwn(sentences, text)) return { reason: sentences[text] };
  const at = text.indexOf(":");
  const code = at < 0 ? text : text.slice(0, at);
  if (!listed.has(code)) return { reason: "UNLISTED_REASON" };
  if (at < 0) return { reason: code };
  const suffix = text.slice(at + 1);
  const known =
    code === "CONTAINMENT_UNENFORCEABLE"
      ? boundaries.some((name) => name === suffix)
      : named(suffix);
  return { reason: code, detail: known ? suffix : "UNLISTED" };
}

export function planBlocker(
  value: unknown,
  known: Named,
): Reason & { task?: string; action?: string } {
  const text = String(value);
  const action = planned.find((name) => text === name + " denied by policy");
  if (action) return { reason: "PLAN_ACTION_DENIED", action };
  // The last one, because a listed text never contains it.
  const at = text.lastIndexOf(" for ");
  const cause = at < 0 ? text : text.slice(0, at);
  const task = at < 0 ? undefined : text.slice(at + " for ".length);
  const found = Object.hasOwn(blockers, cause)
    ? { reason: blockers[cause] }
    : reasonOf(cause, known);
  if (task === undefined || found.reason === "UNLISTED_REASON") return found;
  return known(task) ? { ...found, task } : { ...found, detail: "UNLISTED" };
}
