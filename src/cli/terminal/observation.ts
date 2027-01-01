import { lstatSync } from "node:fs";
import { settingsPath } from "../../config/local.js";
import { observeProgress } from "../../control-api/state.js";
import { policyFile } from "../../governance/index.js";
import { safe } from "../../policies/files.js";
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

export function custody(root: string) {
  try {
    return journalCustody(root);
  } catch {
    return null;
  }
}

// A lost identity requires reopening, even if the original files return.
export function reader(root: string, owner: string | null = custody(root)) {
  let lost = owner === null;
  const sameOwner = () => {
    if (!lost && custody(root) !== owner) lost = true;
    return !lost;
  };
  return (after: number | null): Reading => {
    const scope = permission(root);
    const changed = () => ({
      failure: lost ? "CUSTODY_LOST" : "SCOPE_CHANGED",
      withhold: true,
    });
    if (!sameOwner() || scope === "UNAVAILABLE") return changed();
    const unchanged = () => sameOwner() && permission(root) === scope;
    let db: Journal | undefined;
    try {
      const journal = new Journal(root, false, true);
      db = journal;
      const writer = journal.snapshot(() => journal.writerStatus());
      const value = observeProgress(journal, after, eventWindow, { writer });
      return unchanged() ? { value } : changed();
    } catch (error) {
      if (!unchanged()) return changed();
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

function metadata(file: string, fields: ("size" | "mtimeNs" | "ctimeNs")[]) {
  const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return "-";
  return [s.dev, s.ino, s.uid, s.mode, ...fields.map((f) => s[f])].join(":");
}

// What decides whether earlier data may stay on display. A change hides it
// before the next read, which can wait for a lock or take seconds.
export function permission(root: string) {
  try {
    const policy = policyFile(root);
    const rules = metadata(policy, ["size", "mtimeNs", "ctimeNs"]);
    if (rules === "-") return "UNAVAILABLE";
    return [
      metadata(safe(root, ".squadron"), []),
      metadata(safe(root, ".squadron/state.sqlite"), []),
      policy,
      rules,
      metadata(settingsPath(), ["size", "mtimeNs", "ctimeNs"]),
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
