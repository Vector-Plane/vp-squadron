import {
  isAgentTask,
  type AgentLimits,
  type SlotReason,
} from "../domain/execution.js";
import type { Task } from "../graph/index.js";

// Why an agent task cannot use a free slot now. Built-in observers use no
// provider and are never refused here.
export function agentRefusal(
  task: Task,
  active: readonly Task[],
  limits?: AgentLimits,
): SlotReason | null {
  if (!isAgentTask(task)) return null;
  const calls = active.filter(isAgentTask);
  if (!limits) return calls.length ? "PROVIDER_LIMIT" : null;
  const refusal = limits.refusal?.(task);
  if (refusal) return refusal;
  const { providers } = task.agent;
  const alone = (names: string[]) => names.some((p) => limits.exclusive?.(p));
  if (
    calls.length &&
    (alone(providers) || calls.some(({ agent }) => alone(agent.providers)))
  )
    return "PROVIDER_LIMIT";
  // A run can switch to any provider of its task, so it holds a place in each.
  const full = providers.some(
    (provider) =>
      calls.filter(({ agent }) => agent.providers.includes(provider)).length >=
      (limits.concurrent?.(provider) ?? 1),
  );
  return full ? "PROVIDER_LIMIT" : null;
}
