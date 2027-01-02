import {
  agentMarginMs,
  attemptsLeft,
  isAgentTask,
  leakedLogin,
  type AgentLimits,
  type AgentSupport,
  type AgentSupervision,
  type AgentTask,
  type PreparedRun,
  type RunResult,
  type TaskExecutor,
} from "../domain/execution.js";
import { chatWork, handovers, isChatTask } from "../domain/chat.js";
import type { Data } from "../domain/record.js";
import type { Task } from "../graph/index.js";
import { check } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import { AgentStart, type Unchained } from "./agent-start.js";
import { answerTo } from "./decision.js";
import { afterRefusal, following } from "./failover.js";
import type { MissionSession } from "./session.js";

const accepted = "REVIEW_ACCEPTED";

// Runs one agent task. Dispatch decides how many run together. The runs in the
// journal decide what may start: a crash and a normal return continue from the
// same records.
export class AgentExecutor implements TaskExecutor {
  private readonly run: Admitted;
  private readonly start: AgentStart;
  constructor(
    private readonly session: MissionSession,
    private readonly agents: AgentSupport,
  ) {
    this.run = session.admitted;
    this.start = new AgentStart(this.run, agents, session.owner);
  }
  get limits(): AgentLimits {
    // No stated limits: one call at a time, whatever its provider.
    const stated = this.agents.limits ?? { exclusive: () => true };
    return { ...stated, needsCall: (t) => this.start.needsCall(t) };
  }
  async execute(t: Task) {
    check(isAgentTask(t), "Agent task expected");
    this.session.requireDependencies(t);
    if (this.state(t) === "PENDING")
      this.session.write(this.session.step(t, "READY"));
    await this.recover(t);
    this.run.recheck();
    this.receive(t);
    for (;;) {
      this.present(t);
      const waits = this.start.pending(t);
      if (waits?.run && waits.reason === "LOGIN_LEAKED") {
        // Remediation must pass through verification. This is a safety
        // rejection, never an operator decision or a new provider attempt.
        const reason = "LOGIN_LEAKED";
        if (this.state(t) === "REVIEWING") {
          this.session.write(
            this.session.step(t, "VERIFYING", {
              reason,
              validation: "Credential exposure reported by the runner",
            }),
          );
          this.finish(t);
        } else {
          this.session.write(this.session.step(t, "BLOCKED", { reason }));
        }
        return;
      }
      const given = waits && answerTo(this.run.db.records, waits);
      if (given && given.answer !== "retry" && this.state(t) !== "READY")
        await this.apply(t, given.subject, given.answer);
      this.finish(t);
      if (isChatTask(t)) return this.offer(t, given?.subject ?? null);
      if (this.run.pause.present() || !this.start.needsCall(t)) return;
      if (!(await this.attempt(t, given?.subject ?? null))) return;
    }
  }
  // The task waits for the person who hands it to an editor chat. It gets its
  // attempt now, so an answer to it already has a subject.
  private offer(t: AgentTask, decision: string | null) {
    if (this.state(t) !== "READY" || this.run.pause.present()) return;
    this.session.write(
      this.session.step(t, "ASSIGNED", {
        ...this.start.next(t, decision).assignment,
        hold: "CHAT",
        reason: chatWork,
      }),
    );
  }
  // The chat returned a diff and the operator answered it. The task takes in the
  // recorded result, and the answer applies to it as to any other run. A stop in
  // between is a result that is already recorded. See recover().
  private receive(t: AgentTask) {
    if (!isChatTask(t) || this.state(t) !== "ASSIGNED") return;
    const waits = this.start.pending(t);
    if (waits?.subject.kind !== "DIFF" || !waits.run) return;
    const { records } = this.run.db;
    if (this.run.pause.present() || !answerTo(records, waits)) return;
    const { funds } = this.run;
    const { attemptId } = this.session.task(t);
    this.session.write(
      funds.update("RESERVED", t, attemptId, this.session.owner),
      this.session.step(t, "IN_PROGRESS", {
        ...{ run: waits.run, reason: null, started: Date.now() },
        ...{ pausedBeforeMs: funds.paused(), deadlineMs: agentMarginMs },
      }),
    );
    this.session.write(
      funds.update("OBSERVED", t, attemptId),
      this.outcome(t, this.agents.book.find(waits.run) as RunResult),
    );
  }
  private state(t: Task): string {
    return this.session.task(t).state;
  }

  // A dead owner left the task between its reservation and its result.
  private async recover(t: AgentTask) {
    if (!["IN_PROGRESS", "REMEDIATING"].includes(this.state(t))) return;
    const { run } = this.session.task(t);
    const left = this.agents.book.find(run);
    check(left, "The journal lost agent run " + run + ". Review its cost");
    const unstarted = left.status === "RESERVED";
    if (!unstarted && left.status !== "DISPATCHED") {
      // The operator already declared the cost of the interrupted run.
      this.session.write(this.outcome(t, left as RunResult));
      return;
    }
    await this.record(t, run, {
      status: unstarted ? "FAILED" : "INCONCLUSIVE",
      reason: unstarted ? "NOT_STARTED" : "RUNNER_INTERRUPTED",
      costBasis: unstarted ? "NOT_STARTED" : "UNKNOWN",
      costMicroUsd: unstarted ? 0 : null,
      diffDigest: null,
      observed: {},
    });
  }

  // The operator's answer to a finished run or to a refused start.
  private async apply(t: Task, decision: string, answer: string) {
    const { session } = this;
    if (this.state(t) !== "REVIEWING") {
      const end = () =>
        session.step(t, "BLOCKED", {
          decision,
          reason: "Rejected by the operator",
        });
      const open = this.handedOver(t);
      if (!open) return session.write(end());
      // One commit, so no chat can return work to a task that has ended.
      return this.agents.book.settle(
        open,
        {
          ...{ status: "INCONCLUSIVE", reason: "ABANDONED" },
          ...{ costBasis: "NOT_METERED", costMicroUsd: null },
          ...{ diffDigest: null, observed: { keyDigest: null } },
        },
        () => [end()],
        this.run.lease,
      );
    }
    session.write(
      session.step(t, "VERIFYING", {
        decision,
        actual: answer === "accept" ? accepted : "REVIEW_REJECTED",
        validation:
          "operator review of the exact diff; not an independent approval",
      }),
    );
  }
  // The hand-over that a chat could still return, if there is one.
  private handedOver(t: Task): string | null {
    if (!isChatTask(t)) return null;
    const { attemptId } = this.session.task(t);
    const last = handovers(this.run.db.records, attemptId).at(-1);
    return last?.status === "RESERVED" ? String(last.run) : null;
  }
  private finish(t: Task) {
    const { session } = this;
    const { state, actual, reason } = session.task(t);
    if (state === "VERIFYING" && reason === "LOGIN_LEAKED")
      return session.write(session.step(t, "BLOCKED", { reason }));
    if (state === "VERIFYING")
      session.write(
        actual === accepted
          ? session.step(t, "VERIFIED")
          : session.step(t, "BLOCKED", { reason: "Rejected by the operator" }),
      );
    if (this.state(t) === "VERIFIED")
      session.write(session.step(t, "COMPLETED"));
  }
  // A record changes once per commit, so the review state follows the result.
  private present(t: Task) {
    if (this.state(t) === "IMPLEMENTED")
      this.session.write(
        this.session.step(t, "REVIEWING", {
          hold: "REVIEW",
          reason: this.session.task(t).reason,
        }),
      );
  }

  // Returns whether the task may continue by itself.
  private async attempt(
    t: AgentTask,
    decision: string | null,
    other?: string,
  ): Promise<boolean> {
    const { session, run, agents } = this;
    if (run.pause.present()) return false;
    run.recheck();
    const { request, assignment } = this.start.next(t, decision, other);
    const prepared = await this.supervised((supervision) =>
      this.prepare(request, supervision),
    );
    // Nothing is reserved yet, so a pause leaves no trace.
    if (run.pause.present()) return false;
    run.recheck();
    if (prepared.refusal !== null) {
      const { provider } = request;
      const next = afterRefusal(
        prepared.refusal,
        provider,
        this.start.choices(t),
      );
      // An assigned attempt keeps the provider that its record names.
      return next.decision === "SWITCH" && this.state(t) !== "ASSIGNED"
        ? this.attempt(t, decision, next.provider)
        : this.refuse(t, prepared.refusal, assignment);
    }
    const remediates = this.state(t) === "REVIEWING";
    if (!remediates && this.state(t) !== "ASSIGNED")
      // Another project can take the balance before the reservation. The hold
      // keeps the task open for the next resume. The next step drops it.
      session.write(
        session.step(t, "ASSIGNED", {
          ...assignment,
          hold: "DECIDE",
          reason: "START_NOT_RECORDED",
        }),
      );
    session.calls++;
    try {
      await agents.book.reserve(
        prepared.intent,
        () => [
          run.funds.update("RESERVED", t, request.attemptId, session.owner),
          session.step(t, remediates ? "REMEDIATING" : "IN_PROGRESS", {
            ...assignment,
            run: request.run,
            reason: null,
            started: Date.now(),
            pausedBeforeMs: run.funds.paused(),
            deadlineMs: t.agent.wallMs + agentMarginMs,
          }),
        ],
        run.lease,
      );
      // Both persistence calls yield. Keep an interrupted reservation for
      // reconciliation if the original authorization no longer applies.
      run.recheck();
      await agents.book.dispatched(request.run, run.lease);
      run.recheck();
      await this.record(t, request.run, await this.call(prepared));
    } finally {
      session.calls--;
    }
    return true;
  }
  private async prepare(request: Unchained, supervision: AgentSupervision) {
    const complete = this.start.complete(request);
    return typeof complete === "string"
      ? { refusal: complete }
      : this.agents.tasks.prepare(complete, supervision);
  }
  // The task keeps its place and the mission can continue without it. Only a
  // policy denial ends the task.
  private refuse(t: Task, reason: string, assignment: Data) {
    const { session } = this;
    const { state, hold } = session.task(t);
    session.refusals.push({ task: t.id, reason });
    const denied = reason === "POLICY_DENY";
    // A denial that came with other rules stops the mission, not this task.
    if (denied) session.admitted.recheck();
    const waits = {
      reason,
      hold: reason === "UNRESOLVED_COST" ? "SETTLE_COST" : "DECIDE",
    };
    // These stay as they are. The next resume asks again.
    if (state === "REVIEWING") return false;
    if (state === "ASSIGNED" && hold && !denied) {
      if (reason !== this.start.pending(t)?.reason) session.holdAgain(t, waits);
      return false;
    }
    session.write(
      denied || state === "ASSIGNED"
        ? session.step(t, "BLOCKED", { reason })
        : session.step(t, "ASSIGNED", {
            ...assignment,
            ...waits,
          }),
    );
    return false;
  }

  private async call(prepared: PreparedRun): Promise<RunResult> {
    try {
      return await this.supervised((supervision) =>
        this.agents.tasks.execute(prepared, supervision),
      );
    } catch {
      // The process may have run, so its cost is unknown.
      return {
        status: "INCONCLUSIVE",
        reason: "RUNNER_FAILED",
        costBasis: "UNKNOWN",
        costMicroUsd: null,
        diffDigest: null,
        observed: {},
      };
    }
  }
  // Keeps the lease while waiting. An ordinary pause waits for the work. Only
  // an explicit cancellation or a lost lease ends it early.
  private async supervised<T>(work: (guard: AgentSupervision) => Promise<T>) {
    const end = new AbortController();
    const { db, lease, pause } = this.run;
    const interval = 1000;
    const reserve = 5000 + interval; // One SQLite busy timeout and one tick.
    // A reader can delay COMMIT. Observe the fence every tick, but write
    // only when half the confirmed lease is spent. A read never buys time.
    const renew = () => {
      const elapsed = performance.now() + lease.ttl;
      const utc = Date.now() + lease.ttl;
      this.session.heartbeat();
      const confirmed = performance.now() + db.leaseRemaining(lease);
      return () =>
        Math.min(Math.min(elapsed, confirmed) - performance.now(), utc - Date.now());
    };
    check(!pause.cancelled() && db.leaseRemaining(lease) > 0, "Agent start interrupted");
    let left = renew();
    check(left() > reserve && !pause.cancelled(), "Agent start interrupted");
    // Cancellation stops launches. Only a still-confirmed writer may
    // reconcile the terminated process and remove sensitive copies.
    let owned = true;
    const lost = () => {
      owned = false;
      end.abort();
    };
    const timer = setInterval(() => {
      if (end.signal.aborted) return;
      try {
        if (left() <= reserve) return lost();
        if (pause.cancelled()) return end.abort();
        const remaining = Math.min(db.leaseRemaining(lease), left());
        if (remaining <= reserve) return lost();
        if (remaining <= lease.ttl / 2) left = renew();
        if (left() <= reserve) return lost();
        if (pause.cancelled()) end.abort();
      } catch {
        lost();
      }
    }, interval);
    const checkOwner = () => {
      try {
        check(
          owned &&
            left() > reserve &&
            db.leaseRemaining(lease) > reserve &&
            left() > reserve,
          "Agent ownership unconfirmed",
        );
      } catch (error) {
        // A later successful read must not revive a refused attempt.
        lost();
        throw error;
      }
    };
    const beforeSpawn = () => {
      // Setup may have blocked the timer. Never renew to make a late
      // launch eligible. A normal pause drains an already started process.
      check(!end.signal.aborted && left() > reserve, "Agent start interrupted");
      this.run.recheck();
      checkOwner();
      check(!pause.present() && left() > reserve, "Agent start interrupted");
    };
    try {
      return await work({ signal: end.signal, checkOwner, beforeSpawn });
    } finally {
      clearInterval(timer);
      lost();
    }
  }

  private async record(t: AgentTask, id: string, result: RunResult) {
    const { funds, lease } = this.run;
    const attempt: string = this.session.task(t).attemptId;
    await this.agents.book.settle(
      id,
      result,
      () => [
        // A takeover has already closed the reservation of a dead owner.
        ...(funds.current().attempts[attempt]?.status === "RESERVED"
          ? [
              funds.update(
                result.status === "REVIEW_REQUIRED" ? "OBSERVED" : "UNMET",
                t,
                attempt,
              ),
            ]
          : []),
        this.outcome(t, result),
      ],
      lease,
    );
  }
  private outcome(t: AgentTask, result: RunResult) {
    const { status } = result;
    // Preserve the actual receipt and metering. If admission drifted, hold
    // the task for reconciliation instead of advancing or switching providers.
    let eligible = true;
    try {
      this.run.recheck();
    } catch {
      eligible = false;
    }
    const receipt = { ...result.observed, ...result };
    const next = following(
      {
        ...receipt,
        ...(!eligible && !leakedLogin(receipt) && {
          status: "INCONCLUSIVE",
          reason: "ADMISSION_CHANGED",
        }),
      },
      this.session.task(t).provider,
      this.start.choices(t),
      attemptsLeft(this.session.task(t), this.run.loop),
    );
    const hold = next.decision === "HOLD" ? next.hold : null;
    const remediated = this.state(t) === "REMEDIATING";
    const state = remediated
      ? "REVIEWING"
      : hold === "REVIEW"
        ? "IMPLEMENTED"
        : next.decision === "STOP"
          ? "BLOCKED"
          : "RETRYING";
    return this.session.step(t, state, {
      reason: next.reason,
      nextProvider: "provider" in next ? next.provider : null,
      // From here only an operator decision can continue.
      hold: remediated ? (hold ?? "DECIDE") : hold,
      // An earlier build compares these two and refuses to complete the task.
      expected: accepted,
      actual: status,
    });
  }
}
