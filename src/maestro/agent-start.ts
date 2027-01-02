import { randomUUID } from "node:crypto";
import {
  agentMarginMs,
  agentSources,
  attemptMissing,
  isAgentTask,
  tasksBefore,
  type AgentSupport,
  type AgentTask,
  type RunRequest,
} from "../domain/execution.js";
import { chatRisk, isChatTask } from "../domain/chat.js";
import type { Data } from "../domain/record.js";
import type { Task } from "../graph/index.js";
import { digest } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import { answerTo, pending } from "./decision.js";
import {
  afterRefusal,
  exhausted,
  firstProvider,
  type Choices,
} from "./failover.js";
import { acceptedInputs } from "./inputs.js";

const micro = (usd: number | undefined) =>
  usd === undefined ? null : Math.round(usd * 1e6);

// The accepted diffs are looked up at the last moment before a start.
export type Unchained = Omit<RunRequest, "inputs">;

export const runId = (attemptId: string, leg: number) =>
  "run-" + digest(attemptId + "/" + leg).slice(0, 24);

// A running mission waits for these by itself.
export const passing = ["UNCAPPED_RUN_OPEN", "UNCAPPED_RUN_NEEDS_EXCLUSIVITY"];

export type Startable = Pick<
  Admitted,
  "db" | "records" | "funds" | "mission" | "graph" | "pins"
>;

// Reads whether an agent task may start, and with what. It writes nothing, so
// the executor and the drift check decide the same.
export class AgentStart {
  constructor(
    private readonly run: Startable,
    private readonly agents: AgentSupport,
    // The session that runs the tasks. Null outside a mission execution.
    private readonly owner: string | null,
  ) {}
  private task(t: Task) {
    return this.run.records.get("tasks/" + t.id);
  }
  // What the operator saw in the plan of this task.
  private shown(t: Task): Data | undefined {
    const { db, records } = this.run;
    const plan = db.records.get(records.base + "simulation.yaml")?.spec;
    return plan?.agentTasks?.find((a: Data) => a.task === t.id)?.lessons;
  }
  private lessons(t: Task): string[] {
    return (this.shown(t)?.sent ?? []).map((l: Data) => String(l.digest));
  }
  pending(t: Task) {
    return pending(this.run.db.records, this.run.records.name, t.id);
  }
  // Whether the task goes on to a provider now, or is there already. An answer
  // that only closes the task needs none, and neither does a missing one.
  needsCall(t: Task) {
    // The chat of an editor does the work, not a program that Squadron calls.
    if (isChatTask(t)) return false;
    const { state, hold } = this.task(t);
    if (attemptMissing(this.task(t))) return false;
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
  private follows(t: Task) {
    return tasksBefore(this.run.graph, t).map(({ id }) => id);
  }
  private runs(): Data[] {
    const { db, records } = this.run;
    return [...db.records]
      .filter(([path]) => path.startsWith("operations/agent-runs/"))
      .map(([, { spec }]) => spec)
      .filter((spec) => spec.mission === records.name);
  }
  choices(t: AgentTask): Choices {
    const { attempts } = this.run.funds.current();
    const own = this.runs().filter(
      (run) => attempts[run.attemptId]?.session === this.owner,
    );
    return {
      providers: t.agent.providers,
      consented: this.agents.tasks.consented(),
      exhausted: exhausted(own),
    };
  }
  next(t: AgentTask, decision: string | null, other?: string) {
    const { run } = this;
    const task = this.task(t);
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
      ...{ task: t, follows: this.follows(t) },
      ...{ attemptId, leg, provider, causedBy },
      baseRevision: run.mission.revision,
      lessons: this.lessons(t),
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
      risk: isChatTask(t)
        ? chatRisk
        : "agent call in an isolated copy; its diff is never applied",
      ...(decision && !continued ? { decision } : {}),
    };
    return { request, assignment };
  }
  // Every condition of a start that costs nothing to check.
  private refusal(request: Unchained): string | null {
    const { run, agents } = this;
    const { agent } = request.task;
    const ready = agents.readiness?.(run.db, request.mission);
    if (ready && ready.status !== "APPROVED")
      return ready.reason ?? "REQUEST_NOT_READY";
    if (this.choices(request.task).exhausted.includes(request.provider))
      return "NO_PROVIDER_LEFT";
    if (
      !run.funds.available(request.attemptId) ||
      run.funds.remaining() < agent.wallMs + agentMarginMs
    )
      return "MISSION_BUDGET_EXHAUSTED";
    return null;
  }
  // The request with its accepted diffs, or the reason to refuse the start.
  complete(request: Unchained): RunRequest | string {
    const refusal = this.refusal(request);
    if (refusal !== null) return refusal;
    const { db, records, graph } = this.run;
    const inputs = acceptedInputs(db, records.name, graph, request.task);
    return typeof inputs === "string" ? inputs : { ...request, inputs };
  }
  // Why each open agent task would wait if the mission continued now. Programs
  // and logins are not opened, and no context is selected.
  held(live: boolean): Record<string, string> {
    const found = this.run.graph.tasks.filter(isAgentTask).flatMap((t) => {
      const reason = this.waits(t, live);
      return reason === null || (live && passing.includes(reason))
        ? []
        : [[t.id, reason]];
    });
    return Object.fromEntries(found) as Record<string, string>;
  }
  // The accepted diffs that the task would start from, by the rule of its start,
  // and the tasks before it whose diff nobody accepted yet. An accepted task
  // stays in review until the next resume, so it counts here as complete.
  private foreseen(t: AgentTask) {
    const { db, records, graph } = this.run;
    const known = new Map(db.records);
    const sources = agentSources(graph, t);
    const depends = sources.filter((id) => {
      const path = records.base + "tasks/" + id + ".yaml";
      const entry = known.get(path)!;
      if (entry.spec.state === "COMPLETED") return true;
      const waits = pending(db.records, records.name, id);
      const given = waits && answerTo(db.records, waits);
      if (given?.answer !== "accept") return false;
      const spec = {
        ...entry.spec,
        state: "COMPLETED",
        decision: given.subject,
      };
      known.set(path, { ...entry, spec });
      return true;
    });
    const history = { records: known, events: db.events };
    const task = { ...t, depends };
    const inputs = acceptedInputs(history, records.name, graph, task);
    return {
      inputs,
      sources,
      missing: sources.filter((s) => !depends.includes(s)),
    };
  }
  // A lesson that the plan left out for its size was not shown as sent, so the
  // call counts it as not reviewed. Its first cause is the limit.
  private leftOut(t: Task, omitted: Record<string, number>) {
    const { NOT_REVIEWED: waiting = 0, ...others } = omitted;
    const limited = Math.min(this.shown(t)?.omitted?.LIMIT ?? 0, waiting);
    return {
      ...others,
      ...(limited ? { LIMIT: (others.LIMIT ?? 0) + limited } : {}),
      ...(waiting > limited ? { NOT_REVIEWED: waiting - limited } : {}),
    };
  }
  // The sizes of the next call, with the accepted diffs that exist now and only
  // the lessons that the plan showed.
  measured(t: AgentTask) {
    const { request } = this.next(t, null);
    const { provider, mission, follows, baseRevision, lessons } = request;
    const { inputs, sources, missing } = this.foreseen(t);
    const refused = typeof inputs === "string" ? inputs : null;
    const plan = this.agents.tasks.plan(t, provider, {
      ...{ mission, follows, baseRevision, lessons },
      inputs: typeof inputs === "string" ? [] : inputs,
    });
    const { lessons: sent } = plan;
    return {
      ...plan,
      ...(sent
        ? { lessons: { ...sent, omitted: this.leftOut(t, sent.omitted) } }
        : {}),
      blockers: refused ? [...plan.blockers, refused] : plan.blockers,
      startsFrom: sources,
      notCounted: refused ? sources : missing,
      unmeasured:
        plan.unmeasured ??
        refused ??
        (missing.length ? "DIFF_NOT_ACCEPTED" : undefined),
    };
  }
  // Every blocker of the next call, also while the task needs none. `held` names
  // the first one only, and that can hide one that concerns the whole mission.
  blockers(t: AgentTask): readonly string[] {
    const { provider, mission, follows } = this.next(t, null).request;
    return this.agents.tasks.plan(t, provider, { mission, follows }).blockers;
  }
  private waits(t: AgentTask, live: boolean): string | null {
    const { state, run } = this.task(t);
    if (["IN_PROGRESS", "REMEDIATING"].includes(state)) {
      // The next execution closes a call that was reserved and never started.
      const left = live ? null : this.agents.book.find(run);
      return left?.status === "DISPATCHED" ? "UNRESOLVED_COST" : null;
    }
    const open = this.pending(t);
    if (open?.reason === "SETTLE_COST_FIRST") return "UNRESOLVED_COST";
    if (!this.needsCall(t)) return null;
    const given = open && answerTo(this.run.db.records, open);
    const { inputs } = this.foreseen(t);
    for (let other: string | undefined; ;) {
      const { request } = this.next(t, given?.subject ?? null, other);
      const refusal =
        this.refusal(request) ??
        (typeof inputs === "string"
          ? inputs
          : this.agents.tasks.refusal({ ...request, inputs }));
      if (refusal === null) return null;
      const next = afterRefusal(refusal, request.provider, this.choices(t));
      if (next.decision !== "SWITCH" || state === "ASSIGNED") return refusal;
      other = next.provider;
    }
  }
}
