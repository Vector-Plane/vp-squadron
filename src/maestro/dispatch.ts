import { setImmediate as yieldToHost } from "node:timers/promises";
import {
  type Graph,
  type Task,
  dispatchPlan,
  schedule,
} from "../graph/index.js";
import { check } from "../policies/files.js";

// Planned waves determine checkpoint membership and writer precedence.
// A free slot can pull eligible work from any wave in that order.
export async function dispatch(
  graph: Graph,
  state: (task: Task) => string,
  execute: (task: Task) => Promise<void>,
  interrupted: () => boolean,
  checkpoint: (waveIndex: number) => void,
) {
  const { waves, order } = dispatchPlan(graph);
  const completed = new Set(
    graph.tasks.filter((t) => state(t) === "COMPLETED").map((t) => t.id),
  );
  const active = new Map<string, Promise<void>>();
  const errors: unknown[] = [];
  let blocked = false;

  async function run(t: Task, wave: number) {
    try {
      await execute(t);
      if (state(t) !== "COMPLETED") {
        blocked = true;
        return;
      }
      completed.add(t.id);
      if (waves[wave].every((id) => completed.has(id))) checkpoint(wave);
    } catch (error) {
      errors.push(error);
    } finally {
      active.delete(t.id);
    }
  }

  try {
    while (
      completed.size < order.length &&
      !errors.length &&
      !blocked &&
      !interrupted()
    ) {
      for (const { task, wave, after } of order) {
        if (active.size >= graph.parallel || interrupted()) break;
        if (
          completed.has(task.id) ||
          active.has(task.id) ||
          !after.every((id) => completed.has(id))
        )
          continue;
        active.set(task.id, run(task, wave));
        // Synchronous observers can hit a hard gate before their promise settles.
        if (state(task) === "BLOCKED") break;
      }
      if (interrupted()) break;
      check(active.size, "No eligible task in validated plan");
      await Promise.race(active.values());
      // Give timers and pause requests a turn between synchronous observers.
      if (completed.size < order.length) await yieldToHost();
    }
  } finally {
    // Keep the lease through all outstanding work, even on checkpoint failure.
    await Promise.allSettled(active.values());
  }
  if (errors.length) throw errors[0];
  return completed.size === order.length;
}

// A crash can fall between the last task commit and its wave checkpoint.
// Legacy checkpoints were emitted in order after each complete prefix.
export function missingWaveCheckpoints(
  graph: Graph,
  complete: (task: Task) => boolean,
  history: { waveIndex?: number; completed: string[] }[],
) {
  const { waves } = schedule(graph);
  const recorded = new Set<number>();
  const done = new Set(graph.tasks.filter(complete).map((t) => t.id));
  for (const record of history) {
    const snapshot = new Set(record.completed);
    let index = record.waveIndex;
    if (index === undefined) {
      index = -1;
      while (
        index + 1 < waves.length &&
        waves[index + 1].every((id) => snapshot.has(id))
      )
        index++;
    }
    check(
      Number.isSafeInteger(index) &&
        index >= 0 &&
        index < waves.length &&
        waves[index].every((id) => snapshot.has(id) && done.has(id)),
      "Inconsistent wave checkpoint",
    );
    recorded.add(index);
  }
  return waves.flatMap((ids, i) =>
    !recorded.has(i) && ids.every((id) => done.has(id)) ? [i] : [],
  );
}
