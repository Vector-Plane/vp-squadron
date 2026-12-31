import { sensitive } from "../adapters/ask.js";
import {
  isAgentTask,
  tasksBefore,
  type AgentSupport,
} from "../domain/execution.js";
import { excerpt } from "../domain/excerpt.js";
import type { Graph } from "../graph/index.js";

// Why the operator sends a diff back, in one short line.
export interface AnswerReason {
  text: string;
  // Whether the agents of the next attempt and of later ones are told, as the
  // project is set now.
  nextAttempt: boolean;
  // They would be, but the constraints and the earlier reasons leave no room.
  noRoom?: true;
}
const longest = 200;

// The rules of the summary, so what is recorded can also be shown and sent.
// Nothing is cut.
function accepted(value: string) {
  const found = excerpt(value, (text) => sensitive.test(text), longest);
  return found && ["EXACT", "CLEANED"].includes(found.state)
    ? found.value
    : null;
}

// Whether it has its room in what the next attempts are told. Undefined when
// they are told nothing for another reason.
function fits(
  value: string,
  { mission, task: name, attempt }: Asked,
  graph: Graph,
  { tasks }: AgentSupport,
) {
  const task = graph.tasks.find(({ id }) => id === name);
  if (!task || !isAgentTask(task)) return undefined;
  const follows = tasksBefore(graph, task).map(({ id }) => id);
  const { summary } = tasks.plan(task, task.agent.providers[0], {
    ...{ mission, follows, reason: { attempt, value } },
  });
  return summary?.reasonFits;
}

interface Asked {
  kind: string;
  answer?: string;
  mission: string;
  task: string;
  attempt: number;
}

export function answerReason(
  value: string,
  asked: Asked,
  graph: Graph,
  agents: AgentSupport,
): AnswerReason | { refused: string; next: string } {
  const { kind, answer } = asked;
  if (kind !== "DIFF" || !["reject", "retry"].includes(answer ?? ""))
    return {
      refused: "REASON_NOT_OFFERED",
      next: "Use a reason only with reject or retry of a diff, and name the answer.",
    };
  const text = accepted(value);
  if (!text)
    return {
      refused: "REASON_NOT_ACCEPTED",
      next: "Use one line of up to 200 visible characters, without anything that looks like a credential or a personal folder.",
    };
  const told = answer === "retry" ? fits(text, asked, graph, agents) : false;
  return {
    ...{ text, nextAttempt: told === true },
    ...(answer === "retry" && told === false ? { noRoom: true } : {}),
  };
}
