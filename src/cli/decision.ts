import { lstatSync } from "node:fs";
import { privateDirectory } from "../config/local.js";
import { check, safe } from "../policies/files.js";
import { parseDecision } from "../collaboration/decision.js";
import { Journal } from "../storage/journal.js";
import type { Invocation } from "./arguments.js";

// Local OS custody is a precondition for private consultation records.
// It cannot establish membership, identity or a distributed authority fence.
function checkPrivateJournal(root: string) {
  const uid = process.getuid?.();
  check(uid !== undefined, "Local ownership unavailable");
  const directory = privateDirectory(safe(root, ".squadron"));
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const file = safe(directory, "state.sqlite" + suffix);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat && suffix) continue;
    check(
      stat?.isFile() &&
        stat.nlink === 1 &&
        stat.uid === uid &&
        !(stat.mode & 0o077),
      "Private journal required",
    );
  }
}

export async function decisionCommand(root: string, invocation: Invocation) {
  try {
    const command = parseDecision(invocation.command, invocation.flags);
    checkPrivateJournal(root);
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
