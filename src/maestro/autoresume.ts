import { lock } from "../assurance/planning.js";
import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import {
  continuityView,
  importedThrough,
  openRuns,
  unresolvedCommands,
} from "../domain/continuity.js";
import { isAgentTask, type AgentSupport } from "../domain/execution.js";
import type { Data, Entry } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import { journalCustody } from "../storage/custody.js";
import type { Journal } from "../storage/journal.js";
import { resumePermitted, waiting } from "./decision.js";
import { requireSource } from "./source.js";
import { readHost, restarted, type Host } from "./host-end.js";
import { serviceStopped } from "./session.js";

// Whether a mission that ended with its computer or its session continues at the
// next start of the supervisor. OFF until the owner turns it on with a code.
export const autoresumeModes = ["OFF", "ON"] as const;

// What the queue keeps of a mission that the service stopped.
export interface Return {
  binding: string;
  expires: number;
  recovered: boolean;
  host: Host;
  // The service managers said that they were ending.
  ending: boolean;
  // Digest of the plan locks, the agent consent and the limits at that moment.
  rules: string;
}
export type Waits =
  | "AUTORESUME_OFF"
  | "NOT_A_SHUTDOWN"
  | "MISSION_NOT_STOPPED_BY_SERVICE"
  | "AGENT_CALL_UNSETTLED"
  | "EFFECT_UNCERTAIN"
  | "ANSWER_NEEDED"
  | "RULES_CHANGED"
  | "NO_PROGRESS_SINCE_RETURN"
  | "UNREADABLE"
  | "MISSION_MOVED"
  | "QUEUE_FULL";

export function readReturn(value: unknown): Return | undefined {
  if (value === undefined) return undefined;
  const { binding, expires, recovered, host, ending, rules } = value as Data;
  check(
    [binding, rules].every(
      (text) => typeof text === "string" && /^[0-9a-f]{64}$/.test(text),
    ) &&
      Number.isSafeInteger(expires) &&
      typeof recovered === "boolean" &&
      typeof ending === "boolean",
    "Invalid return",
  );
  return { binding, expires, recovered, host: readHost(host), ending, rules };
}

type Records = ReadonlyMap<string, Entry>;
const planOf = (records: Records, mission: string, key: string) =>
  records.get(`missions/${mission}/${key}.yaml`)?.spec;

export const completed = (records: Records, mission: string) =>
  (planOf(records, mission, "dag") as Graph).tasks.filter(
    ({ id }) => planOf(records, mission, "tasks/" + id)?.state === "COMPLETED",
  ).length;

export function rulesOf(db: Journal, mission: string, agents?: AgentSupport) {
  const graph = planOf(db.records, mission, "dag") as Graph;
  const binding = requireSource(db, { mission });
  const live = lock({ root: db.root, records: db.records }, graph, mission);
  const pinned = planOf(db.records, mission, "locks")?.digest;
  check(
    live.status === "RESOLVED" && live.digest === pinned,
    "Plan locks changed",
  );
  check(agents || !graph.tasks.some(isAgentTask), "Agent support unavailable");
  const result = digest(
    JSON.stringify([
      // Turning OFF and then ON grants a new consent. An older offer
      // cannot borrow that grant, even when the policy is unchanged.
      db.events.findLast((e) => e.spec.path === path)?.spec.digest ?? null,
      planOf(db.records, mission, "mission")?.session,
      live.digest,
      pinned,
      agents?.tasks.optInDigest(mission) ?? null,
      agents?.tasks.consented(mission).toSorted() ?? [],
      agents?.tasks.limitDigest() ?? null,
    ]),
  );
  requireSource(db, { mission }, binding);
  return result;
}

// The only place that decides whether a mission returns by itself. Every line is
// a reason to wait for the owner, and null means that none applies. A source
// that cannot be read is one too.
export function mayReturn(
  ...asked: Parameters<typeof reasonToWait>
): Waits | null {
  try {
    return reasonToWait(...asked);
  } catch {
    return "UNREADABLE";
  }
}
function reasonToWait(
  db: Journal,
  mission: string,
  offer: Return,
  now: { host: Host; custody: string; agents?: AgentSupport },
): Waits | null {
  db.current();
  const { records } = db;
  if (Date.now() >= offer.expires) return "MISSION_MOVED";
  if (journalCustody(db.root) !== now.custody) return "UNREADABLE";
  if (!enabled(db, now.custody)) return "AUTORESUME_OFF";
  if (!offer.ending || !restarted(offer.host, now.host))
    return "NOT_A_SHUTDOWN";
  const plan = planOf(records, mission, "mission");
  if (
    plan?.state !== "SUSPENDED" ||
    plan.reason !== serviceStopped ||
    plan.stoppedBy?.origin !== "SERVICE"
  )
    return "MISSION_NOT_STOPPED_BY_SERVICE";
  // An unknown cost is never zero.
  if (openRuns(records, mission).length) return "AGENT_CALL_UNSETTLED";
  const view = continuityView(db)(mission);
  if (
    unresolvedCommands(records, mission) ||
    view.checkpoint.status !== "CONSISTENT" ||
    view.resumeRefusal !== null
  )
    return "EFFECT_UNCERTAIN";
  if (!resumePermitted(db, mission)) return "RULES_CHANGED";
  const binding = requireSource(db, { mission });
  const graph = planOf(records, mission, "dag") as Graph;
  if (waiting(records, mission, graph).length) return "ANSWER_NEEDED";
  if (offer.rules !== rulesOf(db, mission, now.agents)) return "RULES_CHANGED";
  const before = [...db.events].reverse().find(({ spec: { record } }) => {
    const { spec } = record;
    return spec.mission === mission && spec.automatic === true;
  })?.spec.record.spec;
  if (before && !(completed(records, mission) > before.completed))
    return "NO_PROGRESS_SINCE_RETURN";
  requireSource(db, { mission }, binding);
  return Date.now() < offer.expires ? null : "MISSION_MOVED";
}

const path = "operations/supervisor/autoresume.yaml";
const policyOf = (db: Journal) =>
  enforce({ root: db.root, records: db.records }, "mission.resume", "maestro")
    .policyHash;

// The consent of the owner, for this journal and this policy only.
function enabled(db: Journal, custody: string) {
  const event = db.events.findLast((e) => e.spec.path === path)?.spec;
  const spec = event?.record.spec;
  try {
    return (
      spec?.mode === "ON" &&
      spec.confirmation === typedInTerminal.confirmation &&
      event!.sequence > importedThrough(db.events) &&
      spec.custody === custody &&
      spec.policyHash === policyOf(db)
    );
  } catch {
    return false;
  }
}

function screen(root: string, subject: string): Screen {
  return {
    command: "maestro autoresume",
    subject,
    answer: "ON",
    facts: {
      project: root,
      effect:
        "After the computer or your session restarts, maestro serve continues the mission that it was running, without asking you",
      cost: "The mission can start agent calls again, within the consent and the limits that you already gave",
      "still waits for you":
        "A mission that you paused or stopped, an unknown cost, a diff or question, changed rules, an expired request and a mission that already returned without progress",
      lasts: "Until you turn it off, or the policy or this journal changes",
    },
    texts: [],
  };
}

export function autoresumeCommand(
  db: Journal,
  options: { mode?: string; execute: boolean; confirmation?: Confirmation },
) {
  const { mode, execute } = options;
  const custody = journalCustody(db.root);
  enforce(db, "mission.inspect", "maestro");
  const now = () => (enabled(db, custody) ? "ON" : "OFF");
  if (mode === undefined) return { status: "OBSERVED", mode: now() };
  check(
    autoresumeModes.some((name) => name === mode),
    "Use --mode ON or OFF",
  );
  const decision = enforce(db, "report.write", "maestro");
  const on = mode === "ON";
  const policyHash = on ? policyOf(db) : null;
  if (!execute)
    return {
      status: "PREVIEW",
      ...{ mode: now(), requested: mode },
      next: on
        ? "Repeat with --execute in a terminal and type the code."
        : "Repeat with --execute.",
    };
  // The previous record makes each code valid for one change only.
  const previous = db.events.findLast((e) => e.spec.path === path)?.spec.digest;
  const subject = digest(
    JSON.stringify(["autoresume", mode, custody, policyHash, previous ?? null]),
  );
  if (on) {
    const open = unconfirmed(screen(db.root, subject), options.confirmation);
    if (open) return open;
  }
  db.current();
  check(
    journalCustody(db.root) === custody &&
      enforce({ root: db.root, records: db.records }, "report.write", "maestro")
        .policyHash === decision.policyHash &&
      (!on || policyOf(db) === policyHash),
    "Authorization changed. Review autoresume again",
  );
  db.commit([
    audit(db, decision),
    db.change(
      path,
      "HostRecord",
      "supervisor-autoresume",
      {
        ...{ category: "supervisor-autoresume", status: "RECORDED", mode },
        ...{ custody, policyHash, decision: decision.id },
        ...(on ? typedInTerminal : {}),
      },
      "AUTORESUME_" + mode,
    ),
  ]);
  return { status: "RECORDED", mode: now() };
}
