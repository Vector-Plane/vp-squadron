import {
  agentSources,
  decisionPath,
  runPath,
  subjectDigest,
  type RunInput,
  type Subject,
} from "../domain/execution.js";
import { importedThrough } from "../domain/continuity.js";
import type { Entry } from "../domain/record.js";
import type { Graph, Task } from "../graph/index.js";
import { digest } from "../policies/files.js";

interface History {
  readonly records: ReadonlyMap<string, Entry>;
  readonly events: readonly Entry[];
}

// The same place, or one place inside the other.
const overlaps = (a: string, b: string) =>
  a === b || a.startsWith(b + "/") || b.startsWith(a + "/");

// The accepted diffs that a task starts from, dependencies first, or the reason
// to refuse the start. The subject is calculated again from the mission and the
// run, so an answer about another diff, attempt, plan or mission never counts.
// Neither does an answer that came with an import.
export function acceptedInputs(
  { records, events }: History,
  mission: string,
  graph: Graph,
  task: Task,
): RunInput[] | string {
  const get = (key: string) =>
    records.get("missions/" + mission + "/" + key + ".yaml")?.spec;
  const { revision, fingerprint } = get("mission") ?? {};
  const lockDigest = String(get("locks")?.digest);
  const through = importedThrough(events);
  const inputs: RunInput[] = [];
  const written: { run: string; path: string }[] = [];
  for (const id of agentSources(graph, task)) {
    const done = get("tasks/" + id);
    const run = done?.run ? records.get(runPath(done.run))?.spec : undefined;
    if (
      done?.state !== "COMPLETED" ||
      run?.run !== done.run ||
      run?.mission !== mission ||
      run.task !== id ||
      run.attemptId !== done.attemptId ||
      run.status !== "REVIEW_REQUIRED"
    )
      return "INPUT_NOT_ACCEPTED:" + id;
    if (run.baseRevision !== revision) return "INPUT_BASE_CHANGED:" + id;
    const { attemptId, diffDigest } = run;
    const subject: Subject = {
      ...{ kind: "DIFF", mission, task: id, attemptId },
      ...{ revision, fingerprint, lockDigest },
      // An agent that changed nothing was accepted with an empty diff.
      content: diffDigest ?? digest(""),
    };
    const expected = subjectDigest(subject);
    const path = decisionPath(expected);
    const answer = records.get(path);
    if (
      answer?.kind !== "Operation" ||
      answer.spec.subject !== expected ||
      answer.spec.answer !== "accept" ||
      answer.spec.reviewer !== "OPERATOR" ||
      done.decision !== expected
    )
      return "INPUT_NOT_ACCEPTED:" + id;
    const recorded = events.findLast((e) => e.spec.path === path);
    if (!recorded || recorded.spec.sequence <= through)
      return "INPUT_IMPORTED:" + id;
    if (!diffDigest) continue;
    // Two changes of one file fit together only when the second agent saw the
    // first change. A changed mode would otherwise pass beside changed text.
    const seen = new Set<string>(run.inputs?.map((i: RunInput) => i.run));
    const paths: string[] = run.changedPaths ?? [];
    if (
      written.some(
        (w) => !seen.has(w.run) && paths.some((p) => overlaps(p, w.path)),
      )
    )
      return "INPUT_CONFLICT:" + run.run;
    written.push(...paths.map((p) => ({ run: run.run, path: p })));
    inputs.push({ run: run.run, diffDigest });
  }
  return inputs;
}
