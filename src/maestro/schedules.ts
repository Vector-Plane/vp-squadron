import { simulate } from "../assurance/planning.js";
import {
  typedInTerminal,
  unconfirmed,
  type Screen,
} from "../domain/confirmation.js";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import { queueState } from "../recovery/watch.js";
import { journalCustody } from "../storage/custody.js";
import type { Journal } from "../storage/journal.js";
import { limits, type Loop } from "./index.js";
import { pendingReceipts, previousMission, schedules } from "./occurrences.js";
import { requireSource } from "./source.js";
import {
  activated,
  defineSchedule,
  intact,
  iso,
  latestStart,
  occurrenceMission,
  schedulePath,
  skip,
  stopped,
  upcoming,
  type Schedule,
} from "./recurrence.js";

// Operator commands. They only record consent. The supervisor starts work.

const describe = (s: Schedule, now: number) => ({
  name: s.name,
  state: s.state,
  reason: s.reason,
  everyMinutes: s.everyMinutes,
  windowMinutes: s.windowMinutes,
  until: s.until,
  runs: s.runs,
  maxRuns: s.maxRuns,
  last: s.last,
  skipped: s.skipped,
  lastSkip: s.lastSkip,
  next:
    s.state === "ENDED"
      ? []
      : upcoming(s, now, Math.min(3, s.maxRuns - s.runs)).map((due) => ({
          mission: occurrenceMission(s.name, due),
          dueAt: iso(due),
          latestStart: iso(latestStart(s, due)),
        })),
});

// Everything that one activation covers. Instants that move with the clock are
// left out, so the screen stays the same while the operator reads it.
function activationScreen(
  s: Schedule,
  subject: string,
  last: string | null,
): Screen {
  return {
    command: "schedule activate",
    subject,
    answer: "activate",
    facts: {
      schedule: s.name,
      "state now": s.state + (s.reason ? ", " + s.reason : ""),
      "starts a mission": `Every ${s.everyMinutes} minutes, counted from ${s.anchor}, until ${s.until}`,
      "start window": s.windowMinutes + " minutes",
      "missions left": `${s.maxRuns - s.runs} of ${s.maxRuns}`,
      ...(last ? { "last mission": last } : {}),
      effect:
        "While maestro serve runs, each mission starts without asking you again",
    },
    texts: [
      {
        title: "What each mission does",
        text: JSON.stringify(s.graph, null, 2),
      },
      {
        title: "Limits of each mission",
        text: JSON.stringify(s.loop, null, 2),
      },
    ],
  };
}

// Another writer can commit between the read and the write of this command.
export function overtaken(error: unknown) {
  return error instanceof Error &&
    /^(?:Stale sequence|Maestro lease busy)/.test(error.message)
    ? Error(
        "A mission started at this moment, or another command wrote first, so nothing was recorded. Repeat this command. If a mission is running, use maestro stop first and wait for it to end. It pauses the current mission and cancels queued work",
      )
    : error;
}

export function scheduleCommand(
  db: Journal,
  verb: string,
  o: Data,
  input: () => Data,
) {
  const now = Date.now();
  if (verb === "list") {
    enforce(db, "mission.inspect", "journal");
    const queue = queueState(db.root, {
      custody: journalCustody(db.root),
      genesis: db.events[0].spec.digest,
    });
    return {
      queue,
      nextAction:
        queue === "HELD"
          ? "The supervisor holds its queue, so no schedule runs. Check maestro doctor and mission status. Then use maestro stop and start maestro serve again"
          : null,
      schedules: schedules(db).map((s) => describe(s, now)),
    };
  }
  const name = String(o.id);
  const execute = !!o.execute;
  const path = schedulePath(name);
  const stops = verb === "hold" || verb === "end";
  const decision = enforce(db, stops ? "mission.pause" : "mission.plan", name);
  const before = db.records.get(path);
  const record = (next: Schedule) => {
    if (execute) {
      const change = db.change(
        path,
        "Operation",
        "schedule-" + name,
        next,
        "SCHEDULE_" + next.state,
      );
      try {
        if (!stops) requireSource(db, { mission: name }, decision);
        db.commit([audit(db, decision), change]);
      } catch (error) {
        // The same error after the commit is about the YAML view only.
        throw db.records.get(path) === before ? overtaken(error) : error;
      }
    }
    return {
      status: execute ? "RECORDED" : "DRY_RUN",
      ...describe(execute ? next : (current ?? next), now),
    };
  };
  if (stops && execute)
    check(
      (db.writerStatus()?.expires ?? 0) <= now,
      "A mission or another writer is active, so nothing was recorded. To stop now, use maestro stop, wait for it to end and repeat this command. It pauses the current mission and cancels queued work",
    );
  const current = before?.spec as Schedule | undefined;
  if (verb === "plan") {
    check(!current, "Schedule names are not reused. Choose another name");
    requireSource(db, { mission: name }, decision);
    const { loop = limits, ...graph } = input();
    const next = defineSchedule(
      { ...o, name },
      graph as Graph,
      loop as Loop,
      now,
    );
    const { blockers } = simulate(db, next.graph, next.loop, name);
    requireSource(db, { mission: name }, decision);
    if (blockers.length) return { status: "BLOCKED", blockers };
    return record(next);
  }
  check(current, "Unknown schedule");
  check(current.state !== "ENDED", "This schedule ended. Plan a new one");
  if (verb === "hold") {
    check(current.state === "ACTIVE", "Only an active schedule can be held");
    return record(stopped(current, "HELD", "OPERATOR"));
  }
  if (verb === "end") return record(stopped(current, "ENDED", "OPERATOR"));
  check(verb === "activate", "Unknown command. See --help");
  check(current.state !== "ACTIVE", "This schedule is already active");
  check(intact(current), "The recorded schedule changed. Plan a new one");
  enforce(db, "mission.run", name);
  requireSource(db, { mission: name }, decision);
  const { last } = current;
  const previous = previousMission(db, current);
  const state = previous?.spec.state;
  check(
    last ? state : current.runs === 0,
    "Cannot verify the previous occurrence. Review the schedule before activating",
  );
  const pending = last ? pendingReceipts(db, last.mission) : [];
  const failed =
    state === "BLOCKED" ||
    ((state === "PLANNING" || state === "FINISHED") && pending.length > 0);
  // Consent covers later instants only. One that was still waiting is over.
  const waiting =
    state === "PLANNING" && !failed && !last!.reviewed && !last!.notStarted;
  const next = activated(
    waiting
      ? {
          ...skip(current, Date.parse(last!.due), { NOT_STARTED: 1 }),
          last: { ...last!, notStarted: true },
        }
      : current,
    now,
    decision.policyHash,
    journalCustody(db.root),
  );
  check(
    upcoming(next, now, 1).length && next.runs < next.maxRuns,
    "No occurrence is left. Plan a new schedule",
  );
  // Consent covers the work and limits, the policy, this journal and the
  // situation under review.
  const confirm = digest(
    JSON.stringify([
      current.definition,
      current.state,
      current.reason,
      current.runs,
      before?.metadata.version,
      current.cursor,
      last,
      previous?.metadata.version,
      state,
      previous?.spec.revision,
      previous?.spec.fingerprint,
      pending.map(([path, receipt]) => [
        path,
        receipt.metadata.version,
        receipt.spec.status,
        receipt.spec.outcome,
      ]),
      next.policyHash,
      next.custody,
    ]),
  );
  if (!execute) return { ...record(next), tasks: current.graph.tasks, confirm };
  check(
    o.confirm === undefined || o.confirm === confirm,
    "Review the preview and repeat its digest",
  );
  const outcome = failed
    ? ", failed or uncertain. This marks it as reviewed"
    : waiting
      ? ", not started yet. This cancels it"
      : "";
  const screen = activationScreen(
    current,
    confirm,
    outcome && last!.mission + outcome,
  );
  const open = unconfirmed(screen, o.confirmation);
  if (open) return open;
  // record rechecks the source and journal head before the atomic commit.
  return record({
    ...next,
    ...(failed && last
      ? { last: { due: last.due, mission: last.mission, reviewed: true } }
      : {}),
    ...typedInTerminal,
  });
}
