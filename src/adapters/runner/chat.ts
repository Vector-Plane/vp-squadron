import {
  chatProvider,
  described,
  guided,
  maxChatText,
  type ChatOffer,
} from "../../domain/chat.js";
import type { AgentTask } from "../../domain/execution.js";
import { decide } from "../../governance/index.js";
import type { Journal } from "../../storage/journal.js";
import { permission, promptText, scopeOf } from "./authorization.js";
import type { Consent } from "./consent.js";
import type { OptIn } from "./opt-in.js";

// Whether one task may go to an editor chat, by the rules of the agents. What a
// sandbox or a program would provide is missing here, so a project that requires
// any boundary refuses the chat.
export function chatRequest(
  db: Journal,
  limits: OptIn,
  consent: Consent,
  { agent }: AgentTask,
) {
  if (!limits.chat) return "CHAT_NOT_IN_OPT_IN";
  const text = promptText(db.root, agent.prompt);
  // The chat reads the task through a tool.
  const tools = decide(db, "mcp.read", "agent-run/" + chatProvider);
  const refusals: [unknown, string][] = [
    [tools.decision !== "ALLOW", "POLICY_DENY"],
    ...permission(db, limits, consent, chatProvider),
    [text === null, "PROMPT_UNSUPPORTED_OR_SENSITIVE"],
    ...scopeOf(agent.paths, limits),
    ...limits.require.map((name): [boolean, string] => [
      true,
      "CONTAINMENT_UNENFORCEABLE:" + name,
    ]),
  ];
  const blockers = refusals.filter(([bad]) => bad).map(([, why]) => why);
  return {
    text,
    blockers: [...new Set(blockers)],
    plan: { ceilingMicroUsd: 0 },
    // A lesson can only be suggested by an agent that Squadron runs, and only
    // such an agent is told about its mission.
    limits: {
      ...limits,
      context: { ...limits.context, proposals: false, decisions: false },
    },
    chat: limits.chat,
  };
}

// `input` is everything that the chat would read. Absent: it was not measured.
export const chatOffer = (
  { clients, maxMinutes }: NonNullable<OptIn["chat"]>,
  input?: string | null,
): ChatOffer => ({
  ...guided,
  clients: described(clients),
  maxMinutes,
  textCharacters: input?.length ?? null,
  maxTextCharacters: maxChatText,
});
