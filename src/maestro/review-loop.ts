import type { Delivery } from "../domain/delivery.js";
import { attemptsLeft, openRun } from "../domain/execution.js";
import type { Data, Entry } from "../domain/record.js";

// Finds work that is repeated without progress, from recorded results alone. It
// reads no prompt or diff and does not guess why. It only informs: nothing here
// accepts, retries, stops or changes a limit.

type Kind = "SAME_DIFF" | "SAME_REFUSAL" | "SAME_OBSERVATION" | "SAME_CHECK";
export interface ReviewLoop {
  // Null for a check of the whole mission.
  task: string | null;
  kind: Kind;
  // How many recorded results are equal, and from how many it is reported.
  repeats: number;
  threshold: number;
  evidence: Data;
  nextAction: string;
}

const next: Record<Kind, string> = {
  SAME_DIFF:
    "Read the diff in mission decide. Accept or reject it. To change the request, plan a new mission ID",
  SAME_REFUSAL:
    "Reject the task. Correct the recorded cause and plan a new mission ID",
  SAME_OBSERVATION:
    "Compare the expected value with the source. Correct the one that is wrong and plan a new mission ID",
  SAME_CHECK:
    "Read the failed check in delivery status. Correct its cause in a new mission before you prepare another delivery",
};
// Only while the operator can still answer `retry`.
const beforeRetry: Partial<Record<Kind, string>> = {
  SAME_DIFF:
    "Read the diff in mission decide before another retry, because a retry repeats the same request. Accept or reject it. To change the request, plan a new mission ID",
  SAME_REFUSAL:
    "Correct the recorded cause before another retry. If the request itself has to change, reject the task and plan a new mission ID",
};
// The latest deliveries that the evidence names. `repeats` counts all of them.
const maxDeliveries = 10;

interface Attempt {
  // The last leg. Going on by itself, as with another provider, repeats nothing.
  run: Data;
  // The recorded answer to that run, if any.
  answer: string | null;
}

type Repeated = Pick<ReviewLoop, "kind" | "repeats" | "evidence">;

// The operator or a crash ended the call, so it says nothing about the work.
const interrupted = ["CANCELLED", "RUNNER_INTERRUPTED"];
const hasResult = ({ run }: Attempt) =>
  !openRun(run) && !interrupted.includes(run.reason);

// Attempts come in the order of their reservations.
function agentLoop(all: Attempt[]): Repeated | null {
  const last = all.at(-1);
  // The warning is for a result that still waits for the operator's answer.
  if (!last || !hasResult(last) || last.answer) return null;
  const attempts = all.filter(hasResult);
  const reviewed = ({ run }: Attempt) => run.status === "REVIEW_REQUIRED";
  const show = (equal: Attempt[]) =>
    equal.map(({ run, answer }) => ({
      run: run.run,
      diffDigest: run.diffDigest ?? null,
      answer,
    }));
  if (reviewed(last)) {
    // Coming back to an earlier diff is no progress either.
    const equal = attempts.filter(
      (a) => reviewed(a) && a.run.diffDigest === last.run.diffDigest,
    );
    return {
      kind: "SAME_DIFF",
      repeats: equal.length,
      evidence: {
        diffDigest: last.run.diffDigest ?? null,
        attempts: show(equal),
      },
    };
  }
  const { status, reason, failure = null } = last.run;
  const differs = attempts.findLastIndex(
    ({ run }) =>
      run.status !== status ||
      run.reason !== reason ||
      (run.failure ?? null) !== failure,
  );
  const equal = attempts.slice(differs + 1);
  return {
    kind: "SAME_REFUSAL",
    repeats: equal.length,
    evidence: {
      ...{ status, reason, failure },
      // The same reason can come from other files. The digest covers their
      // names and how each one changed.
      attempts: show(equal).map((shown, i) => ({
        ...shown,
        filesDigest: equal[i]!.run.filesDigest ?? null,
      })),
    },
  };
}

function checkLoops(checked: [string, Delivery][]): Repeated[] {
  const failed = (d: Delivery) => d.checks.filter((c) => c.status === "FAILED");
  const last = checked.at(-1);
  return (last ? failed(last[1]) : []).map((own) => {
    const differs = checked.findLastIndex(
      ([, d]) =>
        !failed(d).some(
          (c) =>
            c.id === own.id &&
            c.reason === own.reason &&
            c.commandDigest === own.commandDigest,
        ),
    );
    const equal = checked.slice(differs + 1).map(([id]) => id);
    return {
      kind: "SAME_CHECK",
      repeats: equal.length,
      evidence: {
        check: own.id,
        reason: own.reason,
        deliveries: equal.slice(-maxDeliveries),
      },
    };
  });
}

export function reviewLoops(
  records: ReadonlyMap<string, Entry>,
  mission: string,
): ReviewLoop[] {
  const get = (key: string) =>
    records.get("missions/" + mission + "/" + key + ".yaml")?.spec;
  const limits: Data = get("loop") ?? {};
  const threshold = Math.max(2, Number(limits.maxNoProgress ?? 2));
  const runs = new Map<string, Data[]>();
  const answers = new Map<string, string>();
  const checked: [string, Delivery][] = [];
  // A record keeps the place of its first event, so this is their order.
  for (const [path, { spec }] of records) {
    if (spec.mission !== mission) continue;
    if (path.startsWith("operations/agent-runs/")) {
      const own = runs.get(spec.task) ?? [];
      // Every leg has its own attempt ID, but only the first one answers a new
      // request. A later one takes its place.
      runs.set(spec.task, [...(spec.leg > 1 ? own.slice(0, -1) : own), spec]);
    } else if (path.startsWith("operations/deliveries/")) {
      const delivery = spec as Delivery;
      if (delivery.kind === "CHANGE" && delivery.checks.length)
        checked.push([path.split("/").at(-1)!.slice(0, -5), delivery]);
    } else if (spec.reviewer === "OPERATOR" && spec.run && spec.answer)
      answers.set(spec.run, spec.answer);
  }
  const found: Omit<ReviewLoop, "threshold">[] = [];
  for (const { id, expected } of (get("dag")?.tasks ?? []) as Data[]) {
    const task = get("tasks/" + id);
    if (!task || task.state === "COMPLETED") continue;
    const attempts = (runs.get(id) ?? []).map((run) => ({
      run,
      answer: answers.get(run.run) ?? null,
    }));
    const loop = agentLoop(attempts);
    const again = task.hold && attemptsLeft(task, limits);
    if (loop)
      found.push({
        task: id,
        ...loop,
        nextAction: (again && beforeRetry[loop.kind]) || next[loop.kind],
      });
    // The native executor counts the repetitions after the first one.
    else if (task.reason === "unmet observation")
      found.push({
        task: id,
        kind: "SAME_OBSERVATION",
        repeats: Number(task.stale) + 1,
        evidence: {
          action: task.outputs?.[0] ?? null,
          expected: expected ?? null,
          observed: task.actual ?? null,
        },
        nextAction: next.SAME_OBSERVATION,
      });
  }
  for (const loop of checkLoops(checked))
    found.push({ task: null, ...loop, nextAction: next.SAME_CHECK });
  return found
    .filter(({ repeats }) => repeats >= threshold)
    .map((loop) => ({ ...loop, threshold }));
}
