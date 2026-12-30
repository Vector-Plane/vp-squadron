import type { SlotReason as Reason } from "../domain/execution.js";

// Measures how long a free slot waited for work that was ready, and why. Time
// with a known reason is counted apart from idle time. The summary covers tasks
// that started. One that still waits shows only as the current vacancy.

export interface Sample {
  waitedMs: number;
  explainedMs: number;
  // Part of the wait was not observed, so it does not count as measured.
  gap: boolean;
}
// One start of one task. The session tells a start from a later retry, which
// keeps the fields of the task.
export interface Wait extends Sample {
  session: string;
  reasons: Reason[];
}
// A slot that is empty although work is ready. Written once it has lasted.
export interface Vacancy {
  session: string;
  since: number;
  reason: Reason;
  // Tasks that keep the reason true. Absent in records of earlier builds.
  by?: string[];
}
export interface Obstacle {
  reason: Reason;
  by: string[];
}
export interface Ready {
  id: string;
  obstacle: Obstacle | null;
}
export interface Refill {
  status: "MEASURED" | "INSUFFICIENT_SAMPLE";
  samples: number;
  p95Ms: number | null;
  maxMs: number;
  idleMs: number;
  explainedMs: number;
  overTarget: number;
  gaps: number;
}

export const targetMs = 10_000;
const smallestSample = 20;
// The monotonic clock stops while the machine sleeps. The wall clock does not.
const sleptMs = 5000;

export type Instant = { mono: number; wall: number };
export const instant = (): Instant => ({
  mono: performance.now(),
  wall: Date.now(),
});

export function summarize(waits: readonly Sample[]): Refill {
  const seen = waits.filter((w) => !w.gap);
  const idle = seen
    .map((w) => w.waitedMs - w.explainedMs)
    .sort((a, b) => a - b);
  const enough = idle.length >= smallestSample;
  return {
    status: enough ? "MEASURED" : "INSUFFICIENT_SAMPLE",
    samples: idle.length,
    // Nearest rank.
    p95Ms: enough ? idle[Math.ceil(idle.length * 0.95) - 1] : null,
    maxMs: idle.at(-1) ?? 0,
    idleMs: idle.reduce((sum, ms) => sum + ms, 0),
    explainedMs: seen.reduce((sum, w) => sum + w.explainedMs, 0),
    overTarget: idle.filter((ms) => ms > targetMs).length,
    gaps: waits.length - seen.length,
  };
}

class Clock {
  private from: Instant | null = null;
  private last = 0;
  private idle = 0;
  private explained = 0;
  private reason: Reason | null = null;
  private readonly reasons = new Set<Reason>();
  constructor(private gap: boolean) {}
  private advance(at: Instant) {
    if (!this.from) return;
    const ms = at.mono - this.last;
    if (this.reason) this.explained += ms;
    else this.idle += ms;
    this.last = at.mono;
  }
  run(reason: Reason | null, at: Instant) {
    this.advance(at);
    this.from ??= at;
    this.last = at.mono;
    this.reason = reason;
    if (reason) this.reasons.add(reason);
  }
  // Other work took every slot. The next wait starts when one is free again.
  stop(at: Instant) {
    this.advance(at);
    this.from = null;
    this.idle = 0;
  }
  read(session: string, at: Instant): Wait {
    this.advance(at);
    const { from } = this;
    const explainedMs = Math.round(this.explained);
    return {
      session,
      waitedMs: explainedMs + Math.round(this.idle),
      explainedMs,
      reasons: [...this.reasons],
      gap:
        this.gap ||
        (!!from && at.wall - from.wall - (at.mono - from.mono) > sleptMs),
    };
  }
}

// The slots of one execution. It only observes: dispatch decides what starts.
export class SlotClock {
  private readonly clocks = new Map<string, Clock>();
  private open: {
    since: Instant;
    reason: Reason | null;
    by: string[];
    changed: number;
  } | null = null;
  private first = true;
  // When every recorded holder had left while the reason stayed the same.
  private stale: number | null = null;
  constructor(
    private readonly session: string,
    // The previous execution died, so waits open at the start are gaps.
    private readonly recovered: boolean,
    private recorded: Vacancy | null,
  ) {}
  // Ready work in planned order.
  observe(ready: readonly Ready[], free: number, at: Instant) {
    for (const { id, obstacle } of ready) {
      let clock = this.clocks.get(id);
      if (!clock)
        this.clocks.set(id, (clock = new Clock(this.first && this.recovered)));
      if (free > 0) clock.run(obstacle?.reason ?? null, at);
      else clock.stop(at);
    }
    this.first = false;
    if (free <= 0 || !ready.length) this.open = null;
    else {
      const { reason = null, by = [] } = ready[0].obstacle ?? {};
      this.open ??= { since: at, reason, by, changed: at.mono };
      if (this.open.reason !== reason) this.open.changed = at.mono;
      this.open = { ...this.open, reason, by };
    }
  }
  get vacant() {
    return this.open !== null;
  }
  // The slot is taken. Preparing the task until its start still counts as idle.
  starting(id: string) {
    this.clocks.get(id)?.run(null, instant());
  }
  // The wait of a task, read once by the commit that starts it.
  take(id: string): Wait | undefined {
    const wait = this.clocks.get(id)?.read(this.session, instant());
    this.clocks.delete(id);
    return wait;
  }
  // What the journal should now say about the vacancy. Undefined when it is
  // already right. A reason has to last, so changing ones cannot flood it.
  explanation(at: Instant, final = false): Vacancy | null | undefined {
    const { open, recorded, session } = this;
    if (!open?.reason) return recorded ? null : undefined;
    const since = open.since.wall;
    const same = recorded?.session === session && recorded.since === since;
    const { reason, by } = open;
    if (same && recorded.reason === reason) {
      // Short holders can follow each other, so this also waits its turn.
      if (!by.length || recorded.by?.some((id) => by.includes(id)))
        this.stale = null;
      else this.stale ??= at.mono;
      return this.stale !== null && at.mono - this.stale >= targetMs
        ? { ...recorded, by }
        : undefined;
    }
    const from = same ? open.changed : open.since.mono;
    if (final || at.mono - from >= targetMs)
      return { session, since, reason, by };
    return recorded && !same ? null : undefined;
  }
  explained(vacancy: Vacancy | null) {
    this.recorded = vacancy;
    this.stale = null;
  }
}
