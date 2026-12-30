import type { Task } from "../graph/index.js";

// Runs one task from its recorded state. The task record is the only result, so
// a crash and a normal return are read in the same way.
export interface TaskExecutor {
  execute(task: Task): Promise<void>;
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
