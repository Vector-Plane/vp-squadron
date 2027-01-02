// What waits for the operator in one project. A card is a reading of the journal
// and never a record, so it cannot decide, expire or disagree with it.

export const cardKinds = [
  "QUESTION",
  "DIFF",
  "RETRY",
  // A call whose cost the operator has to state first.
  "COST",
  // A start that is refused until its cause is gone. Nothing waits for an answer.
  "START",
  "MISSION",
] as const;
export type CardKind = (typeof cardKinds)[number];

// A handover record cannot establish that the editor received a key or
// that a provider is running. Share only this bounded vocabulary.
export const handoverStates = [
  "OFFERED",
  "INCOMPLETE",
  "EXPIRED",
  "HANDED_OVER",
  "RETURNED",
] as const;
export type HandoverState = (typeof handoverStates)[number];
export function isHandoverState(value: unknown): value is HandoverState {
  return handoverStates.some((state) => state === value);
}

// When `mission decide` would take an answer. One writer serves the whole
// project, so another mission at work refuses it too.
export type When =
  | "NOW"
  | "AFTER_RUNNING_TASKS"
  | "AFTER_OTHER_WRITER"
  // The execution ended without a result.
  | "AFTER_RESUME"
  // Another command ends the wait.
  | "ELSEWHERE";

// Fixed rules, first match. None of them ever says to accept a diff.
export type AdviceCode =
  // Already answered.
  | "RESUME"
  | "SETTLE_COST"
  | "RESOLVE_CAUSE"
  | "RECONCILE_RUN"
  | "PLAN_AGAIN"
  // The operator does this task in the chat of an editor.
  | "WORK_IN_CHAT"
  // A chat made the diff, and the project is no longer as it was planned.
  | "PROJECT_CHANGED"
  // The aggregate cannot compare a guided diff under the current policy.
  | "COMPARISON_WITHHELD"
  // The current policy refuses the decision preview.
  | "DECISION_WITHHELD"
  | "RESUME_WITHHELD"
  | "DELIVERY_UNCHECKED"
  | "ONLY_REJECT"
  | "DO_NOT_REPEAT"
  | "PROTECTED_PATH"
  | "READ_FINDINGS";

export interface Card {
  // The same while the cause is the same. Another diff, attempt or plan has
  // another ID.
  id: string;
  // Null when the cause is outside every mission of this journal.
  mission: string | null;
  // Empty when the whole mission waits.
  tasks: string[];
  kind: CardKind;
  // A code of the product, never a sentence.
  reason: string;
  // Null when no event shows when the wait began.
  since: string | null;
  // Unfinished tasks that depend on it, directly or not.
  stops: string[];
  // Tasks of the mission that are at work or could start.
  goesOn: string[];
  // The recorded view did not assess which tasks can start.
  goesOnWithheld?: true;
  answers: string[];
  // What was already answered. Only a resume is missing.
  answered: string | null;
  // A task may still accept an answer when a resume is forbidden.
  resumeWithheld?: true;
  when: When;
  // The mission at work that `when` waits for, if the reader may see it.
  after: string | null;
  advice: {
    code: AdviceCode;
    facts: Record<string, string | number>;
  } | null;
  // Identifiers, counts and a bounded handover state. Never task text.
  proof: Record<string, string | number>;
  // A command that shows more and changes nothing.
  next: string;
}

export interface Inbox {
  version: 1;
  status: "OBSERVED";
  sequence: number;
  observedAt: string;
  // The project changed during this reading, so two cards can belong to two
  // moments. Every answer is checked again when it is given.
  moving: boolean;
  cards: Card[];
  // Cards after the last one that is listed.
  more: number;
  // Missions that the policy or a restricted record withholds.
  hidden: number;
  // Missions that could not be read. The others are complete.
  unread: string[];
}
export const mostCards = 50;

// Internal coverage before applying the display limit. Only a stable reading
// can establish that a card disappeared from a successfully read mission.
export interface InboxReading extends Omit<Inbox, "more"> {
  read: string[];
}

// Keep the list of successfully read missions out of every public response.
export function listed(reading: InboxReading): Inbox {
  const { version, status, sequence, observedAt, cards } = reading;
  return {
    version,
    status,
    sequence,
    observedAt,
    cards: cards.slice(0, mostCards),
    more: Math.max(0, cards.length - mostCards),
    hidden: reading.hidden,
    unread: reading.unread,
    moving: reading.moving,
  };
}
