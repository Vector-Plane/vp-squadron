import { check } from "../policies/files.js";
export interface Task {
  id: string;
  depends: string[];
  writes: string[];
  action: "inventory" | "digest" | "wait" | "handoff";
  acceptance: string;
  ms?: number;
  expected?: string;
  component?: string;
  technology?: string;
  topic?: string;
  version?: string;
  // Asked before the task starts. The operator picks one key.
  decide?: { question: string; options: Record<string, string> };
}
export interface Graph {
  tasks: Task[];
  parallel: number;
  // The most that all agent calls of the mission may cost together.
  budgetUsd?: number;
}
// Keep the simulated contention report and the scheduler on the same
// resource boundary. A path and its descendants share the same writer.
export function writesConflict(
  left: readonly string[],
  right: readonly string[],
) {
  return left.some((x) =>
    right.some(
      (y) => x === y || x.startsWith(y + "/") || y.startsWith(x + "/"),
    ),
  );
}
export function schedule({ tasks, parallel }: Graph) {
  check(tasks.length <= 100, "Graph exceeds 100 tasks");
  const done = new Map<string, string[]>(),
    waves: string[][] = [];
  check(
    new Set(tasks.map((t) => t.id)).size === tasks.length,
    "Duplicate task",
  );
  for (const t of tasks) {
    for (const field of [t.component, t.technology, t.version, t.topic]) {
      check(
        field === undefined ||
          (typeof field === "string" &&
            /^[a-zA-Z0-9_. @/:+-]{1,140}$/.test(field)),
        "Invalid documentation selector",
      );
    }
    check(
      !t.version || t.technology,
      "A version pin needs an explicit technology",
    );
    check(
      t.id.length <= 40 &&
        t.writes.every((w) => /^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)*$/.test(w)),
      "Invalid resource",
    );
    check(
      t.ms === undefined ||
        (Number.isInteger(t.ms) && t.ms >= 0 && t.ms <= 15000),
      "Invalid wait",
    );
  }
  while (done.size < tasks.length) {
    const wave: Task[] = [],
      writes: string[] = [];
    for (const task of tasks) {
      if (done.has(task.id) || !task.depends.every((d) => done.has(d)))
        continue;
      if (writesConflict(task.writes, writes)) continue;
      writes.push(...task.writes);
      wave.push(task);
      if (wave.length >= parallel) break;
    }
    check(wave.length, "Cycle or missing dependency");
    for (const t of wave) {
      const path =
        t.depends
          .map((d) => done.get(d)!)
          .sort((a, b) => b.length - a.length)[0] ?? [];
      done.set(t.id, [...path, t.id]);
    }
    waves.push(wave.map((t) => t.id));
  }
  return {
    waves,
    criticalPath: [...done.values()].sort((a, b) => b.length - a.length)[0],
  };
}

// Serialize conflicting writers in the planned order, even when a prior
// writer is still waiting on its own dependencies.
export function dispatchPlan(graph: Graph) {
  const { waves, criticalPath } = schedule(graph);
  const byId = new Map(graph.tasks.map((t) => [t.id, t]));
  const earlier: Task[] = [];
  const finish = new Map<string, number>();
  let total = 0;
  const order = waves.flatMap((ids, wave) =>
    ids.map((id) => {
      const task = byId.get(id)!;
      const after = [
        ...new Set([
          ...task.depends,
          ...earlier
            .filter((t) => writesConflict(t.writes, task.writes))
            .map((t) => t.id),
        ]),
      ];
      earlier.push(task);
      const wait = task.action === "wait" ? (task.ms ?? 0) : 0;
      total += wait;
      finish.set(
        id,
        wait + Math.max(0, ...after.map((key) => finish.get(key)!)),
      );
      return { task, wave, after };
    }),
  );
  // Both the longest serialized chain and total slot time bound elapsed timers.
  const minimumWaitMs = Math.max(
    Math.ceil(total / graph.parallel),
    ...finish.values(),
  );
  return {
    waves,
    criticalPath,
    order,
    minimumWaitMs,
    serialMinimumWaitMs: total,
  };
}
export type Planned = ReturnType<typeof dispatchPlan>["order"][number];
// The tasks that could take a slot now, in the order of the executor. `busy`
// ones already have a slot or wait for something else than one.
export const readyTasks = (
  order: readonly Planned[],
  completed: (id: string) => boolean,
  busy: (id: string) => boolean,
) =>
  order.filter(
    ({ task }) =>
      !completed(task.id) && !busy(task.id) && task.depends.every(completed),
  );
type Machine = "task" | "mission" | "session";
const edges: Readonly<
  Record<Machine, Readonly<Record<string, readonly string[]>>>
> = {
  task: {
    PENDING: ["READY"],
    READY: ["ASSIGNED", "BLOCKED"],
    ASSIGNED: ["IN_PROGRESS", "BLOCKED"],
    IN_PROGRESS: ["IMPLEMENTED", "RETRYING", "BLOCKED"],
    RETRYING: ["ASSIGNED", "BLOCKED"],
    IMPLEMENTED: ["REVIEWING"],
    REVIEWING: ["VERIFYING", "REMEDIATING"],
    REMEDIATING: ["REVIEWING"],
    VERIFYING: ["VERIFIED", "BLOCKED"],
    VERIFIED: ["COMPLETED"],
    BLOCKED: ["RETRYING"],
  },
  mission: {
    PLANNING: ["RUNNING"],
    RUNNING: ["SUSPENDED", "BLOCKED", "VERIFYING"],
    VERIFYING: ["FINISHED", "BLOCKED"],
    SUSPENDED: ["RUNNING"],
    BLOCKED: ["RUNNING"],
  },
  session: {
    CREATED: ["ACTIVE", "INTERRUPTED"],
    ACTIVE: ["INTERRUPTED", "PAUSED", "COMPLETED", "FAILED"],
    INTERRUPTED: ["RECOVERING"],
    PAUSED: ["RECOVERING"],
    RECOVERING: ["RESUMED"],
    RESUMED: ["ACTIVE"],
  },
};

export function transition(state: string, next: string, machine: Machine) {
  check(
    Object.hasOwn(edges[machine], state) &&
      edges[machine][state].includes(next),
    "Illegal transition " + state + " -> " + next,
  );
  return next;
}
