import { importBoundary } from "../assurance/history.js";
import {
  InconsistentSummary,
  measured,
  type MissionSummary,
  type NoSummary,
} from "../domain/distillation.js";
import type { Sensitive } from "../domain/excerpt.js";
import type { MissionJournal, ProjectView } from "../domain/journal.js";
import { decide, enforce, readsGit, sharePolicy } from "../governance/index.js";
import { previewPermitted, resumePermitted } from "../maestro/decision.js";
import { check } from "../policies/files.js";
import { candidates } from "./candidates.js";
import { pastOf, validity, type Validity } from "./check.js";
import { withoutCommits } from "./commits.js";
import type { Guidance, History } from "./family.js";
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

const stale = "This copy is out of date. Make a new one with mission summary.";
const foreign =
  "This copy does not come from this history as it is. Do not use it.";
const advice: Record<Validity, string | null> = {
  CURRENT: null,
  CHANGED: stale,
  RULES_CHANGED: stale,
  ALTERED: foreign,
  OTHER_PROJECT: foreign,
  AHEAD: foreign,
  DIVERGED: foreign,
};

const blocked = (mission: string, reason: keyof typeof next, details = {}) => ({
  ...{ version: 1, status: "BLOCKED", mission, reason, ...details },
  next: next[reason],
});

// Reads under one policy and one state of the journal, or refuses. The state is
// the one that `db` holds in memory, and the summary names its sequence. Another
// process may record events meanwhile, as a running mission does.
function reading<T>(
  db: MissionJournal,
  mission: string,
  read: (history: History, view: ProjectView, guidance: Guidance) => T,
) {
  const { root, records, events, seq } = db;
  const view = { root, records };
  const inspect = () =>
    enforce(view, "mission.inspect", mission, { mission }).policyHash;
  // Share one fresh policy across the tasks, even inside a larger read.
  const [policy, result] = sharePolicy(view, () => {
    const policy = inspect();
    const boundary = importBoundary(db);
    const answer = boundary.known
      ? read({ records, events, boundary }, view, {
          resumeAllowed: resumePermitted(view, mission),
          previewAllowed: (task) => previewPermitted(view, mission, task),
        })
      : blocked(mission, "IMPORT_CUSTODY_UNREADABLE");
    return [policy, answer] as const;
  });
  check(inspect() === policy, "Stale mission policy");
  check(
    db.seq === seq && db.records === records,
    "The journal in memory moved during the read",
  );
  return result;
}

export interface SummaryOptions {
  limit?: number;
  // An earlier point of this journal.
  at?: number;
}

const visibleFrom = (view: ProjectView) => (mission: string) =>
  decide(view, "mission.inspect", mission, { mission }).decision === "ALLOW";

// Read-only. It shows recorded facts and allows nothing.
export const missionSummary = (
  db: MissionJournal,
  mission: string,
  sensitive: Sensitive,
  { limit = limits.usual, at }: SummaryOptions = {},
) =>
  reading(db, mission, (now, view, guidance) => {
    check(
      at === undefined || at <= now.events.length,
      "This journal has no such sequence yet",
    );
    const history = at === undefined ? now : pastOf(now, at);
    const summary = summarize(
      history,
      mission,
      limit,
      sensitive,
      visibleFrom(view),
      guidance,
    );
    if ("refused" in summary) {
      const { refused, ...details } = summary;
      check(refused !== "UNKNOWN_MISSION", "Unknown mission " + mission);
      const answer = blocked(mission, refused, details);
      if (!("neededBytes" in details)) return answer;
      // The limit is inside the summary, and a longer number takes one byte more.
      const enough = details.neededBytes + 1;
      return enough > limits.most
        ? answer
        : { ...answer, next: `Repeat with --max-bytes ${enough}.` };
    }
    const shown = readsGit(view, mission) ? summary : withoutCommits(summary);
    const complete = summary.status === "COMPLETE" ? "OBSERVED" : "PARTIAL";
    return {
      version: 1,
      status: at === undefined ? complete : "HISTORICAL",
      ...{ mission, bytes: measured(shown), summary: shown },
      next:
        [
          ...summary.partial.map((gap) => next[gap]),
          ...(summary.form === "COMPACT" ? [shortened] : []),
          ...(summary.omitted.open ? [openLeftOut] : []),
        ].join(" ") || null,
    };
  });

// The summary, or the reason why there is none.
export function summaryOrReason(
  db: MissionJournal,
  mission: string,
  sensitive: Sensitive,
  limit: number,
) {
  try {
    const found = missionSummary(db, mission, sensitive, { limit });
    return "summary" in found ? found.summary : found;
  } catch (error) {
    if (error instanceof InconsistentSummary)
      return { reason: "SUMMARY_INCONSISTENT" as const };
    throw error;
  }
}

// For another file, which can go without a summary. What refuses a reading of
// the mission still refuses the whole file.
export function summaryFor(
  ...asked: Parameters<typeof summaryOrReason>
): MissionSummary | NoSummary {
  const found = summaryOrReason(...asked);
  if ("reason" in found && found.reason === "IMPORT_CUSTODY_UNREADABLE")
    throw Error(found.next);
  return found;
}

// Whether a saved copy still says what this journal says.
export const checkSummary = (
  db: MissionJournal,
  mission: string,
  copy: unknown,
  sensitive: Sensitive,
) =>
  reading(db, mission, (now, _view, guidance) => {
    const { status, ...details } = validity(
      copy,
      now,
      mission,
      sensitive,
      guidance,
    );
    return { version: 1, status, mission, ...details, next: advice[status] };
  });

// The failures of a mission that may deserve a lesson. No limit applies to the
// lines behind them, so none is missing because of its size.
export function lessonCandidates(
  db: MissionJournal,
  mission: string,
  sensitive: Sensitive,
) {
  const summary = summaryOrReason(db, mission, sensitive, Infinity);
  if ("reason" in summary)
    return { candidates: null, unavailable: summary.reason };
  return {
    candidates: candidates(summary, db),
    // Records that no candidate can come from.
    ...(summary.partial.length ? { incomplete: summary.partial } : {}),
  };
}
