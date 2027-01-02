import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { route } from "../agents/index.js";
import { missionSource } from "./source.js";
import type { TaskExecutor } from "../domain/execution.js";
import type { Data } from "../domain/record.js";
import { audit, decide, enforce } from "../governance/index.js";
import type { Task } from "../graph/index.js";
import { consultation, packChange, select } from "../intelligence/registry.js";
import { check } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import type { MissionSession } from "./session.js";

type Verdict = ReturnType<typeof decide>;

// Runs the built-in observers in this process. Everything except the two sleeps
// is synchronous: dispatch relies on that to order the records of a wave.
export class NativeExecutor implements TaskExecutor {
  private readonly run: Admitted;
  constructor(private readonly session: MissionSession) {
    this.run = session.admitted;
  }
  async execute(t: Task) {
    const { session, run } = this;
    session.requireDependencies(t);
    const state = () => session.task(t).state;
    if (state() === "PENDING") session.write(session.step(t, "READY"));
    if (state() === "IN_PROGRESS") session.write(session.step(t, "RETRYING"));
    if (state() === "BLOCKED") return;
    if (state() === "RETRYING" && !this.paused(t) && this.exhausted(t)) {
      session.write(session.step(t, "BLOCKED"));
      return;
    }
    while (["READY", "RETRYING", "ASSIGNED"].includes(state())) {
      const attempt = this.begin(t);
      if (!attempt) return;
      if (t.action === "wait") {
        const remaining = Math.min(
          run.funds.remaining(),
          run.loop.deadlineMs - this.spent(t),
        );
        await this.sleep(Math.min(t.ms ?? 0, remaining));
      }
      if (this.stopped()) return;
      const next = this.observe(t, attempt);
      if (next === "DONE") break;
      if (next === "STOP") return;
      await this.sleep(
        50 * 2 ** Math.min(session.task(t).attempt, 4) + Math.random() * 30,
      );
      if (run.pause.present()) return;
    }
    this.verify(t);
  }
  // While the mission waits for an agent call, a started attempt can finish. If
  // it stopped here, that wait would count against its deadline.
  private stopped() {
    return this.run.pause.present() && !this.session.calls;
  }
  private async sleep(ms: number) {
    const end = performance.now() + ms;
    while (performance.now() < end && !this.stopped()) {
      await delay(Math.min(250, Math.ceil(end - performance.now())));
      this.session.heartbeat();
    }
  }
  // Pauses before the first attempt belong to the mission, not this task.
  private spent(t: Task) {
    const task = this.session.task(t);
    return Math.max(
      0,
      Date.now() -
        task.started -
        (this.run.funds.paused() - (task.pausedBeforeMs ?? 0)),
    );
  }
  private expired(t: Task) {
    return (
      this.run.funds.remaining() <= 0 ||
      this.spent(t) >= this.run.loop.deadlineMs
    );
  }
  private exhausted(t: Task) {
    const { maxAttempts, costBudget } = this.run.loop;
    return this.session.task(t).attempt >= Math.min(maxAttempts, costBudget);
  }
  // An attempt stopped by a recorded pause continues when resumed. The commit
  // that interrupted it tells a pause from a crash, also in older journals.
  private paused(t: Task) {
    const { attemptId } = this.session.task(t);
    const held = this.run.funds.current().attempts[attemptId];
    if (held?.status !== "INTERRUPTED") return false;
    const cause = this.run.db.events.find(({ spec: { record } }) => {
      const a =
        record.kind === "Budget" &&
        record.spec.mission === this.run.records.name &&
        record.spec.attempts[attemptId];
      return a && a.status === "INTERRUPTED" && a.ended === held.ended;
    });
    return cause?.spec.record.spec.status === "SUSPENDED";
  }
  private scope(t: Task, attempt: string) {
    return {
      actor: "native-local",
      task: t.id,
      mission: this.run.records.name,
      component: t.component,
      attempt,
    };
  }
  // Authorizes, documents and reserves one attempt. Null when the task stopped.
  private begin(t: Task): string | null {
    const { session, run } = this;
    const { attemptId, state } = session.task(t);
    const continued = state === "RETRYING" && this.paused(t);
    const attempt =
      continued || state === "ASSIGNED" ? attemptId : randomUUID();
    const verdict = decide(run.db, t.action, t.id, this.scope(t, attempt));
    // A denial that came with other rules stops the mission, not this task.
    if (verdict.decision !== "ALLOW") run.recheck();
    if (!run.funds.available(attempt) || verdict.decision !== "ALLOW") {
      session.write(
        audit(run.db, verdict),
        session.step(t, "BLOCKED", {
          reason:
            verdict.decision === "ALLOW"
              ? "Mission budget exhausted"
              : "Capability denied",
        }),
      );
      return null;
    }
    run.recheck();
    this.reserve(t, attempt, verdict, continued);
    if (t.technology && session.task(t).documentation?.status !== "VERIFIED") {
      session.write(
        run.funds.update("REJECTED", t, attempt),
        session.step(t, "BLOCKED", {
          reason: "Matching version evidence required",
        }),
      );
      return null;
    }
    return attempt;
  }
  private document(t: Task) {
    const { registry, records, maxPackItems } = this.run;
    const material = select(registry, {
      component: t.component,
      technology: t.technology,
      version: t.version,
    });
    const pack = consultation(
      records.name + "/" + t.id,
      t.topic ?? "runtime api " + t.action,
      registry.sources,
      material,
      maxPackItems,
    );
    if (t.technology && (!material.length || (t.topic && !pack.lexicalHit)))
      pack.status = "BLOCKED";
    return pack;
  }
  private reserve(
    t: Task,
    attempt: string,
    verdict: Verdict,
    continued: boolean,
  ) {
    const { session, run } = this;
    const pack = this.document(t);
    const doc = packChange(run.db, pack);
    const documentation = { id: doc.record.metadata.id, ...pack };
    if (session.task(t).state === "ASSIGNED") {
      session.write(
        doc,
        audit(run.db, verdict),
        run.funds.update("RESERVED", t, attempt, session.owner),
        session.step(t, "IN_PROGRESS", {
          policyDecision: verdict.id,
          documentation,
        }),
      );
      return;
    }
    const tool = this.tool(t);
    const { started, pausedBeforeMs, attempt: count } = session.task(t);
    session.write(
      doc,
      audit(run.db, verdict),
      session.step(t, "ASSIGNED", {
        documentation,
        attempt: count + (continued ? 0 : 1),
        attemptId: attempt,
        policyDecision: verdict.id,
        lockDigest: run.pins.digest,
        idempotencyKey: run.records.name + "/" + t.id,
        ...tool,
        started: started ?? Date.now(),
        pausedBeforeMs: started ? (pausedBeforeMs ?? 0) : run.funds.paused(),
      }),
    );
    session.write(
      run.funds.update("RESERVED", t, attempt, session.owner),
      session.step(t, "IN_PROGRESS"),
    );
  }
  private tool(t: Task) {
    const selection =
      this.session.task(t).attempt === 0
        ? this.run.routing
        : route({ role: "discovery", effort: "LOW" });
    check(selection.selected, "No qualified local tool after retry");
    return t.action === "inventory"
      ? { reason: selection.rationale, tool: selection.selected }
      : {
          reason: "only built-in deterministic observer; no model call",
          tool: "native-local",
        };
  }
  private measure(
    t: Task,
    attempt: string,
  ): { actual?: string; expected: string } {
    const { db, prior, mission, sourceBinding } = this.run;
    switch (t.action) {
      case "inventory":
        return {
          actual: String(
            missionSource(db, this.scope(t, attempt), undefined, sourceBinding)
              .files.length,
          ),
          expected: String(prior.coverage.eligible),
        };
      case "digest":
        return {
          actual: missionSource(
            db,
            this.scope(t, attempt),
            undefined,
            sourceBinding,
          ).fingerprint,
          expected: mission.fingerprint,
        };
      case "wait":
        return { actual: "elapsed", expected: "elapsed" };
      default:
        return { actual: "unknown", expected: "elapsed" };
    }
  }
  // Settles the attempt with what it observed.
  private observe(t: Task, attempt: string): "DONE" | "RETRY" | "STOP" {
    const { session, run } = this;
    session.heartbeat();
    enforce(run.db, t.action, t.id, this.scope(t, attempt));
    const unmet = (state: string, extra: Data) =>
      session.write(
        run.funds.update("UNMET", t, attempt),
        session.step(t, state, extra),
      );
    if (this.expired(t)) {
      unmet("BLOCKED", { reason: "Deadline reached before observation" });
      return "STOP";
    }
    const { actual, expected } = this.measure(t, attempt);
    run.recheck();
    const timeout = this.expired(t);
    if (
      !timeout &&
      actual === expected &&
      (!Object.hasOwn(t, "expected") || actual === t.expected)
    ) {
      session.write(
        run.funds.update("OBSERVED", t, attempt),
        session.step(t, "IMPLEMENTED", { actual, expected }),
      );
      return "DONE";
    }
    const before = session.task(t);
    const stale = before.actual === actual ? before.stale + 1 : 0;
    const manual = t.action === "handoff";
    const stop =
      manual || timeout || stale >= run.loop.maxNoProgress || this.exhausted(t);
    unmet(stop ? "BLOCKED" : "RETRYING", {
      actual,
      stale,
      reason: manual
        ? "manual intervention required"
        : timeout
          ? "deadline"
          : "unmet observation",
    });
    return stop ? "STOP" : "RETRY";
  }
  private verify(t: Task) {
    for (const [from, to] of [
      ["IMPLEMENTED", "REVIEWING"],
      ["REVIEWING", "VERIFYING"],
      ["VERIFYING", "VERIFIED"],
      ["VERIFIED", "COMPLETED"],
    ]) {
      const { state, actual, expected } = this.session.task(t);
      if (state !== from) continue;
      check(actual === expected, "Local invariant changed");
      this.session.write(
        this.session.step(t, to, {
          validation: "mechanical only; independent approval separate",
        }),
      );
    }
  }
}
