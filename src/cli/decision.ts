import { journalCustody } from "../storage/custody.js";
import { parseDecision } from "../collaboration/decision.js";
import { InterruptedWrite } from "../storage/interrupted.js";
import { caughtUp } from "../storage/caught-up.js";
import { Journal } from "../storage/journal.js";
import type { Invocation } from "./arguments.js";

export async function decisionCommand(root: string, invocation: Invocation) {
  try {
    const command = parseDecision(invocation.command, invocation.flags);
    const custody = journalCustody(root);
    const db = new Journal(root, false, !command.execute);
    try {
      await caughtUp(db);
      return await db.decision(command, custody);
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof InterruptedWrite) return error.answer;
    return {
      status: "BLOCKED",
      reason: "LOCAL_AUTHORITY_UNAVAILABLE_OR_DENIED",
    };
  }
}
