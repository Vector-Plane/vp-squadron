import { importBoundary } from "../assurance/history.js";
import { measured } from "../domain/distillation.js";
import type { Sensitive } from "../domain/excerpt.js";
import type { MissionJournal } from "../domain/journal.js";
import { decide, enforce } from "../governance/index.js";
import { check } from "../policies/files.js";
import { summarize } from "./summary.js";

export const limits = { least: 4_096, usual: 16_384, most: 65_536 };
const shortened =
  "Required lines are in short form: code, task and event. Read those events, or use a larger --max-bytes, up to 65536.";
const openLeftOut =
  "The limit leaves open items out. omitted.open counts them. Use a larger --max-bytes, up to 65536, or read mission status.";
const next = {
  RESTRICTED_CORE_RECORD:
    "The mission, its plan or a call is restricted. No summary is made.",
  IMPORT_CUSTODY_UNREADABLE:
    "Preserve this copy and import again into a new empty target.",
  MANDATORY_LINES_EXCEED_LIMIT:
    "The open items do not fit, even in short form. Read mission status.",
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
  limit = limits.usual,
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
    limit,
    sensitive,
    (name) =>
      decide(db, "mission.inspect", name, { mission: name }).decision ===
      "ALLOW",
  );
  check(inspect() === policy, "Stale mission policy");
  db.current();
  if ("refused" in summary) {
    const { refused, ...details } = summary;
    const answer = blocked(refused, details);
    if (!("neededBytes" in details)) return answer;
    // The limit is inside the summary, and a longer number takes one byte more.
    const enough = details.neededBytes + 1;
    return enough > limits.most
      ? answer
      : { ...answer, next: `Repeat with --max-bytes ${enough}.` };
  }
  return {
    version: 1,
    status: summary.status === "COMPLETE" ? "OBSERVED" : "PARTIAL",
    ...{ mission, bytes: measured(summary), summary },
    next:
      [
        ...summary.partial.map((gap) => next[gap]),
        ...(summary.form === "COMPACT" ? [shortened] : []),
        ...(summary.omitted.open ? [openLeftOut] : []),
      ].join(" ") || null,
  };
}
