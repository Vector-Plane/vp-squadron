import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  cardKinds,
  isHandoverState,
  mostCards,
  type Card,
  type Inbox,
} from "../../../src/domain/inbox";
import { formed } from "../../../src/domain/names";
import { RequestError } from "./service";
import { validRevision, type RequestPort } from "./types";

export type InboxReading = {
  loading?: boolean;
  inbox?: Inbox;
  refused?: "POLICY" | "FAILED";
  behind?: boolean;
};

const pauseMs = 5000;
const againMs = 60000;
const adviceCodes = new Set([
  "RESUME",
  "SETTLE_COST",
  "RESOLVE_CAUSE",
  "RECONCILE_RUN",
  "PLAN_AGAIN",
  "WORK_IN_CHAT",
  "PROJECT_CHANGED",
  "COMPARISON_WITHHELD",
  "DECISION_WITHHELD",
  "RESUME_WITHHELD",
  "DELIVERY_UNCHECKED",
  "ONLY_REJECT",
  "DO_NOT_REPEAT",
  "PROTECTED_PATH",
  "READ_FINDINGS",
]);
const times = new Set([
  "NOW",
  "AFTER_RUNNING_TASKS",
  "AFTER_OTHER_WRITER",
  "AFTER_RESUME",
  "ELSEWHERE",
]);

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const stamp = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value));
const names = (value: unknown, form: "name" | "item" | "option") =>
  Array.isArray(value) && value.every((entry) => formed(entry, form) !== null);
const facts = (value: unknown) =>
  object(value) &&
  Object.entries(value).every(
    ([key, fact]) =>
      /^[a-zA-Z][a-zA-Z0-9]*$/.test(key) &&
      (count(fact) ||
        (typeof fact === "string" && /^[\w.:-]{1,256}$/.test(fact))),
  );

// Match entire previews against the identifiers on this card. Never accept
// extra arguments, an execution flag or a command naming another subject.
function matchedCommand(card: Card) {
  const {
    next,
    mission,
    tasks,
    proof,
    kind,
    reason,
    advice,
    answered,
    answers,
  } = card;
  const code = advice?.code;
  if (
    advice?.code === "WORK_IN_CHAT" &&
    (!isHandoverState(advice.facts.chat) ||
      Object.keys(advice.facts).length !== 1 ||
      kind !== "RETRY" ||
      advice.facts.chat === "RETURNED" ||
      answered !== null ||
      card.resumeWithheld)
  )
    return false;
  if (kind === "COST")
    return (
      next === "squadron agents usage" &&
      tasks.length <= (mission ? 1 : 0) &&
      answered === null &&
      !answers.length &&
      (reason === "UNRESOLVED_COST" || reason === "SETTLE_COST_FIRST")
    );
  if (!mission) return false;
  const scope = " --mission " + mission;
  const status = "squadron mission status" + scope;
  const autonomy = "squadron mission autonomy" + scope;
  if (kind === "QUESTION" || kind === "DIFF" || kind === "RETRY") {
    if (tasks.length !== 1) return false;
    if (code === "DECISION_WITHHELD")
      return answered === null && !answers.length && next === status;
    if (answered !== null)
      return (
        !answers.length &&
        next === status &&
        (advice === null || code === "RESUME_WITHHELD")
      );
    if (code === "RESUME" || code === "DELIVERY_UNCHECKED") return false;
    if (
      code === "ONLY_REJECT" &&
      (answers.length !== 1 || answers[0] !== "reject")
    )
      return false;
    if (code === "PROJECT_CHANGED" || code === "COMPARISON_WITHHELD") {
      if (kind !== "DIFF" || answers.includes("accept")) return false;
    }
    return next === "squadron mission decide" + scope + " --task " + tasks[0];
  }
  if (answered !== null || answers.length) return false;
  if (kind === "START") return tasks.length > 0 && next === autonomy;
  if (tasks.length) return false;
  if (reason === "COST_CEILING") return next === "squadron agents usage";
  if (reason === "LOGIN_LEAKED" && next === status) return kind === "MISSION";
  if (reason === "LOGIN_LEAKED" || reason === "CONSENT_MISSING")
    return next === "squadron agents allow";
  if (reason === "INTENT_CHANGED" || reason === "INTENT_NOT_APPROVED")
    return next === "squadron intent history" + scope;
  if (reason === "POLICY_CHANGED" || reason === "LOCK_CHANGED")
    return next === status || next === "squadron mission drift" + scope;
  if (
    ["DEADLINE", "OUT_OF_SCOPE", "POLICY_DENIED", "AGENT_UNAVAILABLE"].includes(
      reason,
    )
  )
    return next === autonomy;
  if (
    [
      "MISSION_BLOCKED",
      "TASK_BLOCKED",
      "CHECKPOINT_UNSETTLED",
      "DELIVERY_UNCHECKED",
    ].includes(reason)
  )
    return next === status;
  const delivery = formed(proof.delivery, "name");
  if (!delivery) return false;
  const command =
    reason === "CHECKS_FAILED"
      ? "status"
      : reason === "CONFIRM_COMMIT"
        ? "commit"
        : reason === "RECONCILE_COMMIT"
          ? "reconcile"
          : null;
  return (
    !!command && next === "squadron delivery " + command + " --id " + delivery
  );
}

// A valid record may still be ineligible for copying. Only the two previews
// used by the operator overview are offered, never an action or a retry.
export function preview(card: Card): boolean {
  if (!validCard(card) || card.answered !== null || card.resumeWithheld)
    return false;
  const code = card.advice?.code;
  if (
    code === "DECISION_WITHHELD" ||
    code === "COMPARISON_WITHHELD" ||
    code === "RESUME_WITHHELD" ||
    code === "DELIVERY_UNCHECKED" ||
    card.reason === "POLICY_DENIED" ||
    card.reason === "POLICY_CHANGED"
  )
    return false;
  return (
    card.next === "squadron mission status --mission " + card.mission ||
    (card.answers.length > 0 &&
      card.next.startsWith("squadron mission decide "))
  );
}

// A stopped chat can report its recorded state without offering new work.
function validHandover(card: Card) {
  const { proof, advice, kind, reason, answered, answers } = card;
  if (proof.handover === undefined) return true;
  if (!isHandoverState(proof.handover) || proof.run !== undefined) return false;
  if (proof.handover === "RETURNED")
    return kind === "DIFF" && advice?.facts.run === undefined;
  return (
    kind === "RETRY" &&
    reason === "CHAT_WORK" &&
    answered === null &&
    answers.length === 1 &&
    answers[0] === "reject" &&
    advice === null &&
    card.resumeWithheld === undefined
  );
}

function validCard(value: unknown): value is Card {
  if (!object(value)) return false;
  const card = value as unknown as Card;
  const { advice } = card;
  return (
    !!formed(card.id, "digest") &&
    (card.mission === null
      ? card.kind === "COST"
      : !!formed(card.mission, "name")) &&
    cardKinds.includes(card.kind) &&
    typeof card.reason === "string" &&
    /^[A-Z][A-Z0-9_]*(?::[\w.-]+)?$/.test(card.reason) &&
    (card.since === null || stamp(card.since)) &&
    names(card.tasks, "item") &&
    names(card.stops, "item") &&
    names(card.goesOn, "item") &&
    (!card.goesOnWithheld || card.goesOn.length === 0) &&
    names(card.answers, "option") &&
    (card.answered === null || !!formed(card.answered, "option")) &&
    (card.after === null || !!formed(card.after, "name")) &&
    times.has(card.when) &&
    (card.resumeWithheld === undefined || card.resumeWithheld === true) &&
    (card.goesOnWithheld === undefined || card.goesOnWithheld === true) &&
    (advice === null ||
      (object(advice) &&
        adviceCodes.has(advice.code) &&
        facts(advice.facts))) &&
    facts(card.proof) &&
    validHandover(card) &&
    matchedCommand(card)
  );
}

function validInbox(value: unknown, accessRevision: unknown): value is Inbox {
  if (!object(value) || value.accessRevision !== accessRevision) return false;
  const { cards } = value;
  return (
    validRevision(accessRevision) &&
    value.version === 1 &&
    value.status === "OBSERVED" &&
    count(value.sequence) &&
    stamp(value.observedAt) &&
    typeof value.moving === "boolean" &&
    count(value.more) &&
    count(value.hidden) &&
    names(value.unread, "name") &&
    Array.isArray(cards) &&
    cards.length <= mostCards &&
    cards.every(validCard) &&
    new Set(cards.map((card) => card.id)).size === cards.length
  );
}

export function useInbox(
  sequence: number,
  online: boolean,
  request: RequestPort,
  grants: string,
  accessRevision: unknown,
): InboxReading {
  const [reading, setReading] = useState<InboxReading>({});
  const [revision, refresh] = useState(0);
  const last = useRef({ at: -Infinity, sequence: -1 });
  const active = useRef<object | null>(null);
  const busy = useRef(false);

  // Invalidate before paint, including a quick hide and return with no new
  // journal event. A discarded request still owns the slot until it settles.
  useLayoutEffect(() => {
    const reset = () => {
      active.current = online && !document.hidden ? {} : null;
      last.current.sequence = -1;
      setReading({});
      refresh((n) => n + 1);
    };
    reset();
    document.addEventListener("visibilitychange", reset);
    return () => {
      active.current = null;
      document.removeEventListener("visibilitychange", reset);
    };
  }, [online, request, grants, accessRevision]);

  useEffect(() => {
    const turn = active.current;
    if (!online || !turn || busy.current || !validRevision(accessRevision))
      return;
    const { at, sequence: read } = last.current;
    const due = at + (sequence > read ? pauseMs : againMs);
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (document.hidden || turn !== active.current || busy.current) return;
      const delay = Math.ceil(due - performance.now());
      if (delay > 0) {
        timer = setTimeout(poll, delay);
        return;
      }
      last.current = { at: performance.now(), sequence: -1 };
      busy.current = true;
      setReading({ loading: true });
      let next: InboxReading;
      try {
        const value: unknown = await request("/api/inbox");
        next = validInbox(value, accessRevision)
          ? { inbox: value }
          : { refused: "FAILED" };
      } catch (error) {
        next = {
          refused:
            error instanceof RequestError && error.status === 403
              ? "POLICY"
              : "FAILED",
        };
      }
      busy.current = false;
      if (!active.current) return;
      if (turn === active.current && !document.hidden) {
        if (next.inbox && !next.inbox.moving)
          last.current.sequence = next.inbox.sequence;
        setReading(next);
      }
      refresh((n) => n + 1);
    };
    timer = setTimeout(poll, Math.max(0, Math.ceil(due - performance.now())));
    return () => clearTimeout(timer);
  }, [sequence, online, request, revision, accessRevision]);

  if (!online) return {};
  if (!validRevision(accessRevision)) return { refused: "FAILED" };
  return reading.inbox &&
    (reading.inbox.moving || reading.inbox.sequence !== sequence)
    ? { ...reading, behind: true }
    : reading;
}
