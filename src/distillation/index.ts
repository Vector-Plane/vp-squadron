import { importBoundary } from "../assurance/history.js";
import { measured } from "../domain/distillation.js";
import type { Sensitive } from "../domain/excerpt.js";
import type { MissionJournal } from "../domain/journal.js";
import { decide, enforce } from "../governance/index.js";
import { check } from "../policies/files.js";
import { summarize } from "./summary.js";

const largest = 65_536;
const next = {
  RESTRICTED_CORE_RECORD:
    "The mission, its plan or a call is restricted. No summary is made.",
  IMPORT_CUSTODY_UNREADABLE:
    "Preserve this copy and import again into a new empty target.",
  MANDATORY_LINES_EXCEED_LIMIT:
    "The summary is larger than the limit. Read mission status.",
  UNKNOWN_RECORDS:
    "This version does not describe every kind of record yet. coverage.unknown says which ones to read in the journal.",
  RESTRICTED_RECORDS:
    "Restricted records exist and are not described here. Read them in the journal.",
};

// Read-only. It shows recorded facts and allows nothing.
export function missionSummary(
  db: MissionJournal,
  mission: string,
  sensitive: Sensitive,
) {
  const inspect = () =>
    enforce(db, "mission.inspect", mission, { mission }).policyHash;
  const policy = inspect();
  const blocked = (reason: keyof typeof next, details = {}) => ({
    ...{ version: 1, status: "BLOCKED", mission, reason, ...details },
    next: next[reason],
  });
  const boundary = importBoundary(db);
  if (!boundary.known) return blocked("IMPORT_CUSTODY_UNREADABLE");
  const { records, events } = db;
  const summary = summarize(
    { records, events, boundary },
    mission,
    largest,
    sensitive,
    (name) =>
      decide(db, "mission.inspect", name, { mission: name }).decision ===
      "ALLOW",
  );
  check(inspect() === policy, "Stale mission policy");
  db.current();
  if (!summary) return blocked("RESTRICTED_CORE_RECORD");
  const bytes = measured(summary);
  if (bytes > largest)
    return blocked("MANDATORY_LINES_EXCEED_LIMIT", { neededBytes: bytes });
  return {
    version: 1,
    status: summary.status === "COMPLETE" ? "OBSERVED" : "PARTIAL",
    ...{ mission, bytes, summary },
    next: summary.partial.map((gap) => next[gap]).join(" ") || null,
  };
}
