import { isGuided } from "../domain/chat.js";
import { hasBlockedTask, openRuns } from "../domain/continuity.js";
import { openRun, runPath } from "../domain/execution.js";
import type { Entry } from "../domain/record.js";
import { check, id } from "../policies/files.js";
import { readReturn, type Return, type Waits } from "./autoresume.js";
import type { StoppedBy } from "./pause.js";

// Why a request left the queue without a result.
const reasons = [
  // The supervisor had to end while the mission ran.
  "SERVICE_STOPPED",
  // Its 16 hours passed before it ended.
  "REQUEST_EXPIRED",
  // The plan, the policy or the journal differs from the request.
  "PLAN_CHANGED",
  // An agent call has an open result or an unknown cost.
  "AGENT_CALL_UNSETTLED",
  "OPERATOR_PAUSED",
  // The supervisor ended before the mission began.
  "NOT_STARTED",
  // Another check refused it. Mission drift names the check.
  "NOT_ADMITTED",
] as const;
export type AsideReason = (typeof reasons)[number];
export const isAsideReason = (value: unknown): value is AsideReason =>
  reasons.some((reason) => reason === value);

export interface Aside {
  mission: string;
  reason: AsideReason;
  // The session of the mission at that moment. A newer one ends the notice.
  session: string | null;
  at: number;
  origin?: StoppedBy["origin"] | "CRASH";
  by?: string | null;
  // Checked once, at the next start of the supervisor.
  return?: Return;
  // Why it did not return at that start.
  waits?: Waits;
}
type Records = ReadonlyMap<string, Entry>;
const origins: unknown[] = ["OWNER", "SERVICE", "EMERGENCY", "CRASH"];
export const asideCapacity = 64;

// Absent in the files of earlier builds, which ignore it.
export function readAside(value: unknown): Aside[] {
  if (value === undefined) return [];
  check(Array.isArray(value) && value.length <= asideCapacity, "Invalid requests");
  return value.map((entry) => {
    const { mission, reason, session, at, origin, by, waits } = entry;
    check(
      typeof mission === "string" &&
        id(mission).length <= 32 &&
        isAsideReason(reason) &&
        (session === null ||
          (typeof session === "string" && /^[0-9a-f-]{36}$/.test(session))) &&
        Number.isSafeInteger(at) &&
        (origin === undefined || origins.includes(origin)) &&
        [by, waits].every(
          (text) =>
            text === undefined ||
            text === null ||
            (typeof text === "string" && /^[A-Za-z_ -]{1,40}$/.test(text)),
        ),
      "Invalid request",
    );
    const offer = readReturn(entry.return);
    return {
      ...{ mission, reason, session, at, origin, by, waits },
      ...(offer ? { return: offer } : {}),
    };
  });
}

const missionOf = (records: Records, mission: string) =>
  records.get("missions/" + mission + "/mission.yaml")?.spec;

// Only a known terminal state or a different recorded session retires a
// notice. A missing or unreadable mission cannot free a retention slot.
export function superseded(records: Records, { mission, session }: Aside) {
  const plan = missionOf(records, mission);
  return (
    plan?.state === "FINISHED" ||
    (typeof plan?.session === "string" &&
      /^[0-9a-f-]{36}$/.test(plan.session) &&
      plan.session !== session)
  );
}

// Whether the mission is still where the request left it. The observer in
// recovery/watch applies the same rule.
export function stands(
  records: Records,
  { mission, session }: Pick<Aside, "mission" | "session">,
) {
  const plan = missionOf(records, mission);
  return (
    !!plan && plan.state !== "FINISHED" && (plan.session ?? null) === session
  );
}

function commands(mission: string) {
  const of = ` --mission ${mission}`;
  return {
    status: "squadron mission status" + of,
    drift: "squadron mission drift" + of,
    submit: `squadron maestro submit${of} --offline --execute`,
    resume: `squadron maestro resume${of} --offline --execute`,
    continue: `squadron mission resume${of} --execute`,
  };
}

const needsDrift = (reason: AsideReason) =>
  reason === "PLAN_CHANGED" || reason === "NOT_ADMITTED";
const settlePrefix = "squadron agents settle --id ";
const settle = (run: string) => settlePrefix + id(run) + " --budget USD";

export function isAsideCommand(
  mission: string,
  reason: AsideReason,
  next: string,
): boolean {
  if (!isAsideReason(reason)) return false;
  try {
    if (id(mission).length > 32) return false;
    const advice = commands(mission);
    if (next === advice.status) return true;
    if (next.startsWith(settlePrefix)) {
      const run = next.slice(settlePrefix.length).split(" ", 1)[0];
      return next === settle(run);
    }
    if (needsDrift(reason)) return next === advice.drift;
    return (
      next === advice.submit || next === advice.resume || next === advice.continue
    );
  } catch {
    return false;
  }
}

// The next command. None of them cancels the request of another mission.
export function asideCommand(records: Records, { mission, reason }: Aside) {
  const advice = commands(mission);
  const [run] = openRuns(records, mission);
  if (run !== undefined) {
    const spec = records.get(runPath(run))?.spec;
    check(
      spec && spec.run === run && spec.mission === mission && openRun(spec),
      "Invalid open run",
    );
    return isGuided(spec) ? advice.status : settle(run);
  }
  if (needsDrift(reason)) return advice.drift;
  if (hasBlockedTask(records, mission)) return advice.status;
  const state = missionOf(records, mission)?.state;
  if (state === "PLANNING") return advice.submit;
  return state === "SUSPENDED" ? advice.resume : advice.continue;
}
