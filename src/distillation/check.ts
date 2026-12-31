import { importedThrough } from "../domain/continuity.js";
import { seal, type MissionSummary } from "../domain/distillation.js";
import type { Sensitive } from "../domain/excerpt.js";
import type { Data, Entry } from "../domain/record.js";
import { check, id } from "../policies/files.js";
import { lacksCommits, withoutCommits } from "./commits.js";
import type { History } from "./family.js";
import { eventsOf } from "./sources.js";
import { restrictedAsIn, rules, summarize } from "./summary.js";

const release = (events: readonly Entry[]) =>
  events.findLast((e) => e.spec.action === "CUSTODY_RELEASED");
const quarantined = ({ boundary }: History) => boundary.through === Infinity;
// In quarantine nothing is local yet.
const quarantine = { through: Infinity, importId: undefined, known: true };

// The journal as it was at one sequence. A release counts only from its own
// event on, or it would change what an earlier summary said.
function historyAt(now: History, sequence: number): History {
  const events = now.events.slice(0, sequence);
  return {
    events,
    records: new Map(events.map(({ spec }) => [spec.path, spec.record])),
    boundary: {
      through: importedThrough(events),
      importId: release(events)?.spec.record.spec.import.id,
      known: true,
    },
  };
}

// A copy still in quarantine is read as such at every point, and a record that
// is restricted now is restricted there too.
export const pastOf = (now: History, sequence: number): History =>
  restrictedAsIn(now.records, {
    ...historyAt(now, sequence),
    ...(quarantined(now) ? { boundary: now.boundary } : {}),
  });

// Custody is not an event, but its release is. Null when nothing in this
// project explains a copy that says it was made in quarantine.
function historyOf({ custody, at }: MissionSummary, now: History) {
  const then = historyAt(now, at.sequence);
  if (custody !== "QUARANTINED") return then;
  return quarantined(now) || release(now.events.slice(at.sequence))
    ? { ...then, boundary: quarantine }
    : null;
}

// Only the fields that the tests below read. The two digests cover the rest.
function parsed(value: unknown, mission: string): MissionSummary {
  const saved = value as Data | null;
  // The whole answer of the command, or the summary alone.
  const copy = saved?.summary ?? saved;
  const { mission: header, at, limit, rules: made } = copy ?? {};
  check(
    copy?.kind === "MissionSummary" &&
      copy.version === 1 &&
      Number.isSafeInteger(at?.sequence) &&
      at.sequence > 0 &&
      typeof at.head === "string" &&
      Number.isSafeInteger(limit) &&
      typeof made?.version === "string" &&
      typeof header?.id === "string" &&
      Array.isArray(header.replacedBy),
    "This file is not a saved mission summary",
  );
  check(header.id === id(mission), "This summary is of another mission");
  return copy;
}

function intact(copy: MissionSummary) {
  const { contentDigest, at, digest, ...content } = copy;
  const again = seal(content, { sequence: at.sequence, digest: at.head });
  return again.contentDigest === contentDigest && again.digest === digest;
}

export type Validity =
  | "CURRENT"
  | "CHANGED"
  | "RULES_CHANGED"
  | "ALTERED"
  | "OTHER_PROJECT"
  | "AHEAD"
  | "DIVERGED";

// Compares a saved copy with this journal. The content is always computed
// again, so a copy never vouches for itself.
export function validity(
  value: unknown,
  now: History,
  mission: string,
  sensitive: Sensitive,
): { status: Validity; sequence: number; changedAt?: number | null } {
  const copy = parsed(value, mission);
  const { sequence, head } = copy.at;
  const answer = (status: Validity) => ({ status, sequence });
  // The digests of a copy without its commits cover more than it shows, so it is
  // compared below, field by field, with what this journal gives.
  const partly = lacksCommits(copy);
  if (!partly && !intact(copy)) return answer("ALTERED");
  if (copy.project !== now.events[0].spec.digest)
    return answer("OTHER_PROJECT");
  if (sequence > now.events.length) return answer("AHEAD");
  if (head !== now.events[sequence - 1].spec.digest) return answer("DIVERGED");
  if (
    copy.rules.version !== rules.version ||
    copy.rules.digest !== rules.digest
  )
    return answer("RULES_CHANGED");

  // The policy may hide other names since. The copy keeps the ones it shows.
  const { replacedBy, previous } = copy.mission;
  const shown = new Set([...replacedBy, previous]);
  const made = (history: History) => {
    const again = summarize(history, mission, copy.limit, sensitive, (name) =>
      shown.has(name),
    );
    return "refused" in again ? null : again;
  };
  const same = (history: History) =>
    made(history)?.contentDigest === copy.contentDigest;
  const whole = (history: History) => {
    const again = made(history);
    return (
      again !== null &&
      JSON.stringify(withoutCommits(again)) === JSON.stringify(copy)
    );
  };
  const kept = partly ? whole : same;
  const then = historyOf(copy, now);
  // A copy made with --at already follows the present classification.
  if (!then || !(kept(then) || kept(restrictedAsIn(now.records, then))))
    return answer("ALTERED");
  if (same(now)) return answer("CURRENT");
  const changed = eventsOf(now, mission).find(
    (e) => e.spec.sequence > sequence,
  );
  return {
    ...answer("CHANGED"),
    // Null when the cause is no longer among the sources of the mission.
    changedAt: changed?.spec.sequence ?? null,
  };
}
