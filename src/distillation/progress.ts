import { formed, itemName, optionName } from "../domain/names.js";
import type { Data, Entry } from "../domain/record.js";
import type { Graph } from "../graph/index.js";
import { decisionPath, subjectDigest } from "../domain/execution.js";
import { asked, fromChat, pending } from "../maestro/decision.js";
import { answerOf, toldByRun } from "./calls.js";
import {
  aboutTask,
  began,
  entering,
  specOf,
  type Context,
  type Draft,
  type Family,
} from "./family.js";
import { interrupted, reasonOf, rejected, type Named } from "./reasons.js";
import { movedInventory } from "./sources.js";

// Escalation and an exhausted budget are recorded only in the checkpoint that
// the same commit publishes.
function stop(event: Entry, { together, named }: Context) {
  const own = specOf(event).reason;
  const cut = own
    ? undefined
    : together(event).find((e) => e.spec.record.kind === "Checkpoint");
  return {
    facts: reasonOf(own ?? (cut && specOf(cut).reason), named),
    also: cut ? [cut] : [],
  };
}
export const mission: Family = {
  id: "mission",
  kind: "Mission",
  path: "missions/{mission}/mission.yaml",
  lines: {
    MISSION_BLOCKED: ["open", true],
    SOURCE_MOVED: ["open", false],
    MISSION_STOPPED: ["failures", false],
  },
  read(versions, context) {
    const last = versions.at(-1)!;
    const { state } = specOf(last);
    const drafts: Draft[] = entering(versions, "BLOCKED", "SUSPENDED")
      // An ordinary pause or wait is no failure. The header shows it.
      .filter((e) => specOf(e).state === "BLOCKED" || specOf(e).reason)
      .map((source) => ({
        code: "MISSION_STOPPED",
        about: {},
        source,
        ...stop(source, context),
      }));
    if (state === "BLOCKED") {
      const origin = began(versions, (s) => s.state === state);
      drafts.push({
        code: "MISSION_BLOCKED",
        about: {},
        source: last,
        origin,
        ...stop(origin, context),
      });
    }
    const moved = movedInventory(context.history, context.mission);
    if (moved) {
      const now = specOf(moved);
      const plan = specOf(last);
      drafts.push({
        code: "SOURCE_MOVED",
        about: {},
        facts: {
          revision: now.revision !== plan.revision,
          files: now.fingerprint !== plan.fingerprint,
        },
        source: moved,
      });
    }
    return { drafts };
  },
};

// The version that wrote the reason still found in the version at `index`. Each
// step of an attempt copies it, and so does an attempt that ends without one.
function wrote(versions: Entry[], index: number) {
  const { reason } = specOf(versions[index]);
  while (index > 0 && specOf(versions[index - 1]).reason === reason) index--;
  return versions[index];
}
// A task that is assigned stores the rationale of its tool in the same field.
function stopReason(versions: Entry[], index: number, named: Named) {
  const { state, reason, hold } = specOf(wrote(versions, index));
  return !hold && ["ASSIGNED", "IN_PROGRESS"].includes(state)
    ? { reason: interrupted }
    : reasonOf(reason, named);
}
// A held attempt that was refused again keeps its task record. The new reason
// is in the budget, so that is where the fact comes from.
function heldAgain({ history, mission }: Context, task: Data) {
  if (task.state !== "ASSIGNED") return null;
  const path = "operations/budgets/" + mission + ".yaml";
  const versions = history.events.filter((e) => e.spec.path === path);
  const hold = (s: Data) => s.holds?.[task.task];
  const last = versions.at(-1);
  const now = last && hold(specOf(last));
  if (!now || now.attemptId !== task.attemptId) return null;
  const origin = began(
    versions,
    (s) =>
      hold(s)?.attemptId === now.attemptId && hold(s)?.reason === now.reason,
  );
  return { source: origin, origin };
}

function openTask(versions: Entry[], context: Context): Draft | null {
  const { history, mission: name, named, guidance } = context;
  const last = versions.at(-1)!;
  const spec = specOf(last);
  const base = {
    about: aboutTask(spec),
    text: { field: "acceptance", value: spec.acceptance },
    source: last,
    origin: began(versions, (s) => s.state === spec.state),
  };
  if (spec.state === "COMPLETED")
    // The accepted diff already tells it.
    return answerOf(context, spec)?.kind === "DIFF"
      ? null
      : { ...base, code: "TASK_COMPLETED", facts: {} };
  if (spec.state === "BLOCKED")
    return {
      ...base,
      code: "TASK_BLOCKED",
      facts: stopReason(versions, versions.indexOf(base.origin), named),
    };
  const plan = history.records.get("missions/" + name + "/dag.yaml")?.spec;
  const planned = (plan as Graph | undefined)?.tasks.find(
    (t) => t.id === spec.task,
  );
  const waits = pending(history.records, name, spec.task);
  if (
    waits &&
    [waits.subject, ...(waits.earlier ?? [])].some((subject) =>
      context.hiddenDecision(decisionPath(subjectDigest(subject))),
    )
  )
    return null;
  // The journal does not say whether a mission at work lost its process.
  const working = ["RUNNING", "VERIFYING"].includes(
    history.records.get("missions/" + name + "/mission.yaml")?.spec.state,
  );
  const request =
    waits &&
    asked(history.records, waits, {
      running: working,
      replaced: context.replaced,
      resumeRefused: context.resumeRefused,
    });
  if (request?.action === "RESUME") {
    // Compact lines must point to the answer, not the earlier hold. The
    // decision can refer to a previous subject of the same editor attempt.
    const path = decisionPath(request.subject);
    const source = history.events.findLast((event) => event.spec.path === path);
    const answer = formed(request.answer, "option");
    if (source && answer)
      return {
        about: base.about,
        source,
        also: [last],
        code: guidance.resumeAllowed ? "TASK_ANSWERED" : "TASK_RESUME_WITHHELD",
        facts: guidance.resumeAllowed ? { answer, next: request.action } : { answer },
      };
  }
  if (waits && (request?.action === "ANSWER" || request?.action === "WAIT")) {
    if (request.action === "WAIT")
      return {
        ...base,
        ...heldAgain(context, spec),
        code: "TASK_STOPPED",
        facts: { hold: waits.hold, ...reasonOf(waits.reason, named) },
      };
    if (!guidance.previewAllowed(spec.task))
      return {
        about: { task: base.about.task },
        source: last,
        ...heldAgain(context, spec),
        code: "TASK_DECISION_WITHHELD",
        facts: {},
      };
    // The historical summary never runs Git. Only a live preview can tell
    // whether the returned change is still eligible for acceptance.
    if (fromChat(history.records, waits))
      return {
        ...base,
        code: "TASK_CHAT_REVIEW",
        facts: { next: "mission decide" },
      };
    return {
      ...base,
      ...heldAgain(context, spec),
      code: "TASK_WAITS",
      ...(waits.subject.kind === "QUESTION" ? { asks: planned?.decide } : {}),
      facts: {
        hold: waits.hold,
        ...reasonOf(waits.reason, named),
        answers: waits.answers.map(optionName).join(", "),
      },
    };
  }
  return {
    ...base,
    code: "TASK_OPEN",
    facts: {
      state: spec.state,
      depends: (planned?.depends ?? []).map(itemName).join(", "),
    },
  };
}
export const task: Family = {
  id: "task",
  kind: "Task",
  path: "missions/{mission}/tasks/{item}.yaml",
  lines: {
    TASK_BLOCKED: ["open", true],
    TASK_WAITS: ["open", true],
    TASK_DECISION_WITHHELD: ["open", true],
    TASK_ANSWERED: ["open", true],
    TASK_RESUME_WITHHELD: ["open", true],
    TASK_STOPPED: ["open", true],
    TASK_CHAT_REVIEW: ["open", true],
    TASK_OPEN: ["open", false],
    TASK_FAILED: ["failures", false],
    TASK_COMPLETED: ["results", false],
  },
  read(versions, context) {
    const { state } = specOf(versions.at(-1)!);
    const later = ["COMPLETED", "BLOCKED"].includes(state) ? state : "OPEN";
    const drafts = entering(versions, "BLOCKED", "RETRYING").flatMap(
      (source): Draft[] => {
        const spec = specOf(source);
        const why = reasonOf(spec.reason, context.named);
        // A pause sends an attempt back without a reason of its own, and an
        // answer of the operator is no failure of the task.
        const copied = wrote(versions, versions.indexOf(source)) !== source;
        return copied || why.reason === rejected || toldByRun(context, spec)
          ? []
          : [
              {
                code: "TASK_FAILED",
                about: aboutTask(spec),
                facts: { ...why, state: spec.state, later },
                source,
              },
            ];
      },
    );
    const now = openTask(versions, context);
    return { drafts: now ? [now, ...drafts] : drafts };
  },
};
