import { randomUUID } from "node:crypto";
import {
  agentMarginMs,
  isAgentTask,
  type AgentLimits,
  type AgentSupport,
  type AgentTask,
  type PreparedRun,
  type RunRequest,
  type RunResult,
  type TaskExecutor,
} from "../domain/execution.js";
import type { Data } from "../domain/record.js";
import type { Task } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import { answerTo, pending } from "./decision.js";
import {
  afterRefusal,
  exhausted,
  firstProvider,
  following,
  type Choices,
} from "./failover.js";
import { acceptedInputs } from "./inputs.js";
import type { MissionSession } from "./session.js";

const accepted = "REVIEW_ACCEPTED";
const micro = (usd: number | undefined) =>
  usd === undefined ? null : Math.round(usd * 1e6);

// The accepted diffs are looked up at the last moment before a start.
type Unchained = Omit<RunRequest, "inputs">;

export const runId = (attemptId: string, leg: number) =>
  "run-" + digest(attemptId + "/" + leg).slice(0, 24);

// Runs one agent task. Dispatch decides how many run together. The runs in the
// journal decide what may start: a crash and a normal return continue from the
// same records.
export class AgentExecutor implements TaskExecutor {
  private readonly run: Admitted;
  constructor(
    private readonly session: MissionSession,
    private readonly agents: AgentSupport,
  ) {
    this.run = session.admitted;
  }
  get limits(): AgentLimits {
    // No stated limits: one call at a time, whatever its provider.
    const stated = this.agents.limits ?? { exclusive: () => true };
    return { ...stated, needsCall: (t) => this.needsCall(t) };
  }
  async execute(t: Task) {
    check(isAgentTask(t), "Agent task expected");
    this.session.requireDependencies(t);
    if (this.state(t) === "PENDING")
      this.session.write(this.session.step(t, "READY"));
    await this.recover(t);
    for (;;) {
      this.present(t);
      const waits = this.pending(t);
      const given = waits && answerTo(this.run.db.records, waits);
      if (given && given.answer !== "retry" && this.state(t) !== "READY")
        this.apply(t, given.subject, given.answer);
      this.finish(t);
      if (this.run.pause.present() || !this.needsCall(t)) return;
      if (!(await this.attempt(t, given?.subject ?? null))) return;
    }
  }
  private state(t: Task): string {
    return this.session.task(t).state;
  }
  private pending(t: Task) {
    return pending(this.run.db.records, this.run.records.name, t.id);
  }
  // Whether the task goes on to a provider now, or is there already. An answer
  // that only closes the task needs none, and neither does a missing one.
  private needsCall(t: Task) {
    const { state, hold } = this.session.task(t);
    const waits = this.pending(t);
    const answer = waits && answerTo(this.run.db.records, waits)?.answer;
    switch (state) {
      case "PENDING":
        return !t.decide;
      case "READY":
        return !hold || (!!answer && answer !== "reject");
      // A task held before its reservation tries again on every resume.
      case "ASSIGNED":
        return answer !== "reject";
      case "IN_PROGRESS":
      case "REMEDIATING":
        return true;
      case "RETRYING":
        return !hold || answer === "retry";
      case "IMPLEMENTED":
      case "REVIEWING":
        return answer === "retry";
      default:
        return false;
    }
  }
  private runs(): Data[] {
    const { db, records } = this.run;
    return [...db.records]
      .filter(([path]) => path.startsWith("operations/agent-runs/"))
      .map(([, { spec }]) => spec)
      .filter((spec) => spec.mission === records.name);
  }
  private choices(t: AgentTask): Choices {
    const { attempts } = this.run.funds.current();
    const own = this.runs().filter(
      (run) => attempts[run.attemptId]?.session === this.session.owner,
    );
    return {
      providers: t.agent.providers,
      consented: this.agents.tasks.consented(),
      exhausted: exhausted(own),
    };
  }
  private attemptsLeft(t: Task) {
    const { maxAttempts, costBudget } = this.run.loop;
    return this.session.task(t).attempt < Math.min(maxAttempts, costBudget);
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
  private apply(t: Task, decision: string, answer: string) {
    const { session } = this;
    if (this.state(t) !== "REVIEWING")
      return session.write(
        session.step(t, "BLOCKED", {
          decision,
          reason: "Rejected by the operator",
        }),
      );
    session.write(
      session.step(t, "VERIFYING", {
        decision,
        actual: answer === "accept" ? accepted : "REVIEW_REJECTED",
        validation:
          "operator review of the exact diff; not an independent approval",
      }),
    );
  }
  private finish(t: Task) {
    const { session } = this;
    const { state, actual } = session.task(t);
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
    const { request, assignment } = this.next(t, decision, other);
    const prepared = await this.supervised((signal) =>
      this.prepare(request, signal),
    );
    // Nothing is reserved yet, so a pause leaves no trace.
    if (run.pause.present()) return false;
    if (prepared.refusal !== null) {
      const { provider } = request;
      const next = afterRefusal(prepared.refusal, provider, this.choices(t));
      // An assigned attempt keeps the provider that its record names.
      return next.decision === "SWITCH" && this.state(t) !== "ASSIGNED"
        ? this.attempt(t, decision, next.provider)
        : this.refuse(t, prepared.refusal, assignment);
    }
    run.recheck();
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
      await agents.book.dispatched(request.run, run.lease);
      await this.record(t, request.run, await this.call(prepared));
    } finally {
      session.calls--;
    }
    return true;
  }
  private next(t: AgentTask, decision: string | null, other?: string) {
    const { run } = this;
    const task = this.session.task(t);
    // An assigned attempt that reserved nothing continues under its own ID.
    const continued = task.state === "ASSIGNED";
    const again = task.state === "RETRYING" && !task.hold;
    const attemptId: string = continued ? task.attemptId : randomUUID();
    // Without a hold, the last result already named the next provider.
    const leg: number = continued ? task.leg : again ? task.leg + 1 : 1;
    const provider: string =
      other ??
      (continued
        ? task.provider
        : again
          ? task.nextProvider
          : (firstProvider(this.choices(t)) ?? t.agent.providers[0]));
    const causedBy = continued
      ? task.causedBy
      : (decision ?? (again ? (task.run ?? null) : null));
    const request: Unchained = {
      run: runId(attemptId, leg),
      mission: run.records.name,
      task: t,
      ...{ attemptId, leg, provider, causedBy },
      baseRevision: run.mission.revision,
      ceilings: {
        taskMicroUsd: micro(t.agent.totalUsd),
        missionMicroUsd: micro(run.graph.budgetUsd),
      },
    };
    const assignment: Data = {
      ...{ attemptId, leg, provider, causedBy },
      attempt: continued ? task.attempt : task.attempt + 1,
      lockDigest: run.pins.digest,
      idempotencyKey: run.records.name + "/" + t.id,
      tool: "agent/" + provider,
      effort: "UNKNOWN",
      risk: "agent call in an isolated copy; its diff is never applied",
      ...(decision && !continued ? { decision } : {}),
    };
    return { request, assignment };
  }
  // Every condition of a start that costs nothing to check.
  private async prepare(request: Unchained, signal: AbortSignal) {
    const { run, agents } = this;
    const { agent } = request.task;
    const ready = agents.readiness?.(run.db, request.mission);
    if (ready && ready.status !== "APPROVED")
      return { refusal: ready.reason ?? "REQUEST_NOT_READY" };
    if (this.choices(request.task).exhausted.includes(request.provider))
      return { refusal: "NO_PROVIDER_LEFT" };
    if (
      !run.funds.available(request.attemptId) ||
      run.funds.remaining() < agent.wallMs + agentMarginMs
    )
      return { refusal: "MISSION_BUDGET_EXHAUSTED" };
    const { db, records, graph } = run;
    const inputs = acceptedInputs(db, records.name, graph, request.task);
    return typeof inputs === "string"
      ? { refusal: inputs }
      : agents.tasks.prepare({ ...request, inputs }, signal);
  }
  // The task keeps its place and the mission can continue without it. Only a
  // policy denial ends the task.
  private refuse(t: Task, reason: string, assignment: Data) {
    const { session } = this;
    const { state, hold } = session.task(t);
    session.refusals.push({ task: t.id, reason });
    const denied = reason === "POLICY_DENY";
    // These stay as they are. The next resume asks again.
    if (state === "REVIEWING" || (state === "ASSIGNED" && hold && !denied))
      return false;
    session.write(
      denied || state === "ASSIGNED"
        ? session.step(t, "BLOCKED", { reason })
        : session.step(t, "ASSIGNED", {
            ...assignment,
            reason,
            hold: reason === "UNRESOLVED_COST" ? "SETTLE_COST" : "DECIDE",
          }),
    );
    return false;
  }

  private async call(prepared: PreparedRun): Promise<RunResult> {
    try {
      return await this.supervised((signal) =>
        this.agents.tasks.execute(prepared, signal),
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
  private async supervised<T>(work: (signal: AbortSignal) => Promise<T>) {
    const end = new AbortController();
    const timer = setInterval(() => {
      try {
        this.session.heartbeat();
        if (this.run.pause.cancelled()) end.abort();
      } catch {
        end.abort();
      }
    }, 1000);
    try {
      return await work(end.signal);
    } finally {
      clearInterval(timer);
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
    const next = following(
      { ...result.observed, ...result },
      this.session.task(t).provider,
      this.choices(t),
      this.attemptsLeft(t),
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
