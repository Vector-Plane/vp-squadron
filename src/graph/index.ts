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
}
export interface Graph {
  tasks: Task[];
  parallel: number;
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
      if (
        task.writes.some((w) =>
          writes.some(
            (x) => x === w || x.startsWith(w + "/") || w.startsWith(x + "/"),
          ),
        )
      )
        continue;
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
export function transition(
  state: string,
  next: string,
  machine: "task" | "mission" | "session",
) {
  const edges: Record<string, Record<string, string>> = {
    task: {
      PENDING: "READY",
      READY: "ASSIGNED BLOCKED",
      ASSIGNED: "IN_PROGRESS BLOCKED",
      IN_PROGRESS: "IMPLEMENTED RETRYING BLOCKED",
      RETRYING: "ASSIGNED BLOCKED",
      IMPLEMENTED: "REVIEWING",
      REVIEWING: "VERIFYING REMEDIATING",
      REMEDIATING: "REVIEWING",
      VERIFYING: "VERIFIED BLOCKED",
      VERIFIED: "COMPLETED",
      BLOCKED: "RETRYING",
    },
    mission: {
      PLANNING: "RUNNING",
      RUNNING: "SUSPENDED BLOCKED VERIFYING",
      VERIFYING: "FINISHED BLOCKED",
      SUSPENDED: "RUNNING",
      BLOCKED: "RUNNING",
    },
    session: {
      CREATED: "ACTIVE INTERRUPTED",
      ACTIVE: "INTERRUPTED PAUSED COMPLETED FAILED",
      INTERRUPTED: "RECOVERING",
      PAUSED: "RECOVERING",
      RECOVERING: "RESUMED",
      RESUMED: "ACTIVE",
    },
  };
  check(
    edges[machine][state]?.split(" ").includes(next),
    "Illegal transition " + state + " -> " + next,
  );
  return next;
}
