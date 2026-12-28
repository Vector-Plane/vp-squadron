import { parseDecision } from "../collaboration/decision.js";
import { Journal } from "../storage/journal.js";
import type { Invocation } from "./arguments.js";

export async function decisionCommand(root: string, invocation: Invocation) {
  try {
    const command = parseDecision(invocation.command, invocation.flags);
    const db = new Journal(root, false, !command.execute);
    try {
      db.project();
      return await db.decision(command);
    } finally {
      db.close();
    }
  } catch {
    return {
      status: "BLOCKED",
      reason: "LOCAL_AUTHORITY_UNAVAILABLE_OR_DENIED",
    };
  }
}
