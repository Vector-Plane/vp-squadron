import { check, digest } from "../policies/files.js";
import { isAsideCommand, isAsideReason } from "./set-aside.js";

export const lifetime = 16 * 60 * 60 * 1000;
export type StartWindow = {
  due: number;
  latest: number;
  occurrence: string;
  missed: boolean;
};

export function scheduleBinding(
  binding: string,
  window?: Pick<StartWindow, "due" | "latest">,
) {
  return window
    ? digest(JSON.stringify(["window/v1", binding, window.due, window.latest]))
    : binding;
}

function occurrence(binding: string, due: number, latest: number) {
  return digest(JSON.stringify(["native-submit/v1", binding, due, latest]));
}

function instant(value: string) {
  const ms = Date.parse(value);
  check(
    Number.isSafeInteger(ms) && new Date(ms).toISOString() === value,
    "Expected UTC instant",
  );
  return ms;
}

export function startWindow(
  binding: string,
  now: number,
  start: string,
  end: string,
): StartWindow {
  const due = instant(start);
  const latest = instant(end);
  check(
    now < due && due < latest && latest <= now + lifetime,
    "Invalid start window",
  );
  return {
    due,
    latest,
    missed: false,
    occurrence: occurrence(
      scheduleBinding(binding, { due, latest }),
      due,
      latest,
    ),
  };
}

export function validateWindow(
  window: StartWindow,
  binding: string,
  expires: number,
) {
  const { due, latest, missed } = window;
  check(
    Number.isSafeInteger(due) &&
      Number.isSafeInteger(latest) &&
      expires - lifetime < due &&
      due < latest &&
      latest <= expires &&
      typeof missed === "boolean" &&
      window.occurrence === occurrence(binding, due, latest),
    "Invalid stored window",
  );
}

export function describeWindow(window: StartWindow) {
  return {
    occurrence: window.occurrence,
    dueAt: new Date(window.due).toISOString(),
    latestStart: new Date(window.latest).toISOString(),
  };
}

// A status read can wait for a large journal. A health probe cannot.
type Observation = "doctor" | "status";
export const observationTimeout = (command: Observation) =>
  command === "status" ? 60000 : 5000;

// A one-shot external observer. It cannot claim, cancel, or retry work.
// Discard unrecognized payload fields instead of reflecting private IPC data.
export function diagnose(
  value: unknown,
  sentAt: number,
  command: Observation = "doctor",
) {
  const now = Date.now();
  check(
    value &&
      typeof value === "object" &&
      "status" in value &&
      value.status === "OBSERVED" &&
      "observedAt" in value &&
      typeof value.observedAt === "string" &&
      "instance" in value &&
      typeof value.instance === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        value.instance,
      ) &&
      "windows" in value &&
      Array.isArray(value.windows) &&
      value.windows.length <= 16 &&
      "phase" in value &&
      typeof value.phase === "string" &&
      [
        "IDLE",
        "BLOCKED",
        "RECOVERING",
        "RUNNING",
        "REVIEW_REQUIRED",
        "WAITING",
        "WAITING_WRITER",
      ].includes(value.phase) &&
      "queueDepth" in value &&
      typeof value.queueDepth === "number" &&
      Number.isInteger(value.queueDepth) &&
      value.queueDepth >= 0 &&
      value.queueDepth <= 16,
    "Bad observation",
  );
  const observed = instant(value.observedAt);
  const writerRefusals =
    "writerRefusals" in value ? value.writerRefusals : null;
  check(
    writerRefusals === null ||
      (typeof writerRefusals === "number" &&
        Number.isSafeInteger(writerRefusals) &&
        writerRefusals >= 0),
    "Invalid writer refusal counter",
  );
  check(
    sentAt <= observed &&
      observed <= now &&
      now - sentAt <= observationTimeout(command),
    "Stale observation",
  );
  const windows = value.windows.map(
    ({ occurrence, dueAt, latestStart, state }) => {
      check(
        typeof occurrence === "string" &&
          /^[0-9a-f]{64}$/.test(occurrence) &&
          typeof dueAt === "string" &&
          typeof latestStart === "string" &&
          typeof state === "string",
        "Bad window",
      );
      const due = instant(dueAt);
      const latest = instant(latestStart);
      check(
        due < latest &&
          latest - due <= lifetime &&
          (state === "MISSED" ||
            state === "CLAIMED" ||
            state ===
              (observed < due
                ? "SCHEDULED"
                : observed < latest
                  ? "DUE"
                  : "OVERDUE")),
        "Invalid window state",
      );
      return {
        occurrence,
        dueAt,
        latestStart,
        state,
        dueAgeMs: Math.max(0, observed - due),
      };
    },
  );
  const busy = value.phase === "RUNNING" || value.phase === "RECOVERING";
  const count = value.queueDepth + Number(busy);
  check(
    count <= 16 &&
      windows.length <= count &&
      new Set(windows.map((w) => w.occurrence)).size === windows.length &&
      windows.filter((w) => w.state === "CLAIMED").length <= 1 &&
      (value.phase !== "IDLE" || count === 0) &&
      (value.phase !== "WAITING" || count > 0) &&
      (value.phase !== "REVIEW_REQUIRED" ||
        (count > 0 &&
          windows.length === count &&
          windows.every((w) => w.state === "MISSED"))),
    "Inconsistent supervisor state",
  );
  const setAside = ("setAside" in value ? value.setAside : null) ?? [];
  check(
    Array.isArray(setAside) && setAside.length <= 16,
    "Invalid set-aside requests",
  );
  const aside = setAside.map(
    ({ mission, reason, since, origin, by, waits, next }) => {
      check(
        typeof mission === "string" &&
          /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(mission) &&
          isAsideReason(reason) &&
          typeof since === "string" &&
          [origin, by, waits].every(
            (text) =>
              text === undefined ||
              text === null ||
              (typeof text === "string" && /^[A-Za-z_ -]{1,40}$/.test(text)),
          ) &&
          typeof next === "string" &&
          /^squadron [A-Za-z0-9 _.-]{1,200}$/.test(next) &&
          isAsideCommand(mission, reason, next),
        "Invalid set-aside request",
      );
      instant(since);
      return { mission, reason, since, origin, by, waits, next };
    },
  );
  const waiting = value.phase === "WAITING_WRITER";
  const nextWriterCheck =
    "nextWriterCheck" in value ? value.nextWriterCheck : null;
  check(
    waiting
      ? count > 0 &&
          typeof nextWriterCheck === "string" &&
          instant(nextWriterCheck) <= observed + 1000
      : nextWriterCheck === null,
    "Invalid writer observation",
  );
  const reason =
    value.phase === "BLOCKED"
      ? "heldByPause" in value && value.heldByPause === true
        ? "LEFTOVER_PAUSE_REQUEST"
        : "RECONCILIATION_REQUIRED"
      : windows.some((w) => w.state === "MISSED" || w.state === "OVERDUE")
        ? "MISSED_START_WINDOW"
        : waiting
          ? "WRITER_LEASE_OBSERVED"
          : windows.some((w) => w.state === "DUE")
            ? "DUE_AWAITING_CLAIM"
            : aside.length
              ? "REQUEST_SET_ASIDE"
              : "orphanedQueues" in value && Number(value.orphanedQueues) > 0
                ? "QUEUE_ORPHANED"
                : "rulesChanged" in value && value.rulesChanged === true
                  ? "PLAN_RULES_CHANGED"
                  : null;
  return {
    status:
      value.phase === "BLOCKED" ||
      reason === "MISSED_START_WINDOW" ||
      reason === "REQUEST_SET_ASIDE" ||
      reason === "QUEUE_ORPHANED"
        ? "BLOCKED"
        : "OBSERVED",
    nextWriterCheck,
    writerRefusals,
    instance: value.instance,
    observedAt: value.observedAt,
    phase: value.phase,
    queueDepth: value.queueDepth,
    windows,
    ...(aside.length ? { setAside: aside } : {}),
    reason,
    nextAction:
      reason === "MISSED_START_WINDOW"
        ? "REVIEW_MISSED_OCCURRENCE"
        : reason === "RECONCILIATION_REQUIRED"
          ? "CHECK_JOURNAL_BEFORE_RETRY"
          : reason === "LEFTOVER_PAUSE_REQUEST"
            ? "RUN_MISSION_RESUME_THEN_RESTART_SUPERVISOR"
            : reason === "REQUEST_SET_ASIDE"
              ? "REVIEW_SET_ASIDE_REQUEST"
              : reason === "QUEUE_ORPHANED"
                ? "REVIEW_ORPHANED_QUEUE"
                : reason === "PLAN_RULES_CHANGED"
                  ? "CHECK_MISSION_DRIFT_BEFORE_RESUME"
                  : "OBSERVE",
    agents: "UNKNOWN",
    providerUsage: "UNAVAILABLE",
  };
}
