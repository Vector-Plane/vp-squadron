import {
  isAgentTask,
  type AgentLimits,
  type AgentTask,
} from "../domain/execution.js";
import type { Task } from "../graph/index.js";
import type { Obstacle } from "./refill.js";

// Why an agent task cannot use a free slot now. Built-in observers use no
// provider and are never refused here. Older tasks that a provider limit bars
// keep their place, so newer ones cannot take one provider after the other.
export function agentRefusal(
  task: Task,
  active: readonly Task[],
  barred: readonly Task[],
  limits?: AgentLimits,
): Obstacle | null {
  const needsCall = (t: AgentTask) => limits?.needsCall?.(t) !== false;
  if (!isAgentTask(task) || !needsCall(task)) return null;
  const calls = [...active, ...barred].filter(isAgentTask).filter(needsCall);
  const provider = (by: readonly Task[]): Obstacle | null =>
    by.length ? { reason: "PROVIDER_LIMIT", by: by.map((t) => t.id) } : null;
  if (!limits) return provider(calls);
  const refusal = limits.refusal?.(task);
  // Any running task can change these when it ends.
  if (refusal) return { reason: refusal, by: active.map((t) => t.id) };
  const { providers } = task.agent;
  const alone = (names: string[]) => names.some((p) => limits.exclusive?.(p));
  if (alone(providers) || calls.some(({ agent }) => alone(agent.providers)))
    return provider(calls);
  // A run can switch to any provider of its task, so it holds a place in each.
  for (const name of providers) {
    const same = calls.filter(({ agent }) => agent.providers.includes(name));
    if (same.length >= (limits.concurrent?.(name) ?? 1)) return provider(same);
  }
  return null;
}
