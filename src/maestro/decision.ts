import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
} from "../domain/confirmation.js";
import {
  blocksWork,
  chatStanding,
  chatWork,
  guidedNotice,
  handovers,
  isChatTask,
  isGuided,
} from "../domain/chat.js";
import {
  continuityView,
  exposureRecorded,
  hasBlockedTask,
} from "../domain/continuity.js";
import { answerReason } from "./answer-reason.js";
import { decisionScreen } from "./decision-screen.js";
import {
  attemptsLeft,
  decisionPath,
  leakedLogin,
  matchesTaskRun,
  lessonsReceived,
  summaryReceived,
  runPath,
  subjectDigest,
  attemptMissing,
  type AgentSupport,
  type Hold,
  type Subject,
} from "../domain/execution.js";
import type { MissionJournal, ProjectView } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import type { ProjectState } from "../discovery/index.js";
import { audit, decide, enforce, sharePolicy } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { missionRegistry, requireSource, SourceDenied } from "./source.js";
import { digest } from "../policies/files.js";
import { advanceSignal } from "./pause.js";
import { reviewLoops } from "./review-loop.js";

type Records = ReadonlyMap<string, Entry>;

// What one held task waits for. An empty list of answers means that something
// else has to happen first, and `reason` says what.
export interface Pending {
  hold: Hold;
  reason: string;
  run: string | null;
  subject: Subject;
  answers: string[];
  // What an earlier build asked about this attempt of a chat task. It can be
  // rejected there, and that answer stays valid here.
  earlier?: Subject[];
}

export function pending(
  records: Records,
  mission: string,
  id: string,
): Pending | null {
  const get = (key: string) =>
    records.get("missions/" + mission + "/" + key + ".yaml")?.spec;
  const recorded = get("tasks/" + id);
  // A later refusal of the same attempt. See MissionSession.holdAgain().
  const later = records.get("operations/budgets/" + mission + ".yaml")?.spec
    .holds?.[id];
  const missing = !!recorded && attemptMissing(recorded);
  const planned = (get("dag") as Graph | undefined)?.tasks.find(
    (t) => t.id === id,
  );
  // An earlier build held it for another reason. Only the chat can go on.
  const chat =
    recorded?.state === "ASSIGNED" && !!planned && isChatTask(planned);
  const task = missing
    ? { ...recorded, hold: "DECIDE", reason: "ATTEMPT_MISSING" }
    : chat
      ? { ...recorded, hold: "CHAT", reason: chatWork }
      : recorded?.state === "ASSIGNED" &&
          later?.attemptId === recorded.attemptId
        ? { ...recorded, hold: later.hold, reason: later.reason }
        : recorded;
  const plan = get("mission");
  const loop = get("loop");
  if (!task?.hold || !plan || !loop) return null;
  const spec = task.run ? records.get(runPath(task.run))?.spec : undefined;
  const on = (
    kind: Subject["kind"],
    content: string,
    answers: string[],
    reason = String(task.reason),
  ): Pending => ({
    hold: task.hold,
    reason,
    // Only an observed execution can supply a run. A returned editor
    // handover supplies its own validated reference in returned().
    run:
      missing || task.state === "READY" || task.state === "ASSIGNED"
        ? null
        : (task.run ?? null),
    subject: {
      ...{ kind, mission, task: id, attemptId: task.attemptId ?? null },
      ...{ revision: plan.revision, fingerprint: plan.fingerprint },
      ...{ lockDigest: String(get("locks")?.digest), content },
    },
    answers,
  });
  const hash = (value: unknown) => digest(JSON.stringify(value));
  // Drop both the invalid reference and the handover permission. Neither
  // metadata about another run nor a new editor handover is safe here.
  const missingRun = (): Pending => ({
    ...on("RETRY", hash(null), [], "RUN_MISSING"),
    hold: "DECIDE",
    run: null,
  });
  // The attempt index finds a handover, but the ledger loads a run by path.
  // A missing or inconsistent binding cannot offer a review of another run.
  const matchesAttempt = (run: Data) =>
    matchesTaskRun(records, mission, id, task.attemptId, run);
  const reviewable = (run: Data) =>
    run.status === "REVIEW_REQUIRED" &&
    typeof run.diffDigest === "string" &&
    run.diffDigest.length > 0;
  if (task.state === "READY") {
    const { decide } = planned!;
    const options = Object.keys(decide?.options ?? {});
    return on("QUESTION", hash(decide ?? null), [...options, "reject"]);
  }
  if (missing) return on("RETRY", hash(null), []);
  // Refused before its reservation. A resume tries again by itself.
  if (task.state === "ASSIGNED") {
    const waits = on("RETRY", hash(task.reason), ["reject"]);
    if (!chat) return waits;
    // It writes its reason in the task, or beside it when the task was held.
    const asked = later?.attemptId === recorded.attemptId ? [later.reason] : [];
    const earlier = [recorded.reason, ...asked].map((reason) => ({
      ...waits.subject,
      content: hash(reason),
    }));
    const runs = handovers(records, task.attemptId);
    const last = runs.at(-1);
    // The writer numbers copies from one and closes each before the next.
    // A tie must never let iteration order select a reservation.
    if (
      runs.some(
        (run, index) =>
          run.handover !== index + 1 ||
          !matchesAttempt(run) ||
          (run !== last && run.status === "RESERVED"),
      ) ||
      (task.run != null && task.run !== last?.run)
    )
      return missingRun();
    if (last?.status !== "REVIEW_REQUIRED") return { ...waits, earlier };
    if (!reviewable(last)) return missingRun();
    return { ...returned(on, last), earlier };
  }
  if (!spec || spec.run !== task.run || !matchesAttempt(spec))
    return missingRun();
  // An older writer could leave a retry decision on a compromised attempt.
  // No answer can reopen it, even after cost settlement or new consent.
  if (leakedLogin(spec))
    return on("RETRY", hash([spec.run, "LOGIN_LEAKED"]), [], "LOGIN_LEAKED");
  if (task.hold === "REVIEW") {
    if (isGuided(spec) || (planned && isChatTask(planned))) {
      if (!isGuided(spec) || !reviewable(spec)) return missingRun();
      return returned(on, spec);
    }
    const again = attemptsLeft(task, loop);
    const answers = ["accept", "reject", ...(again ? ["retry"] : [])];
    return on("DIFF", spec.diffDigest ?? digest(""), answers);
  }
  const { run, status, reason, costBasis, costMicroUsd } = spec;
  const content = hash([run, status, reason, costBasis, costMicroUsd]);
  if (blocksWork(spec)) return on("RETRY", content, [], "SETTLE_COST_FIRST");
  const again = attemptsLeft(task, loop);
  return on("RETRY", content, [...(again ? ["retry"] : []), "reject"]);
}

// Verification drops the hold, but an interrupted stop still needs attention.
export const exposureStop = (waits: Pending | null, task?: Data) =>
  (!!waits?.run && waits.reason === "LOGIN_LEAKED") ||
  (task?.state === "VERIFYING" && task.reason === "LOGIN_LEAKED");

// The work of a chat before and after the mission takes it in. Both give the same
// subject, so the answer stays valid. A second attempt needs a new mission.
const returned = (
  on: (kind: "DIFF", content: string, answers: string[]) => Pending,
  { run, reason, diffDigest }: Data,
): Pending => ({
  ...on("DIFF", String(diffDigest), ["accept", "reject"]),
  ...{ hold: "REVIEW", run: String(run), reason: String(reason) },
});

// The recorded answer to exactly this subject. Silence is never an answer.
export function answerTo(
  records: Records,
  waits: Pending,
): { subject: string; answer: string } | null {
  const subject = subjectDigest(waits.subject);
  const record = records.get(decisionPath(subject));
  const { spec } = record ?? {};
  return record?.kind === "Operation" &&
    spec?.subject === subject &&
    spec.reviewer === "OPERATOR" &&
    waits.answers.includes(spec.answer)
    ? { subject, answer: String(spec.answer) }
    : givenUp(records, waits);
}
function givenUp(
  records: Records,
  { earlier = [] }: Pending,
): ReturnType<typeof answerTo> {
  for (const subject of earlier) {
    const wait = { hold: "DECIDE", reason: "", run: null, subject } as const;
    const found = answerTo(records, { ...wait, answers: ["reject"] });
    if (found) return found;
  }
  return null;
}

export function fromChat(records: Records, { subject, run }: Pending) {
  if (subject.kind !== "DIFF" || !run) return false;
  const spec = records.get(runPath(run))?.spec;
  return !!spec && isGuided(spec);
}

// The live inbox sees the writer. A historical summary only knows the
// recorded mission state. Both use the answer to this exact subject.
export function asked(
  records: Records,
  waits: Pending,
  {
    running,
    replaced,
    resumeRefused,
  }: {
    running: boolean;
    replaced: boolean;
    resumeRefused: boolean;
  },
) {
  const { mission } = waits.subject;
  const state = records.get("missions/" + mission + "/mission.yaml")?.spec
    .state;
  if (
    !state ||
    replaced ||
    ["FINISHED", "BLOCKED", "CANCELLED"].includes(state)
  )
    return null;
  const recorded = answerTo(records, waits);
  // The answer remains recorded. Do not suggest an action the same journal
  // already refuses, or turn that refusal into a second request for an answer.
  if (recorded && !running && resumeRefused) return null;
  if (recorded)
    return {
      action: running ? ("APPLY" as const) : ("RESUME" as const),
      ...recorded,
    };
  return {
    action: waits.answers.length ? ("ANSWER" as const) : ("WAIT" as const),
    answer: null,
  };
}

// How far the hand-over to the chat is now. It uses the clock, so it is only
// shown and never part of the subject of an answer.
export function chatNow(records: Records, { hold, subject }: Pending) {
  const { attemptId } = subject;
  return hold === "CHAT" && attemptId
    ? { chat: chatStanding(handovers(records, attemptId).at(-1)) }
    : {};
}

export function waiting(records: Records, mission: string, graph: Graph) {
  return graph.tasks.flatMap(({ id }) => {
    const waits = pending(records, mission, id);
    if (!waits) return [];
    const { hold, reason, run, answers, subject } = waits;
    return [
      { task: id, hold, reason, run, answers, digest: subjectDigest(subject) },
    ];
  });
}

// Advisory only. Admission still checks the live grants and the checkpoint.
export function previewPermitted(
  db: ProjectView,
  mission: string,
  task: string,
) {
  return (
    decide(db, "mission.resume", mission, { mission, task }).decision ===
    "ALLOW"
  );
}

export function resumePermitted(db: ProjectView, mission: string) {
  return sharePolicy(
    db,
    () =>
      ["mission.resume", "docs.read", "inventory"].every(
        (action) =>
          decide(db, action, mission, { mission }).decision === "ALLOW",
      ) &&
      decide(db, "git.read", "repository", { mission }).decision === "ALLOW",
  );
}

// Whether the project differs from the plan of this mission.
export function projectMoved(
  db: MissionJournal,
  mission: string,
  expected?: ReturnType<typeof requireSource>,
) {
  return differsFromPlan(
    db,
    mission,
    missionRegistry(db, mission, expected).current,
  );
}

export function differsFromPlan(
  db: MissionJournal,
  mission: string,
  current: ProjectState,
) {
  const plan = db.records.get("missions/" + mission + "/mission.yaml")!.spec;
  return (
    current.revision !== plan.revision ||
    current.fingerprint !== plan.fingerprint
  );
}

const blocked = (reason: string, details: Data = {}) => ({
  version: 1,
  status: "BLOCKED",
  reason,
  ...details,
});

// `run` is the record of the run whose diff was answered.
function decisionRecord(
  db: MissionJournal,
  waits: Pending,
  answer: string,
  run: Data | undefined,
  reason: string | undefined,
) {
  const subject = subjectDigest(waits.subject);
  return db.change(
    decisionPath(subject),
    "Operation",
    "decision-on-" + subject.slice(0, 16),
    {
      steps: ["Operator answer. It starts and applies nothing."],
      status: "RECORDED",
      ...waits.subject,
      run: waits.run,
      ...(waits.subject.kind === "DIFF"
        ? {
            diffDigest: run?.diffDigest ?? null,
            changedPaths: run?.changedPaths ?? [],
          }
        : {}),
      subject,
      answer,
      ...(reason ? { reason } : {}),
      reviewer: "OPERATOR",
      ...typedInTerminal,
      formalApproval: false,
    },
    "OPERATOR_DECISION_RECORDED",
  );
}

// Records one answer for one exact subject. It starts nothing, applies nothing
// and is not an independent approval. Without a confirmation of this screen it
// records nothing.
export function decideTask(
  db: MissionJournal,
  mission: string,
  task: string,
  options: {
    answer?: string;
    reason?: string;
    digest?: string;
    execute: boolean;
    command?: string;
    confirmation?: Confirmation;
  },
  agents: AgentSupport,
) {
  const verdict = enforce(db, "mission.resume", mission, { mission, task });
  const waits = pending(db.records, mission, task);
  if (!waits) return blocked("NOT_AWAITING_DECISION");
  const subject = subjectDigest(waits.subject);
  const { kind, content } = waits.subject;
  const spec = waits.run ? agents.book.find(waits.run) : undefined;
  const dag = db.records.get("missions/" + mission + "/dag.yaml")!
    .spec as Graph;
  // An agent that changed nothing left no file to compare.
  const shows = kind === "DIFF" || !!spec?.protectedPaths;
  const stored =
    shows && spec?.diffDigest
      ? agents.tasks.diff(
          waits.run!,
          kind === "DIFF" ? content : spec.diffDigest,
        )
      : null;
  const lessons = spec && lessonsReceived(spec);
  const summary = spec && summaryReceived(spec);
  const given =
    options.reason === undefined
      ? undefined
      : answerReason(
          options.reason,
          {
            ...{ kind, answer: options.answer, mission, task },
            attempt: Number(
              db.records.get("missions/" + mission + "/tasks/" + task + ".yaml")
                ?.spec.attempt,
            ),
          },
          dag,
          agents,
        );
  const reason = given && "text" in given ? given : undefined;
  const before = answerTo(db.records, waits);
  // Measured now. The diff was made from the revision of the plan.
  const guided = kind === "DIFF" && spec && isGuided(spec);
  let moved: boolean | null = false;
  if (guided) {
    try {
      moved = projectMoved(db, mission, verdict);
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      moved = null;
    }
  }
  // A rejection needs the recorded subject, not permission to compare Git.
  const answers =
    moved === false
      ? waits.answers
      : waits.answers.filter((a) => a !== "accept");
  const loop = reviewLoops(db.records, mission).find((l) => l.task === task);
  // Recording an answer does not make a blocked mission resumable.
  const stopAdvice = exposureRecorded(db.records, mission)
    ? "Replace the exposed login at its provider. Review mission status and reconcile unsettled costs before starting new work."
    : hasBlockedTask(db.records, mission)
      ? "Review the blocker in mission status and reconcile outstanding work before starting a new mission ID."
      : continuityView(db)(mission).resumeRefusal === "CHECKPOINT"
        ? "Check mission status and reconcile the checkpoint before continuing."
        : null;
  const mayResume = resumePermitted(db, mission);
  const resumeDenied =
    "Policy prevents resuming the mission. Check mission status --mission " +
    mission;
  const view = {
    ...{ mission, task, kind, hold: waits.hold, holdReason: waits.reason },
    ...(loop ? { loop } : {}),
    ...{ digest: subject, answers, run: waits.run },
    ...(exposureStop(waits)
      ? {
          next: "Replace the exposed login at its provider. Check agents usage for unsettled cost and mission status for recovery. New consent cannot reopen this attempt.",
        }
      : {}),
    ...(waits.reason.startsWith("INPUT_IMPORTED:")
      ? {
          next: "The diff was accepted before an import. Reject this task and repeat the work in a new mission",
        }
      : {}),
    ...(waits.reason === "RUN_MISSING"
      ? { next: "Reconcile the recorded attempt before deciding this task." }
      : {}),
    ...(waits.reason === "ATTEMPT_MISSING"
      ? {
          next: "The record of this task names no attempt, so it cannot be decided or resumed. Repeat the work in a new mission",
        }
      : {}),
    ...(waits.hold === "CHAT"
      ? {
          ...chatNow(db.records, waits),
          next: !mayResume
            ? (before
                ? "This task was given up. "
                : "You can still answer reject. ") + resumeDenied
            : stopAdvice
              ? (before
                  ? "This task was given up. "
                  : "You can still answer reject. ") + stopAdvice
              : before
                ? `This task was given up. Its mission needs mission resume --mission ${mission}`
                : `This task waits for an editor chat. Hand it over with agents chat --mission ${mission}, or answer reject to give it up. After a reject the mission needs mission resume`,
        }
      : {}),
    ...(guided
      ? {
          notice: guidedNotice,
          returnedLate: spec.returnedLate,
          projectChanged: moved,
          clientFiles: spec.clientFiles,
          ...(moved === null
            ? {
                next: "The comparison is unavailable. You can still reject this change.",
              }
            : moved
              ? {
                  next: "The project is not as it was planned. Restore it to accept this diff, or answer reject",
                }
              : {}),
        }
      : {}),
    question: dag.tasks.find((t) => t.id === task)?.decide ?? null,
    ...(kind === "DIFF"
      ? {
          diffDigest: spec?.diffDigest ?? null,
          diff: stored?.file ?? null,
          // Names chosen by the agent. Treat them as untrusted data.
          changedPaths: spec?.changedPaths ?? [],
          // Accepted earlier. This diff does not repeat them.
          ...(spec?.inputs ? { startsFrom: spec.inputs } : {}),
        }
      : {}),
    // What the run received, by digest. lesson list has the text.
    ...(lessons ? { lessons } : {}),
    ...(summary ? { summary } : {}),
    ...(reason ? { answerReason: reason } : {}),
    // Refused for good. The operator can still read what the agent wrote.
    ...(kind === "RETRY" && spec?.protectedPaths
      ? {
          protectedPaths: spec.protectedPaths,
          diff: stored?.file ?? null,
        }
      : {}),
    // The run left no diff and no copy to read.
    ...(spec?.copyRemoved ? { copyRemoved: spec.copyRemoved } : {}),
    heldTasks: dag.tasks
      .filter((t) => t.depends.includes(task))
      .map((t) => t.id),
    reviewer: "OPERATOR",
    formalApproval: false,
    applied: false,
  };
  const writer = db.writerStatus();
  db.current();
  const active = decide(
    { root: db.root, records: db.records },
    "mission.resume",
    mission,
    { mission, task },
  );
  if (
    active.decision !== "ALLOW" ||
    active.project !== verdict.project ||
    active.policyHash !== verdict.policyHash
  )
    return blocked("POLICY_CHANGED");
  if (guided && moved === false) {
    try {
      requireSource(db, { mission }, active);
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      return blocked("NOT_ALLOWED");
    }
  }
  if (
    db.records.get("missions/" + mission + "/mission.yaml")?.spec.state !==
      "SUSPENDED" ||
    (writer && writer.expires > Date.now())
  )
    return blocked("MISSION_RUNNING", view);
  if (given && "refused" in given)
    return blocked(given.refused, { ...view, next: given.next });
  if (!options.execute) return { version: 1, status: "PREVIEW", ...view };
  if (options.digest !== undefined && options.digest !== subject)
    return blocked("STALE_OR_WRONG_DIGEST", view);
  if (!options.answer || !waits.answers.includes(options.answer))
    return blocked("ANSWER_NOT_OFFERED", view);
  if (before && before.subject !== subject)
    return before.answer === options.answer
      ? { version: 1, status: "UNCHANGED", answer: before.answer, ...view }
      : blocked("ALREADY_DECIDED", { answer: before.answer, ...view });
  const path = decisionPath(subject);
  const prior = db.records.get(path)?.spec;
  if (prior)
    return prior.subject === subject &&
      prior.answer === options.answer &&
      (!reason || prior.reason === reason.text)
      ? { version: 1, status: "UNCHANGED", answer: prior.answer, ...view }
      : blocked("ALREADY_DECIDED", { answer: prior.answer, ...view });
  if (options.answer === "accept" && moved === null)
    return blocked("NOT_ALLOWED", view);
  if (options.answer === "accept" && spec?.diffDigest && !stored)
    return blocked("DIFF_UNAVAILABLE_OR_CHANGED", view);
  if (options.answer === "accept" && moved)
    return blocked("PROJECT_CHANGED", view);
  const { command = "mission decide", answer, confirmation } = options;
  const screen = decisionScreen(command, view, answer, stored?.bytes ?? null);
  const open = unconfirmed(screen, confirmation);
  if (open) return open;
  db.current();
  const current = enforce(
    { root: db.root, records: db.records },
    "mission.resume",
    mission,
    { mission, task },
  );
  if (
    current.project !== verdict.project ||
    current.policyHash !== verdict.policyHash
  )
    return blocked("POLICY_CHANGED");
  if (guided && answer === "accept") {
    try {
      requireSource(db, { mission }, current);
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      return blocked("NOT_ALLOWED");
    }
  }
  db.commit([
    audit(db, current),
    decisionRecord(db, waits, options.answer, spec, reason?.text),
  ]);
  return {
    version: 1,
    status: "RECORDED",
    answer: options.answer,
    ...view,
    // A change of the project makes every later resume refuse.
    next: !mayResume
      ? resumeDenied
      : (stopAdvice ??
        (advanceSignal(db.root, mission).waiting()
          ? "The open mission advance reads this answer by itself. If it has ended, use "
          : "") +
          "mission resume --mission " +
          mission +
          ". Change the project or apply a diff only after the mission finishes"),
  };
}

// Shortcut for a diff: names the run and its exact diff instead of the subject.
export function reviewRun(
  db: MissionJournal,
  run: string,
  options: {
    decision?: string;
    reason?: string;
    digest?: string;
    execute: boolean;
    confirmation?: Confirmation;
  },
  agents: AgentSupport,
) {
  const spec = agents.book.find(run);
  if (!spec?.mission || !spec.task) return blocked("NOT_A_MISSION_RUN");
  const waits = pending(db.records, spec.mission, spec.task);
  if (waits?.run !== run || waits.subject.kind !== "DIFF")
    return blocked("NOT_AWAITING_REVIEW");
  if (
    options.execute &&
    options.digest !== undefined &&
    options.digest !== waits.subject.content
  )
    return blocked("STALE_OR_WRONG_DIGEST", { run });
  const { decision: answer, reason, execute, confirmation } = options;
  const digest = subjectDigest(waits.subject);
  return decideTask(
    db,
    spec.mission,
    spec.task,
    {
      ...{ answer, reason, digest, execute, confirmation },
      command: "agents review",
    },
    agents,
  );
}
