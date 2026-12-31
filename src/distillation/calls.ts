import type { Failure } from "../adapters/runner/programs.js";
import { isGuided } from "../domain/chat.js";
import {
  type CostBasis,
  decisionPath,
  leakedLogin,
  openRun,
} from "../domain/execution.js";
import type { About, Fact } from "../domain/distillation.js";
import { formed } from "../domain/names.js";
import type { Data, Entry } from "../domain/record.js";
import type { Graph } from "../graph/index.js";
import {
  aboutTask,
  amount,
  began,
  instant,
  keysOf,
  oneOf,
  specOf,
  taskName,
  type Context,
  type Draft,
  type Family,
} from "./family.js";
import { reasonOf } from "./reasons.js";

const running = ["RESERVED", "DISPATCHED"];
const ended = ["REVIEW_REQUIRED", "REJECTED", "FAILED", "INCONCLUSIVE"];
const providerFailures = keysOf<Failure>({
  QUOTA: true,
  UNAVAILABLE: true,
  AUTH: true,
  WORK: true,
  UNKNOWN: true,
});
const costBases = keysOf<CostBasis>({
  MEASURED: true,
  DECLARED: true,
  NOT_STARTED: true,
  UNKNOWN: true,
  NOT_METERED: true,
});
const taskPath = ({ mission }: Context, task: unknown) =>
  "missions/" + mission + "/tasks/" + String(task) + ".yaml";
// The first version of the task that this call moved to another end.
function taskAfter({ history }: Context, path: string, run: Data) {
  return history.events.find(
    (e) =>
      e.spec.path === path &&
      specOf(e).run === run.run &&
      specOf(e).attemptId === run.attemptId &&
      ["BLOCKED", "RETRYING", "REVIEWING", "IMPLEMENTED"].includes(
        specOf(e).state,
      ),
  );
}
// The attempt has its number before the call exists, and it never changes.
const attemptOf = ({ history }: Context, path: string, attemptId: unknown) => {
  const first = history.events.find(
    (e) => e.spec.path === path && specOf(e).attemptId === attemptId,
  );
  return first && specOf(first).attempt;
};
// Whether the call of this task version already has its own line.
export function toldByRun({ history, mission }: Context, task: Data) {
  const run = history.records.get(
    "operations/agent-runs/" + task.run + ".yaml",
  )?.spec;
  return (
    run?.mission === mission &&
    run.attemptId === task.attemptId &&
    ended.includes(run.status) &&
    run.status !== "REVIEW_REQUIRED"
  );
}

export const run: Family = {
  id: "run",
  kind: "ToolResult",
  path: "operations/agent-runs/{item}.yaml",
  lines: {
    RUN_OPEN: ["uncertain", true],
    CHAT_RUN_OPEN: ["open", true],
    COST_UNKNOWN: ["uncertain", true],
    // The renewal of a login is not in the journal, so it never looks solved.
    LOGIN_EXPOSED: ["failures", true],
    RUN_FAILED: ["failures", false],
  },
  read(versions, context) {
    const last = versions.at(-1)!;
    const spec = specOf(last);
    const inspection = spec.mission !== context.mission;
    const path = taskPath(context, spec.task);
    const task = inspection ? undefined : taskAfter(context, path, spec);
    const now = inspection
      ? undefined
      : context.history.records.get(path)?.spec.state;
    const about: About = inspection
      ? {
          ...(spec.inspects.task ? { task: taskName(spec.inspects.task) } : {}),
          run: formed(spec.run, "name"),
        }
      : aboutTask({
          ...{ task: spec.task, leg: spec.leg, run: spec.run },
          attempt: attemptOf(context, path, spec.attemptId),
        });
    const purpose: Record<string, Fact> = inspection
      ? { purpose: "INSPECTION" }
      : {};
    const reason = reasonOf(spec.reason, context.named);
    const drafts: Draft[] = [];
    const done = ended.includes(spec.status);
    // Nobody will ever know the cost of a chat, so only its time is shown.
    if (isGuided(spec)) {
      if (!done)
        drafts.push({
          code: "CHAT_RUN_OPEN",
          about,
          facts: { expiresAt: instant(spec.expiresAt) },
          source: last,
          origin: versions[0],
        });
    } else if (openRun(spec))
      drafts.push({
        code: done ? "COST_UNKNOWN" : "RUN_OPEN",
        about,
        facts: {
          status: oneOf([...running, ...ended], spec.status),
          ...(done ? reason : {}),
          reservedMicroUsd: amount(spec.reservedMicroUsd),
          ...purpose,
        },
        source: last,
        origin: done
          ? began(versions, (s) => ended.includes(s.status) && openRun(s))
          : versions[0],
      });
    if (leakedLogin(spec))
      drafts.push({
        code: "LOGIN_EXPOSED",
        about,
        facts: { resolution: "NOT_RECORDED_HERE", ...purpose },
        source: last,
        origin: began(versions, leakedLogin),
      });
    if (done && spec.status !== "REVIEW_REQUIRED") {
      const after = task && reasonOf(specOf(task).reason, context.named).reason;
      drafts.push({
        code: "RUN_FAILED",
        about,
        facts: {
          status: spec.status,
          ...reason,
          failure: oneOf(providerFailures, spec.failure),
          // The task can stop for another reason, such as no provider left.
          ...(after && after !== reason.reason ? { task: after } : {}),
          costBasis: oneOf(costBases, spec.costBasis),
          costMicroUsd: amount(spec.costMicroUsd),
          filesChanged: amount(spec.filesChanged),
          ...(inspection
            ? purpose
            : {
                later: now === "COMPLETED" || now === "BLOCKED" ? now : "OPEN",
              }),
        },
        source: last,
        origin: began(versions, (s) => s.status === spec.status),
        also: task ? [task] : [],
      });
    }
    const known = [...running, ...ended];
    const unknown = versions.filter((e) => !known.includes(specOf(e).status));
    return { drafts, unknown };
  },
};

// The operator's answer that this version of a task rests on.
export const answerOf = ({ history }: Context, task: Data) =>
  task.decision
    ? history.records.get(decisionPath(String(task.decision)))?.spec
    : undefined;

const codes: Record<string, Record<string, string>> = {
  DIFF: {
    accept: "DIFF_ACCEPTED",
    reject: "DIFF_REJECTED",
    retry: "DIFF_RETRY_ASKED",
  },
  RETRY: { reject: "RETRY_ANSWERED", retry: "RETRY_ANSWERED" },
};
// Only what the list itself has. An answer named "constructor" is not in it.
const listed = <T>(list: Record<string, T> | undefined, key: unknown) =>
  list && Object.hasOwn(list, String(key)) ? list[String(key)] : undefined;

export const answer: Family = {
  id: "answer",
  kind: "Operation",
  path: "operations/decisions/{item}.yaml",
  lines: {
    DIFF_ACCEPTED: ["results", false],
    DIFF_REJECTED: ["results", false],
    DIFF_RETRY_ASKED: ["results", false],
    QUESTION_ANSWERED: ["decisions", false],
    RETRY_ANSWERED: ["decisions", false],
  },
  read(versions, context) {
    const last = versions.at(-1)!;
    const spec = specOf(last);
    const { records, events } = context.history;
    const plan = records.get("missions/" + context.mission + "/dag.yaml")?.spec;
    const task = (plan as Graph | undefined)?.tasks.find(
      (t) => t.id === spec.task,
    );
    const label = listed(task?.decide?.options, spec.answer);
    const code =
      spec.kind === "QUESTION"
        ? (label !== undefined || spec.answer === "reject") &&
          "QUESTION_ANSWERED"
        : listed(listed(codes, spec.kind), spec.answer);
    if (!code) return { drafts: [], unknown: [last] };
    const path = taskPath(context, spec.task);
    const used: Entry | undefined = events.find(
      (e) => e.spec.path === path && specOf(e).decision === spec.subject,
    );
    return {
      drafts: [
        {
          code,
          about: aboutTask({
            ...spec,
            attempt: attemptOf(context, path, spec.attemptId),
          }),
          facts: {
            ...(spec.kind === "DIFF"
              ? {
                  diffDigest: formed(spec.diffDigest, "digest"),
                  files: spec.changedPaths?.length ?? 0,
                }
              : { answer: formed(spec.answer, "option") }),
            // An answer starts nothing. The next resume applies it.
            applied: !!used,
          },
          text:
            spec.kind === "QUESTION"
              ? {
                  field: label === undefined ? "question" : "answer: question",
                  value: [label, task?.decide?.question]
                    .filter((part) => part !== undefined)
                    .join(": "),
                }
              : spec.kind === "DIFF" && spec.answer !== "accept" && spec.reason
                ? { field: "reason", value: spec.reason }
                : { field: "acceptance", value: task?.acceptance },
          source: last,
          also: used ? [used] : [],
        },
      ],
    };
  },
};
