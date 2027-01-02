import { randomUUID } from "node:crypto";
import { budget, refusedPlan, simulate } from "../assurance/planning.js";
import {
  isAgentTask,
  lessonsReceived,
  summaryReceived,
  withoutText,
  runPath,
  type AgentSupport,
} from "../domain/execution.js";
import type {
  Change,
  Lease,
  LeaseAdmission,
  MissionJournal,
} from "../domain/journal.js";
import { entry, type Data, type Entry } from "../domain/record.js";
import { audit, enforce, readsGit, withheld } from "../governance/index.js";
import { schedule, type Graph, type Task } from "../graph/index.js";
import { missionRegistry, requireSource } from "./source.js";
import { commit, projections } from "../intelligence/registry.js";
import { check, id, safe } from "../policies/files.js";
import { admit, type MissionRecords } from "./admission.js";
import { AgentExecutor } from "./agent-task.js";
import { agentRefusal } from "./capacity.js";
import { chatNow, pending, waiting } from "./decision.js";
import { dispatch, type DispatchHost } from "./dispatch.js";
import { NativeExecutor } from "./native.js";
import {
  advanceSignal,
  isService,
  PauseSignal,
  requestStop,
  type AdvanceSignal,
} from "./pause.js";
import { summarize, type Wait } from "./refill.js";
import { isBusy } from "../storage/busy.js";
import { reviewLoops } from "./review-loop.js";
import { MissionSession, starts } from "./session.js";

export const demo: Graph = {
  parallel: 3,
  tasks: [
    {
      id: "inventory",
      depends: [],
      writes: ["report"],
      action: "inventory",
      acceptance: "Count matches the pinned inventory",
    },
    {
      id: "digest",
      depends: ["inventory"],
      writes: ["summary"],
      action: "digest",
      acceptance: "Fingerprint matches the inventory",
    },
    {
      id: "settle",
      depends: ["inventory"],
      writes: [],
      action: "wait",
      ms: 250,
      acceptance: "Local timer elapsed",
    },
  ],
};
export const limits = {
  kind: "regression",
  maxAttempts: 3,
  maxNoProgress: 2,
  deadlineMs: 30000,
  costBudget: 3,
  exit: "matched local deterministic observation",
  cleanup: "release lease; no external mutations",
};
export type Loop = typeof limits;

const startingRefusal =
  "Another writer is active. If this mission is starting, retry the pause in a moment";

export class Maestro implements MissionRecords {
  readonly base: string;
  readonly flag: string;
  readonly advance: AdvanceSignal;
  constructor(
    private readonly db: MissionJournal,
    readonly name: string,
    private readonly agents?: AgentSupport,
  ) {
    check(id(name).length <= 32, "Mission ID exceeds 32 characters");
    this.base = "missions/" + name + "/";
    this.flag = safe(db.root, ".squadron/pause-" + name);
    this.advance = advanceSignal(db.root, name);
  }
  get(key: string) {
    const v = this.db.records.get(this.base + key + ".yaml");
    check(v, "Missing " + key + " for " + this.name);
    return v.spec;
  }
  change(k: string, kind: string, data: Data, action?: string) {
    return this.db.change(
      this.base + k + ".yaml",
      kind,
      this.name + "-" + k.replaceAll("/", "-"),
      data,
      action,
    );
  }
  plan(
    graph: Graph = demo,
    loop = limits,
    expected?: ReturnType<typeof requireSource>,
  ) {
    const decision = enforce(this.db, "mission.plan", this.name, {
      mission: this.name,
    });
    const scope = { mission: this.name };
    requireSource(this.db, scope, decision, expected);
    enforce(this.db, "docs.read", this.name, { mission: this.name });
    const registry = missionRegistry(this.db, this.name, decision);
    const snapshot = registry.current;
    check(snapshot, "Run discover first");
    check(
      !this.db.records.has(this.base + "mission.yaml"),
      "Use a new mission ID or resume",
    );
    entry("DAG", "graph", graph);
    entry("Loop", "loop", loop);
    check(
      loop.maxAttempts <= 10 &&
        loop.maxNoProgress <= 5 &&
        loop.deadlineMs <= 60000 &&
        loop.costBudget <= 10,
      "Loop exceeds local limits",
    );
    const simulation = simulate(
      this.db,
      graph,
      loop,
      this.name,
      this.agents?.tasks,
    );
    const shown = simulation.agentTasks;
    const recorded = {
      ...simulation,
      ...(shown
        ? {
            agentTasks: shown.map(({ summary, ...rest }) => ({
              ...rest,
              ...(summary ? { summary: withoutText(summary) } : {}),
            })),
          }
        : {}),
    };
    requireSource(this.db, scope, decision);
    if (simulation.status === "BLOCKED") {
      commit(this.db, [
        audit(this.db, decision),
        this.change("simulation", "Simulation", recorded),
      ]);
      return refusedPlan(simulation);
    }
    graph = { ...graph, parallel: simulation.parallel };
    const partition = schedule(graph);
    const changes: Change[] = [
      audit(this.db, decision),
      this.change("simulation", "Simulation", recorded),
      this.change("locks", "MissionLock", simulation.locks),
      this.change("mission", "Mission", {
        state: "PLANNING",
        fingerprint: snapshot.fingerprint,
        revision: snapshot.revision,
      }),
      this.change("dag", "DAG", { ...graph, ...partition }),
      this.change("loop", "Loop", loop),
    ];
    for (const t of graph.tasks)
      changes.push(
        this.change("tasks/" + t.id, "Task", {
          mission: this.name,
          task: t.id,
          state: "PENDING",
          attempt: 0,
          owner: "native-local",
          role: isAgentTask(t) ? "implementer" : "observer",
          effort: "LOW",
          risk: "read-only",
          acceptance: t.acceptance,
          objective: t.acceptance,
          inputs: ["pinned source inventory"],
          outputs: [t.action + " observation"],
          expectedEvidence: "local comparison and checkpoint",
          stop: "denial, drift, timeout or budget exhausted",
        }),
      );
    const projection = projections(this.db.root, this.db.records, registry);
    requireSource(this.db, scope, decision);
    commit(this.db, [...projection, ...changes]);
    return { ...partition, ...(shown ? { agentTasks: shown } : {}) };
  }
  // A retry copies the wait of its task, so count one start per session.
  private waits() {
    const found = new Map<string, Wait>();
    for (const { spec } of this.db.events) {
      const { wait, task } = spec.record.spec;
      if (
        wait &&
        starts.has(spec.record.spec.state) &&
        spec.path.startsWith(this.base + "tasks/")
      )
        found.set(task + "/" + wait.session, wait);
    }
    return [...found.values()];
  }
  // Once a task has a recorded call, that record says which lessons and facts
  // were sent. The plan only said which ones could be.
  private called({ lessons, summary, ...planned }: Data): Data {
    const { run } = this.get("tasks/" + planned.task);
    const spec = run && this.db.records.get(runPath(run))?.spec;
    const shown = spec ? lessonsReceived(spec) : lessons;
    const told = spec ? summaryReceived(spec) : summary;
    return {
      ...planned,
      ...(shown ? { lessons: shown } : {}),
      ...(told ? { summary: told } : {}),
    };
  }
  status() {
    const mission = this.get("mission"),
      dag = this.get("dag"),
      held = waiting(this.db.records, this.name, dag as Graph).map((w) => {
        const waits = pending(this.db.records, this.name, w.task);
        return { ...w, ...(waits ? chatNow(this.db.records, waits) : {}) };
      }),
      loops = reviewLoops(this.db.records, this.name),
      // A changed project stops the mission, so the plan still describes it.
      agentTasks = this.db.records.get(this.base + "simulation.yaml")?.spec
        .agentTasks;
    return {
      ...mission,
      ...(readsGit(this.db, this.name) ? {} : { revision: withheld }),
      state: mission.state,
      mission: this.name,
      tasks: (dag.tasks as Task[]).map((t) => this.get("tasks/" + t.id)),
      refill: summarize(this.waits()),
      vacancy:
        this.db.records.get("operations/budgets/" + this.name + ".yaml")?.spec
          .vacancy ?? null,
      ...(agentTasks
        ? { agentTasks: agentTasks.map((t: Data) => this.called(t)) }
        : {}),
      ...(held.length ? { waiting: held } : {}),
      ...(loops.length ? { loops } : {}),
    };
  }
  // Cancelling ends a running agent call, and its cost can stay unknown. An
  // ordinary pause waits for it.
  // `source` says who asks. See StopSource.
  pause(
    cancelAgents = false,
    source: unknown = cancelAgents ? "cancel" : "pause",
  ) {
    const running = this.get("mission").state === "RUNNING";
    check(running || this.advance.live(), "Mission is not running");
    enforce(this.db, "mission.pause", this.name, { mission: this.name });
    const kind = cancelAgents ? "cancel" : "pause";
    const requested = {
      status: "PAUSE_REQUESTED",
      ...(cancelAgents ? { agentCalls: "CANCELLING" } : {}),
    };
    // It reads the request during its current step and before the next one. The
    // mission can run in another process, so that one gets the request too.
    // A service that ends stops only what it runs itself.
    const advancing = !isService(source) && this.advance.request(kind);
    // Only the live executor of this mission can record the request.
    const writer = this.db.writerStatus();
    const live = !!writer && writer.expires > Date.now();
    const owned =
      running && live && writer.owner === this.get("mission").session;
    if (advancing && !owned) {
      check(!live || this.knows(String(writer.owner)), startingRefusal);
      return requested;
    }
    check(running, "Mission is not running");
    check(
      writer && writer.expires > Date.now(),
      "No live executor to pause. The mission stays stopped until you use mission resume, unless a restarted supervisor recovers one that it had claimed",
    );
    check(writer.owner === this.get("mission").session, startingRefusal);
    requestStop(this.flag, source);
    return requested;
  }
  // Whether this lease cannot be a run of this mission that is still starting
  // in another process. Such a run would not read the request.
  private knows(owner: string) {
    if (this.get("mission").state === "FINISHED") return true;
    if (this.advance.claimed(owner)) return true;
    // The record of this mission names a run that took over before it is RUNNING.
    return [...this.db.records].some(
      ([path, { kind, spec }]) =>
        kind === "Mission" &&
        path !== this.base + "mission.yaml" &&
        spec.session === owner,
    );
  }
  private host(session: MissionSession): DispatchHost {
    const native = new NativeExecutor(session);
    const agents = this.agents && new AgentExecutor(session, this.agents);
    return {
      slots: session.slots,
      record: (t) => session.task(t),
      execute: async (t) => {
        if (!session.answered(t)) return;
        // Without an agent the native executor refuses the handoff.
        await (agents && isAgentTask(t) ? agents : native).execute(t);
      },
      interrupted: () => session.admitted.pause.present(),
      checkpoint: (wave) => session.checkpoint("WAVE", [], wave),
      refusal: (t, active, barred) =>
        agents ? agentRefusal(t, active, barred, agents.limits) : null,
      explain: (vacancy) => session.explain(vacancy),
    };
  }
  async run(
    resume = false,
    onLease?: (lease: Lease) => void,
    admission?: LeaseAdmission,
    controlReceipt?: Entry,
    expected?: ReturnType<typeof requireSource>,
    onServicePause?: (lease: Lease) => Promise<void>,
  ) {
    const db = this.db;
    const scope = { mission: this.name };
    const binding = requireSource(db, scope, expected);
    const funds = budget(db, this.name);
    await admission?.turn();
    db.project();
    await admission?.turn();
    const pause = new PauseSignal(this.flag, resume, this.advance);
    const owner = randomUUID();
    requireSource(db, scope, binding);
    this.advance.claim(owner);
    const lease = db.lease(owner, 30000, admission);
    try {
      requireSource(db, scope, binding);
      const admitted = admit(
        { db, records: this, lease, funds, pause, resume, agents: this.agents },
        onLease,
        controlReceipt,
        binding,
      );
      const session = new MissionSession(admitted);
      if (admitted.mission.state === "VERIFYING") {
        session.finalize();
        return this.status();
      }
      session.open();
      try {
        const outcome = await dispatch(admitted.graph, this.host(session));
        if (
          onServicePause &&
          pause.present() &&
          pause.source().origin === "SERVICE"
        ) {
          await onServicePause(lease);
          check(pause.present(), "Service pause disappeared");
        }
        // Read the actual stop source only when the suspension is recorded.
        session.close(outcome);
      } catch (error) {
        // Decided by the rules, because a denied action or an unreadable policy
        // reports its own error. Only the stop is recorded, and nothing starts.
        if (this.get("mission").state === "RUNNING")
          try {
            admitted.recheck();
          } catch {
            try {
              session.rulesChanged();
            } catch {
              // This writer may not record it. The first refusal stands.
            }
          }
        throw error;
      }
      const { refusals } = session;
      return {
        ...this.status(),
        ...(refusals.length ? { refusals } : {}),
      };
    } catch (error) {
      if (!isBusy(error)) throw error;
      throw new Error(
        this.get("mission").state === "PLANNING"
          ? "Another process kept the journal locked for too long. Nothing ran. Repeat mission run"
          : "Another process kept the journal locked for too long, so the mission stopped. Finished work is kept. Close that process and use mission resume soon, because a step that was running keeps its time limit",
        { cause: error },
      );
    } finally {
      try {
        db.release(lease);
      } catch (error) {
        // The lease ends by itself.
        if (!isBusy(error)) throw error;
      }
    }
  }
}
