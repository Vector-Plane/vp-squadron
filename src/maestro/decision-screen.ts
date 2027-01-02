import type { Screen } from "../domain/confirmation.js";
import type { Data } from "../domain/record.js";

const missing = "The kept diff is missing or changed, so it cannot be shown.";

// What the operator has to see before one answer. `view` is the preview of the
// decision and `diff` the exact bytes of the agent, if there are any.
export function decisionScreen(
  command: string,
  view: Data,
  answer: string,
  diff: Buffer | null,
): Screen {
  const {
    question,
    changedPaths = [],
    heldTasks,
    startsFrom = [],
    loop,
  } = view;
  const { diffDigest = null, protectedPaths = [] } = view;
  const lines = (title: string, names: string[]) =>
    names.length ? [{ title, text: names.map(quoted).join("\n") }] : [];
  const asked = view.kind === "QUESTION" && question;
  return {
    command,
    subject: view.digest,
    answer,
    facts: {
      mission: view.mission,
      task: view.task,
      "waits for": view.kind + ", " + view.holdReason,
      ...(view.run ? { run: view.run } : {}),
      ...(diffDigest ? { "diff digest": diffDigest } : {}),
      ...(asked
        ? {
            question: question.question,
            "answer means": question.options[answer] ?? "End this task",
          }
        : {}),
      ...(loop
        ? { repeats: `${loop.repeats} times, ${loop.kind}. ${loop.nextAction}` }
        : {}),
      ...(view.notice ? { "how it was made": view.notice } : {}),
      ...(view.returnedLate ? { returned: "After its time had ended" } : {}),
      ...(view.projectChanged === null
        ? { project: "Comparison unavailable. Only reject is possible" }
        : view.projectChanged
          ? { project: "Changed since the plan. Only reject is possible" }
          : {}),
      ...(view.copyRemoved
        ? { "kept copy": "None left to read, " + view.copyRemoved }
        : {}),
      ...(view.answerReason
        ? {
            "your reason": view.answerReason.text,
            "who reads it": view.answerReason.nextAttempt
              ? "You, the next session and the agent of the next attempt and of every later one of this task"
              : view.answerReason.noRoom
                ? "You and the next session. No agent, because your constraints and earlier reasons leave no room for it"
                : "You and the next session. No agent",
          }
        : {}),
      "waiting tasks": heldTasks.join(", ") || "none",
      effect: "Records your answer. Nothing is started or applied",
    },
    texts: [
      ...lines("Accepted earlier, not repeated below", startsFrom.map(run)),
      ...lines("Protected files that the agent changed", protectedPaths),
      ...lines("Changed files", changedPaths),
      ...(view.kind === "DIFF" || protectedPaths.length
        ? [
            {
              title: "The whole diff",
              text:
                diff ??
                (view.kind === "DIFF" && !diffDigest
                  ? "The agent changed nothing."
                  : missing),
            },
          ]
        : []),
    ],
  };
}
const run = (input: Data) => input.run + " " + input.diffDigest;
// One name per line, even if the agent put a line break in it.
const quoted = (name: string) => JSON.stringify(name).slice(1, -1);
