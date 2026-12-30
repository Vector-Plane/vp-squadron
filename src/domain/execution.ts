import type { Task } from "../graph/index.js";
import type { Data } from "./record.js";

// Runs one task from its recorded state. The task record is the only result, so
// a crash and a normal return are read in the same way.
export interface TaskExecutor {
  execute(task: Task): Promise<void>;
}

// Why a task waits for the operator while independent work continues.
export type Hold = "REVIEW" | "SETTLE_COST" | "DECIDE";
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
  budgetUsd: number;
  wallMs: number;
}
export type AgentTask = Task & { action: "handoff"; agent: AgentSpec };
// A handoff without an agent stays manual.
export const isAgentTask = (task: Task): task is AgentTask =>
  task.action === "handoff" && !!(task as Partial<AgentTask>).agent;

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
