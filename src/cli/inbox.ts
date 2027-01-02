import { findingsOf } from "../adapters/runner/inspection.js";
import { unresolved } from "../adapters/runner/ledger.js";
import { entryOf } from "../adapters/runner/usage.js";
import type { homes } from "../config/local.js";
import { escaped } from "../delivery/checks.js";
import { grantRefusal, imported } from "../delivery/commit.js";
import { deliveryProgress, recordedDelivery } from "../delivery/progress.js";
import type { AgentSupport } from "../domain/execution.js";
import { isHandoverState } from "../domain/inbox.js";
import type {
  AdviceCode,
  Card,
  Inbox,
  InboxReading,
  When,
} from "../domain/inbox.js";
import type { ProjectState } from "../discovery/index.js";
import { missionSource, requireSource } from "../maestro/source.js";
import { decide, sharePolicy } from "../governance/index.js";
import { MissionAutonomy } from "../maestro/autonomy.js";
import { checkInboxScope, readInbox } from "../maestro/inbox.js";
import { recorded } from "../maestro/steady.js";
import { check } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";

// The CLI permits a filtered list. A denial scoped to one mission must
// preserve access to the other permitted missions.
export function scopedInbox(
  db: Journal,
  agents: AgentSupport,
  home: ReturnType<typeof homes>,
): InboxReading {
  const scope = () =>
    decide(
      { root: db.root, records: db.records },
      "mission.inspect",
      "project",
    );
  const before = scope();
  const reading = recorded(db, () =>
    sharePolicy(db, () => {
      const active = decide(db, "mission.inspect", "project");
      check(
        before.policyHash === active.policyHash &&
          before.project === active.project,
        "Inbox policy changed before the reading",
      );
      return projectInbox(db, agents, home);
    }),
  );
  checkInboxScope(db, reading);
  const after = scope();
  check(
    before.policyHash === after.policyHash && before.project === after.project,
    "Inbox policy changed during the reading",
  );
  return { ...reading, moving: reading.moving || reading.sequence !== db.seq };
}

export function projectInbox(
  db: Journal,
  agents: AgentSupport,
  home: ReturnType<typeof homes>,
  current?: () => ProjectState | undefined,
): InboxReading {
  const grant = decide(db, "git.read", "repository");
  const inventory = decide(db, "inventory", "project");
  // Even an opt-in check can start Git. Fall back to journal facts only
  // when a comparison is withheld for any part of this aggregate.
  const withheld =
    grant.decision !== "ALLOW" ||
    inventory.decision !== "ALLOW" ||
    inventory.policyHash !== grant.policyHash ||
    inventory.project !== grant.project;
  // HTTP may consume a comparison from its worker. Its other readings must
  // stay on the journal because even opt-in and delivery probes can run Git.
  const recordedOnly = withheld || current !== undefined;
  const beganAt = db.seq;
  // What the cards depend on and another process can change. A project file or
  // Git is not compared, and the answer looks at both again.
  const moment = () => {
    const writer = db.writerStatus();
    if (!withheld) requireSource(db, {}, grant);
    return JSON.stringify([
      db.seq,
      writer && writer.expires > Date.now() ? writer.owner : null,
      recordedOnly ? null : agents.tasks.optInDigest(),
    ]);
  };
  const began = moment();
  // Every mission of this reading compares with the same state.
  let known: ProjectState | undefined;
  let failed = false;
  let pending = false;
  const project = () => {
    if (withheld) return "WITHHELD" as const;
    check(!failed, "Project comparison unavailable");
    if (known || pending) return known;
    try {
      if (current) {
        known = current();
        pending = !known;
        return known;
      }
      const { revision, fingerprint } = missionSource(db, {}, undefined, grant);
      known = { revision, fingerprint };
      return known;
    } catch (error) {
      failed = true;
      throw error;
    }
  };
  const runs = () =>
    [...db.records]
      .filter(([path]) => path.startsWith("operations/agent-runs/"))
      .map(([, { spec }]) => spec);
  const inbox = readInbox(db, {
    ...(recordedOnly ? {} : { agents }),
    project,
    observe: (mission) => {
      const autonomy = new MissionAutonomy(db, mission, {
        ...(recordedOnly ? {} : { agents }),
        optInDigest: () => (recordedOnly ? null : agents.tasks.optInDigest()),
        delivery: recordedOnly
          ? undefined
          : () => deliveryProgress(db, home, mission),
      });
      return recordedOnly ? autonomy.recordedObstacles() : autonomy.observe();
    },
    delivery: (mission) =>
      recordedOnly
        ? recordedDelivery(db, mission)
        : deliveryProgress(db, home, mission),
    closed: (id) =>
      imported(db, id) || grantRefusal(db, id) === "APPROVAL_REVOKED",
    unpriced: () =>
      runs()
        .filter((spec) => unresolved(entryOf(spec, "", null)))
        .map(({ run, mission }) => ({
          run: String(run),
          mission: mission ? String(mission) : null,
        })),
    findings: (run) =>
      findingsOf(runs(), run).reviews.reduce(
        (sum, r) => sum + (r.findings?.length ?? 0),
        0,
      ),
  });
  db.follow();
  // Never hold a SQLite snapshot over Git or filesystem work. A followed
  // suffix invalidates freshness, even if the writer has already released.
  const moving = beganAt !== db.seq || moment() !== began || pending;
  if (!current) return { ...inbox, moving };
  // A journal-only assessment cannot establish that a start or resume is
  // available. Keep the recorded answer and the named read-only preview.
  const cards = inbox.cards.map((source): Card => {
    // A returned guided diff is under review, not an outstanding offer.
    // Keep its origin distinct even when another finding takes priority.
    let card = source;
    if (source.kind === "DIFF" && source.proof.handover === "RETURNED") {
      const proof = { ...source.proof };
      delete proof.run;
      const advice = source.advice && {
        ...source.advice,
        facts: { ...source.advice.facts },
      };
      if (advice) delete advice.facts.run;
      card = { ...source, proof, advice };
    }
    const code = card.advice?.code;
    if (code === "RESUME")
      return {
        ...card,
        advice: null,
        next: "squadron mission status --mission " + card.mission,
      };
    if (card.advice?.code === "WORK_IN_CHAT") {
      const { chat } = card.advice.facts;
      return {
        ...card,
        advice: isHandoverState(chat)
          ? { code: card.advice.code, facts: { chat } }
          : null,
      };
    }
    if (code === "RESOLVE_CAUSE") return { ...card, advice: null };
    return card;
  });
  return { ...inbox, cards, moving };
}

const titles: Record<Card["kind"], string> = {
  QUESTION: "asks you a question",
  DIFF: "has a diff for you to review",
  RETRY: "attempt stopped",
  COST: "has a call whose cost is not known",
  START: "cannot start yet",
  MISSION: "waits as a whole",
};
const times: Record<When, string> = {
  NOW: "now",
  AFTER_RUNNING_TASKS:
    "after the mission pauses and releases its writer. Check mission status before answering",
  AFTER_OTHER_WRITER:
    "after the other work in this project ends and mission status confirms this mission is suspended",
  AFTER_RESUME:
    "after mission resume. The last execution ended without a result",
  ELSEWHERE: "unavailable now. Check mission status before continuing",
};
type Facts = Record<string, string | number>;
const advice: Record<AdviceCode, (facts: Facts) => string> = {
  RESUME: ({ answer }) =>
    `You answered ${answer}. Use mission resume to continue`,
  SETTLE_COST: ({ run }) =>
    `State the cost first, with agents settle --id ${run}. No call starts before that`,
  RESOLVE_CAUSE: ({ reason }) =>
    `Correct ${reason} and use mission resume. It tries again by itself`,
  RECONCILE_RUN: () =>
    "The task has no matching run. Reconcile the recorded attempt before continuing",
  PLAN_AGAIN: ({ reason }) =>
    `Plan a new mission. No answer can continue this one after ${reason}`,
  WORK_IN_CHAT: ({ chat, mission, run }) =>
    (chat === "HANDED_OVER"
      ? "The work is in the chat of your editor"
      : chat === "EXPIRED"
        ? `The work is in the chat of your editor, and its time there has ended. To hand it over again, use agents release --id ${run} --execute first`
        : `Hand it to the chat of your editor with agents chat --mission ${mission}`) +
    ". Squadron starts no agent for it. To give it up, answer reject, then use mission resume",
  DELIVERY_UNCHECKED: ({ phase }) =>
    `Last recorded phase: ${phase}. The current delivery could not be checked`,
  RESUME_WITHHELD: () =>
    "Policy prevents resuming the mission. Check the mission status",
  DECISION_WITHHELD: () =>
    "Policy prevents a decision. Check the mission status",
  COMPARISON_WITHHELD: () =>
    "Policy prevents the project-wide Git comparison. Use mission decide to check this task",
  PROJECT_CHANGED: () =>
    "The project is not as it was planned, so this diff cannot be accepted now. Restore it, or answer reject",
  ONLY_REJECT: ({ attempts }) =>
    `Reject and plan again. All ${attempts} attempts are used`,
  DO_NOT_REPEAT: ({ repeats, result }) =>
    `Do not repeat it unchanged. The same result came ${repeats} times (${result})`,
  PROTECTED_PATH: () =>
    "Do not repeat it unchanged. The agent touched a protected file",
  READ_FINDINGS: ({ findings, run }) =>
    `Read the ${findings} recorded findings first, with agents findings --id ${run}`,
};
const list = (names: readonly string[]) =>
  names.length > 5
    ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`
    : names.join(", ");
const minutes = (from: string, to: string) =>
  Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60000));

function cardText(card: Card, now: string) {
  const where = [card.mission ?? "Agent calls", list(card.tasks)]
    .filter(Boolean)
    .join(", ");
  const title =
    card.advice?.code === "RECONCILE_RUN"
      ? "needs a matching run record"
      : card.advice?.code === "WORK_IN_CHAT"
        ? "waits for your work in an editor chat"
        : titles[card.kind];
  return [
    `${where}: ${title}`,
    `  Reason        ${card.reason}`,
    ...(card.kind === "RETRY" && isHandoverState(card.proof.handover)
      ? [`  Chat record   ${card.proof.handover}`]
      : []),
    ...(card.reason === "LOGIN_LEAKED" ||
    card.advice?.facts.reason === "LOGIN_LEAKED"
      ? [
          "  Safety        Replace the exposed login at its provider before renewing consent. Check agents usage for unsettled cost.",
        ]
      : []),
    `  Since         ${card.since ? `${card.since}, ${minutes(card.since, now)} min ago` : "not recorded"}`,
    `  Stopped too   ${list(card.stops) || "no other task"}`,
    `  Goes on       ${card.goesOnWithheld ? "start eligibility was not assessed" : list(card.goesOn) || "nothing in this mission"}`,
    ...(card.answered !== null && card.advice?.code !== "RESUME"
      ? [`  Answered      ${card.answered}`]
      : []),
    ...(card.resumeWithheld && card.advice?.code !== "RESUME_WITHHELD"
      ? ["  Resume        withheld by policy"]
      : []),
    ...(card.answers.length
      ? [`  You can       ${card.answers.join(", ")}`]
      : []),
    ...(card.answered === null && card.answers.length
      ? [
          `  Answer        ${times[card.when]}${card.after ? `. At work: ${card.after}` : ""}`,
        ]
      : []),
    ...(card.advice
      ? [`  Suggestion    ${advice[card.advice.code](card.advice.facts)}`]
      : []),
    `  See it        ${card.next}`,
  ].map(escaped);
}

// The same cards as --json, for a person.
export function inboxText(inbox: Inbox) {
  const { cards, more, hidden, unread, moving } = inbox;
  return [
    cards.length
      ? `Waiting for you: ${cards.length + more}`
      : "Nothing that this list could read waits for you.",
    ...cards.flatMap((card) => ["", ...cardText(card, inbox.observedAt)]),
    ...(more ? ["", `${more} more are not shown.`] : []),
    ...(hidden
      ? ["", `${hidden} missions are withheld by the policy or a restriction.`]
      : []),
    ...(unread.length
      ? ["", `Could not be read: ${unread.map(escaped).join(", ")}`]
      : []),
    ...(moving
      ? [
          "",
          "The project changed during this reading, so a card can already be out of date. Your answer is checked again when you give it.",
        ]
      : []),
    ...(cards.length
      ? ["", "A suggestion comes from fixed rules. Nothing was decided."]
      : []),
  ].join("\n");
}
