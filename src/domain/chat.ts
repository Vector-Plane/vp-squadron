import { isAgentTask, openRun } from "./execution.js";
import type { Data, Entry } from "./record.js";
import type { Task } from "../graph/index.js";

// A task that a person hands to the chat of an editor. Squadron starts no
// program for it, enforces nothing while the chat works and learns no cost.

export const chatProvider = "chat";
// Its agent section has no budget, total or time limit, because nobody could
// apply them. Read those only from another agent task.
export const isChatTask = (task: Task): boolean =>
  isAgentTask(task) &&
  Array.isArray(task.agent.providers) &&
  task.agent.providers.includes(chatProvider);

// The chats that can be chosen, and the company that each one belongs to.
export const chats = {
  "claude-code": { name: "Claude Code (VS Code or Cursor)", by: "Anthropic" },
  copilot: { name: "Copilot (VS Code)", by: "GitHub" },
  cursor: { name: "Cursor (Grok Build)", by: "SpaceXSI" },
} as const;
export type ChatClient = keyof typeof chats;
export const chatClients = Object.keys(chats) as ChatClient[];
export const described = (clients: readonly ChatClient[]) =>
  clients.map((client) => ({ client, ...chats[client] }));

// Where each chat reads the tools of one folder.
export const chatConfig: Record<ChatClient, string> = {
  "claude-code": ".mcp.json",
  copilot: ".mcp.json",
  cursor: ".cursor/mcp.json",
};

export const chatMinutes = { default: 60, max: 240 };
// Below the only output limit that the documentation of a client states.
export const maxChatText = 40_000;

// Why the task waits. It never changes, so an answer to it stays valid.
export const chatWork = "CHAT_WORK";
export const chatRisk =
  "editor chat in a separate copy, not isolated; its diff is never applied";
export const guidedNotice =
  "Worked in an editor chat. Squadron guided it and checked the returned files. It enforced nothing while the agent worked.";
export const notCounted = "Chat work is not counted.";

// What the plan says about such a task before the operator hands it over.
export const guided = {
  execution: "GUIDED",
  enforcement: "NOT_ENFORCED",
  allowedPaths: "CHECKED_ON_RETURN",
  costBasis: "NOT_METERED",
  notice: guidedNotice,
} as const;
export type ChatOffer = typeof guided & {
  clients: ReturnType<typeof described>;
  maxMinutes: number;
  // Of the whole text that the chat reads. Null when it was not measured.
  textCharacters: number | null;
  maxTextCharacters: number;
};

export const isGuided = ({ execution }: Data) => execution === "GUIDED";
// Whether an open run stops other agent work. The cost of a guided one is never
// known, so waiting for it would stop the work for good. The journal compares
// openRun() with its checkpoints, so that rule stays as it is.
export const blocksWork = (run: Data) => openRun(run) && !isGuided(run);
// Whether files may still reach a provider under this run.
export const mayStillSend = (run: Data) =>
  isGuided(run) ? run.status === "RESERVED" : openRun(run);

// The tools of one chat in a copy: which file names them, and its exact bytes.
export interface ChatTools {
  client: ChatClient;
  path: string;
  digest: string;
}
// A change of the tools that is recorded before the files are touched. While it
// is there, no key is valid.
export interface ChatChange {
  from: ChatTools | null;
  to: ChatTools;
}

// The chat gave the copy back as it was.
export const unchanged = "NO_CHANGES";
const workedElsewhere =
  "The copy did not change and the project did. The work may have been done in the project.";

// Every hand-over of one attempt, the latest last.
export const handovers = (
  records: ReadonlyMap<string, Entry>,
  attemptId: string,
): Data[] =>
  [...records]
    .filter(([path]) => path.startsWith("operations/agent-runs/"))
    .map(([, { spec }]) => spec)
    .filter((run) => isGuided(run) && run.attemptId === attemptId)
    .sort((a, b) => a.handover - b.handover);
// The task and its answer do not depend on this. Only the clock ends the time.
export const outOfTime = ({ expiresAt }: Data, now = Date.now()) =>
  !(now < Date.parse(expiresAt));
export function chatStanding(run: Data | undefined) {
  if (!run) return { state: "OFFERED" };
  const { run: name, status, reason, expiresAt } = run;
  const client = (run.change?.to ?? run.tools)?.client ?? null;
  if (status === "REVIEW_REQUIRED") return { state: "RETURNED", run: name };
  if (status !== "RESERVED")
    return {
      state: "OFFERED",
      last: { run: name, status, reason },
      ...(reason === unchanged && run.projectChanged
        ? { warning: workedElsewhere }
        : {}),
    };
  const state = outOfTime(run)
    ? "EXPIRED"
    : run.change
      ? "INCOMPLETE"
      : "HANDED_OVER";
  // Without earlier tools no key was ever given, so no chat can have the work.
  const never = run.change && !run.change.from;
  return {
    state: never ? "INCOMPLETE" : state,
    ...{ run: name, client, expiresAt },
  };
}
