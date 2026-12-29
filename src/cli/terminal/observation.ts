import { lstatSync } from "node:fs";
import { settingsPath } from "../../config/local.js";
import { observeProgress } from "../../control-api/state.js";
import { check, safe } from "../../policies/files.js";
import { journalCustody } from "../../storage/custody.js";
import { Journal } from "../../storage/journal.js";

export const eventWindow = 500;
export type Observation = ReturnType<typeof observeProgress>;
export type Reading =
  { value: Observation } | { failure: string; withhold: boolean };

const isBusy = (error: unknown) =>
  error instanceof Error &&
  "errcode" in error &&
  // SQLITE_BUSY and SQLITE_LOCKED, including their extended codes.
  [5, 6].includes(Number(error.errcode) & 0xff);

function custody(root: string) {
  try {
    return journalCustody(root);
  } catch {
    return null;
  }
}

// Opens the journal for one read. The first call pins its local identity.
export function reader(root: string) {
  const owner = custody(root);
  return (after: number | null): Reading => {
    let db: Journal | undefined;
    try {
      check(custody(root) === owner, "Workspace changed");
      db = new Journal(root, false, true);
      return { value: observeProgress(db, after, eventWindow) };
    } catch (error) {
      if (isBusy(error)) return { failure: "JOURNAL_BUSY", withhold: false };
      const message = error instanceof Error ? error.message : "";
      // Anything unexplained may be a refusal. Earlier data must not stay.
      if (/^(DENY |Aggregate access restricted)/.test(message))
        return { failure: "PROJECT_POLICY_DENIED", withhold: true };
      if (/^(Workspace|Configuration) changed/.test(message))
        return { failure: "SCOPE_CHANGED", withhold: true };
      return { failure: "READ_SCOPE_UNAVAILABLE", withhold: true };
    } finally {
      db?.close();
    }
  };
}

function metadata(file: string, fields: ("size" | "mtimeNs")[]) {
  const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return "-";
  return [s.ino, s.uid, s.mode, ...fields.map((f) => s[f])].join(":");
}

// What decides whether earlier data may stay on display. A change hides it
// before the next read, which can wait for a lock or take seconds.
export function permission(root: string) {
  try {
    return [
      metadata(safe(root, ".squadron"), []),
      metadata(safe(root, ".squadron/state.sqlite"), []),
      metadata(safe(root, ".squadron/policies/governance.yaml"), [
        "size",
        "mtimeNs",
      ]),
      metadata(settingsPath(), ["size", "mtimeNs"]),
    ].join("|");
  } catch {
    return "UNAVAILABLE";
  }
}

// File metadata only. Writer heartbeats also change it, which is wanted:
// observed activity depends on the lease.
export function fingerprint(root: string) {
  try {
    return [
      safe(root, ".squadron/state.sqlite"),
      safe(root, ".squadron/state.sqlite-wal"),
    ]
      .map((file) => metadata(file, ["size", "mtimeNs"]))
      .join("|");
  } catch {
    return "UNAVAILABLE";
  }
}
