import { setImmediate as yieldToHost } from "node:timers/promises";
import { taskEnd } from "../domain/execution.js";
import type { Data } from "../domain/record.js";
import {
  type Graph,
  type Task,
  dispatchPlan,
  schedule,
} from "../graph/index.js";
import { check } from "../policies/files.js";
import {
  instant,
  type Instant,
  type Obstacle,
  type SlotClock,
  type Vacancy,
} from "./refill.js";

// What dispatch needs from the execution it serves.
export interface DispatchHost {
  record(task: Task): Data;
  execute(task: Task): Promise<void>;
  interrupted(): boolean;
  checkpoint(waveIndex: number): void;
  // Why a task may not use a free slot now. Conflicts are handled here. `barred`
  // holds the older ready tasks that a provider limit keeps waiting.
  refusal(
    task: Task,
    active: readonly Task[],
    barred: readonly Task[],
  ): Obstacle | null;
  explain(vacancy: Vacancy | null): void;
  readonly slots: SlotClock;
}
// WAITING: everything that could run did. The rest needs the operator or a limit
// to change.
export type Outcome = "COMPLETE" | "WAITING" | "STOPPED";

// Planned waves determine checkpoint membership and writer precedence.
// A free slot can pull eligible work from any wave in that order. No task
// arrives later, so the first one in the order is always the oldest.
export async function dispatch(
  graph: Graph,
  host: DispatchHost,
): Promise<Outcome> {
  const { waves, order } = dispatchPlan(graph);
  const { slots } = host;
  const completed = new Set(
    graph.tasks
      .filter((t) => host.record(t).state === "COMPLETED")
      .map((t) => t.id),
  );
  // A held task leaves its slot. It is not completed, so its dependents and
  // later writers of the same resources keep waiting for it.
  const held = new Set<string>();
  const active = new Map<string, { task: Task; done: Promise<void> }>();
  const errors: unknown[] = [];
  let failed = false;

  const running = () => [...active.values()].map(({ task }) => task);
  const ready = () =>
    order.filter(
      ({ task }) =>
        !completed.has(task.id) &&
        !active.has(task.id) &&
        !held.has(task.id) &&
        task.depends.every((id) => completed.has(id)),
    );
  // Asks for one ready task after another, in planned order.
  function barriers() {
    const barred: Task[] = [];
    return ({ task, after }: (typeof order)[number]) => {
      const by = after.filter((id) => !completed.has(id));
      const obstacle: Obstacle | null = by.length
        ? { reason: "WRITE_CONFLICT", by }
        : host.refusal(task, running(), barred);
      if (obstacle?.reason === "PROVIDER_LIMIT") barred.push(task);
      return obstacle;
    };
  }

  function survey(at = instant()) {
    const stopped = failed || errors.length > 0;
    const pausing = host.interrupted();
    const barrier = barriers();
    slots.observe(
      stopped && !pausing
        ? []
        : ready().map((item) => ({
            id: item.task.id,
            obstacle: pausing
              ? { reason: "PAUSING", by: [...active.keys()] }
              : barrier(item),
          })),
      graph.parallel - active.size,
      at,
    );
  }
  function explain(final = false) {
    const vacancy = slots.explanation(instant(), final);
    if (vacancy === undefined) return;
    host.explain(vacancy);
    slots.explained(vacancy);
  }

  async function run(t: Task, wave: number) {
    let ended: Instant | undefined;
    try {
      await host.execute(t);
      ended = instant();
      const { end } = taskEnd(host.record(t));
      if (end === "HELD") held.add(t.id);
      else if (end === "FAILED") {
        // A pause leaves its task IN_PROGRESS, which is not a failure.
        if (!host.interrupted()) failed = true;
      } else {
        completed.add(t.id);
        if (waves[wave].every((id) => completed.has(id))) host.checkpoint(wave);
      }
    } catch (error) {
      errors.push(error);
    } finally {
      active.delete(t.id);
      survey(ended);
    }
  }

  function fill() {
    const barrier = barriers();
    for (const item of ready()) {
      if (active.size >= graph.parallel || host.interrupted()) break;
      if (barrier(item)) continue;
      const { task, wave } = item;
      slots.starting(task.id);
      active.set(task.id, { task, done: run(task, wave) });
      // Synchronous observers can hit a hard gate before their promise settles.
      if (host.record(task).state === "BLOCKED") break;
    }
  }

  // A limit can change without any task ending, so look again while a slot is
  // empty. The timer exists only beside active work and never outlives it.
  async function next() {
    let timer: NodeJS.Timeout | undefined;
    const waits = [...active.values()].map(({ done }) => done);
    if (slots.vacant)
      waits.push(
        new Promise((wake) => {
          timer = setTimeout(wake, 1000).unref();
        }),
      );
    try {
      await Promise.race(waits);
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    survey();
    for (;;) {
      if (!failed && !errors.length && !host.interrupted()) fill();
      survey();
      if (!errors.length && active.size) explain();
      if (!active.size) break;
      await next();
      // Give timers and pause requests a turn between synchronous observers.
      if (completed.size < order.length) await yieldToHost();
    }
  } finally {
    // Keep the lease through all outstanding work, even on checkpoint failure.
    await Promise.allSettled([...active.values()].map(({ done }) => done));
  }
  if (errors.length) throw errors[0];
  const stopped = failed || host.interrupted();
  const waiting = !stopped && completed.size < order.length;
  check(
    !waiting || held.size || slots.vacant,
    "No eligible task in validated plan",
  );
  // The mission stops here, so its reason cannot wait to be old enough.
  explain(waiting);
  return completed.size === order.length
    ? "COMPLETE"
    : waiting
      ? "WAITING"
      : "STOPPED";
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
