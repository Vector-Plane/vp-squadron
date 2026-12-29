import { continuityView, unresolvedCommands } from "../domain/continuity.js";
import { dispatch, missingWaveCheckpoints } from "./dispatch.js";
import { budget, lock, simulate } from "../assurance/planning.js";
import { enforce, decide, audit } from "../governance/index.js";
import {
  collect,
  commit,
  consultation,
  packChange,
  projections,
  select,
  settings,
} from "../intelligence/registry.js";
import { route } from "../agents/index.js";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Change,
  Lease,
  LeaseAdmission,
  MissionJournal,
} from "../domain/journal.js";
import { entry, type Data, type Entry } from "../domain/record.js";
import { safe, check, atomic, id } from "../policies/files.js";
import { discover } from "../discovery/index.js";
import { schedule, transition, type Graph, type Task } from "../graph/index.js";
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
const inventory = "discovery/inventory.yaml";
export class Maestro {
  readonly base: string;
  readonly flag: string;
  constructor(
    private readonly db: MissionJournal,
    readonly name: string,
  ) {
    check(id(name).length <= 32, "Mission ID exceeds 32 characters");
    this.base = "missions/" + name + "/";
    this.flag = safe(db.root, ".squadron/pause-" + name);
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
  plan(graph: Graph = demo, loop = limits) {
    const decision = enforce(this.db, "mission.plan", this.name, {
      mission: this.name,
    });
    enforce(this.db, "inventory", this.name, { mission: this.name });
    enforce(this.db, "docs.read", this.name, { mission: this.name });
    const registry = collect(this.db.root, this.db.records);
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
    const simulation = simulate(this.db, graph, loop, this.name);
    if (simulation.status === "BLOCKED") {
      commit(this.db, [
        audit(this.db, decision),
        this.change("simulation", "Simulation", simulation),
      ]);
      return simulation;
    }
    graph = { ...graph, parallel: simulation.parallel };
    const partition = schedule(graph);
    const changes: Change[] = [
      audit(this.db, decision),
      this.change("simulation", "Simulation", simulation),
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
          role: "observer",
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
    commit(this.db, [
      ...projections(this.db.root, this.db.records, registry),
      ...changes,
    ]);
    return partition;
  }
  status() {
    const mission = this.get("mission"),
      dag = this.get("dag");
    return {
      ...mission,
      state: mission.state,
      mission: this.name,
      tasks: (dag.tasks as Task[]).map((t) => this.get("tasks/" + t.id)),
    };
  }
  pause() {
    check(this.get("mission").state === "RUNNING", "Mission is not running");
    enforce(this.db, "mission.pause", this.name, { mission: this.name });
    // Only the live executor of this mission can record the request.
    const writer = this.db.writerStatus();
    check(
      writer && writer.expires > Date.now(),
      "No live executor to pause. Nothing is running now. A restarted supervisor can still recover a mission that it had claimed",
    );
    check(
      writer.owner === this.get("mission").session,
      "Another writer is active. If this mission is starting, retry the pause in a moment",
    );
    atomic(this.flag, "pause");
    return { status: "PAUSE_REQUESTED" };
  }
  // Rewriting or replacing the file makes a new request.
  private pauseRequest() {
    const file = lstatSync(this.flag, { bigint: true, throwIfNoEntry: false });
    return file && file.ino + ":" + file.ctimeNs;
  }
  async run(
    resume = false,
    onLease?: (lease: Lease) => void,
    admission?: LeaseAdmission,
    controlReceipt?: Entry,
  ) {
    const db = this.db;
    const funds = budget(db, this.name);
    db.project();
    // A request seen before this lease could only address an earlier executor.
    // An explicit resume supersedes it. Any other request still stops this one.
    const superseded = resume ? this.pauseRequest() : undefined;
    const pausing = () => {
      const request = this.pauseRequest();
      return request !== undefined && request !== superseded;
    };
    const lease = db.lease(randomUUID(), 30000, admission);
    let session = lease.owner;
    try {
      db.current();
      const mission = this.get("mission"),
        graph = this.get("dag") as Graph,
        loop = this.get("loop") as typeof limits;
      const refusal = resume
        ? continuityView(db)(this.name).resumeRefusal
        : null;
      check(
        resume ? refusal !== "MISSION_STATE" : mission.state === "PLANNING",
        "Check mission state or use resume",
      );
      const decision = enforce(
        db,
        resume ? "mission.resume" : "mission.run",
        this.name,
        { mission: this.name },
      );
      enforce(db, "inventory", this.name, { mission: this.name });
      enforce(db, "docs.read", this.name, { mission: this.name });
      if (resume) {
        check(
          refusal !== "TASK_BLOCKED",
          "Escalated. Review the blocker and create a new mission ID",
        );
        check(
          !refusal,
          "Checkpoint missing, stale or incomplete. Reconcile before resume",
        );
      }
      check(
        !pausing(),
        resume
          ? "Pause requested while the mission was starting. Nothing ran. Use mission resume to continue"
          : "Pending pause requires reconciliation",
      );
      if (controlReceipt)
        check(
          controlReceipt === db.events.at(-1)?.spec.record &&
            controlReceipt.spec.category === "control-command" &&
            controlReceipt.spec.status === "PENDING" &&
            controlReceipt.spec.mission === this.name &&
            controlReceipt.spec.action === (resume ? "resume" : "run"),
          "Mismatched command receipt",
        );
      check(
        unresolvedCommands(db.records, this.name, controlReceipt) === 0,
        "Unresolved command. Check mission status. Use mission resume to take over an interrupted run, or restart the supervisor or Control Center that issued it. Use recovery settle for a receipt from an imported copy",
      );
      check(
        funds.remaining() > 0,
        "Mission wall budget exhausted. Review scope and replan.",
      );
      const pins = this.get("locks");
      const recheck = () => {
        enforce(db, "inventory", this.name, { mission: this.name });
        enforce(db, "docs.read", this.name, { mission: this.name });
        const live = lock(db, graph, this.name);
        check(
          live.status === "RESOLVED" && pins.digest === live.digest,
          "Locked skill, plugin or policy changed. Reconcile and replan.",
        );
      };
      recheck();
      const prior = db.records.get(inventory)?.spec;
      const registry = collect(db.root, db.records);
      const max = settings(db.root).maxPackItems;
      db.heartbeat(lease, 30000);
      check(
        prior &&
          prior.revision === mission.revision &&
          registry.current.revision === mission.revision &&
          registry.current.fingerprint === mission.fingerprint &&
          prior.fingerprint === mission.fingerprint,
        "Workspace drift. Reconcile and plan a new mission",
      );
      check(
        !pausing() && funds.remaining() > 0,
        "Admission expired or paused. Nothing ran. Check mission status before mission resume",
      );
      recheck();
      onLease?.(lease);
      db.commit(
        [
          audit(db, decision),
          // Keep a pause open until the mission itself leaves SUSPENDED.
          // An interrupted admission must not start the clock.
          funds.update(
            !resume
              ? "PREFLIGHT"
              : funds.current().status === "SUSPENDED"
                ? "SUSPENDED"
                : "RECOVERING",
          ),
        ],
        lease,
      );
      if (superseded && this.pauseRequest() === superseded)
        unlinkSync(this.flag);
      commit(db, projections(db.root, db.records, registry), lease);
      const routing = route({ role: "discovery", effort: "LOW" });
      check(
        routing.selected === "local-ast",
        "Local inventory qualification unavailable; export a handoff",
      );
      const write = (...changes: Change[]) => db.commit(changes, lease);
      const move = (state: string) => {
        const current = this.get("mission");
        return this.change(
          "mission",
          "Mission",
          {
            ...current,
            state: transition(current.state, state, "mission"),
            session,
          },
          "MISSION_" + state,
        );
      };
      const track = (state: string) => {
        const key = "sessions/" + session;
        const before = db.records.get(this.base + key + ".yaml");
        return this.change(
          key,
          "Session",
          {
            state: before
              ? transition(before.spec.state, state, "session")
              : state,
            mission: this.name,
            executor: "local-read-only",
            routing,
            session,
          },
          "SESSION_" + state,
        );
      };
      const task = (t: Task) => this.get("tasks/" + t.id);
      // Pauses before the first attempt belong to the mission, not this task.
      const spent = (t: Task) =>
        Math.max(
          0,
          Date.now() -
            task(t).started -
            (funds.paused() - (task(t).pausedBeforeMs ?? 0)),
        );
      // An attempt stopped by a recorded pause continues when resumed. The commit
      // that interrupted it tells a pause from a crash, also in older journals.
      const paused = (t: Task) => {
        const { attemptId } = task(t);
        const held = funds.current().attempts[attemptId];
        if (held?.status !== "INTERRUPTED") return false;
        const cause = db.events.find(({ spec: { record } }) => {
          const a =
            record.kind === "Budget" &&
            record.spec.mission === this.name &&
            record.spec.attempts[attemptId];
          return a && a.status === "INTERRUPTED" && a.ended === held.ended;
        });
        return cause?.spec.record.spec.status === "SUSPENDED";
      };
      const step = (t: Task, state: string, extra: Data = {}) =>
        this.change(
          "tasks/" + t.id,
          "Task",
          {
            ...task(t),
            state: transition(task(t).state, state, "task"),
            session,
            ...extra,
          },
          "TASK_" + state,
        );
      // Publish a transition and its checkpoint together. A separate commit
      // would leave a window where a crash strands the mission.
      const checkpoint = (
        reason: string,
        changes: Change[] = [],
        waveIndex?: number,
      ) => {
        const priorCheckpoint = db.events.findLast((e) =>
          e.spec.path.startsWith(this.base + "checkpoints/"),
        );
        db.commit(changes, lease, ({ records, sequence, head }) => {
          const attempts = graph.tasks.map(
            (t) => records.get(this.base + "tasks/" + t.id + ".yaml")!.spec,
          );
          const completed = attempts
            .filter((t) => t.state === "COMPLETED")
            .map((t) => t.task);
          return this.change(
            "checkpoints/" + sequence,
            "Checkpoint",
            {
              session,
              mission: this.name,
              cutVersion: 1,
              sequence,
              parent: priorCheckpoint?.spec.record.metadata.id ?? null,
              reason,
              ...(waveIndex === undefined ? {} : { waveIndex }),
              fingerprint: mission.fingerprint,
              revision: mission.revision,
              head,
              lease,
              executor: "native-local",
              model: null,
              protocol: "3.0.0",
              completed,
              pending: graph.tasks
                .filter((t) => !completed.includes(t.id))
                .map((t) => t.id),
              ambiguous: [],
              budget: loop,
              lockDigest: pins.digest,
              resourceUsage: records.get(
                "operations/budgets/" + this.name + ".yaml",
              )!.spec,
              attempts,
              next:
                completed.length === graph.tasks.length
                  ? "review"
                  : "reconcile and resume",
            },
            "CHECKPOINT_CREATED",
          );
        });
      };
      const recoverWaves = () => {
        const history = db.events
          .filter(
            (e) =>
              e.spec.path.startsWith(this.base + "checkpoints/") &&
              e.spec.record.spec.reason === "WAVE",
          )
          .map((e) => e.spec.record.spec);
        for (const index of missingWaveCheckpoints(
          graph,
          (t) => task(t).state === "COMPLETED",
          history,
        )) {
          checkpoint("WAVE", [], index);
        }
      };
      if (resume) {
        if (mission.state === "VERIFYING") {
          check(
            graph.tasks.every((t) => task(t).state === "COMPLETED"),
            "Incomplete final verification",
          );
          session = mission.session;
          recoverWaves();
          const key = "sessions/" + session,
            old = this.get(key);
          if (funds.remaining() <= 0) {
            checkpoint("BUDGET_EXHAUSTED", [
              move("BLOCKED"),
              track("FAILED"),
              funds.update("BLOCKED"),
            ]);
            return this.status();
          }
          recheck();
          checkpoint("RECOVERED_FINALIZATION", [
            move("FINISHED"),
            funds.update("FINISHED"),
            this.change(
              key,
              "Session",
              { ...old, state: transition(old.state, "COMPLETED", "session") },
              "SESSION_COMPLETED",
            ),
          ]);
          return this.status();
        }
      }
      const takeover: Change[] = [];
      if (mission.state === "RUNNING") {
        const key = "sessions/" + mission.session,
          old = this.get(key);
        takeover.push(
          this.change(
            key,
            "Session",
            {
              ...old,
              state: transition(old.state, "INTERRUPTED", "session"),
            },
            "SESSION_INTERRUPTED",
          ),
          move("SUSPENDED"),
        );
      }
      // A record changes once per commit, so a crash can still fall here.
      // The records of this commit and their order are a contract. continuityView
      // recognizes exactly this shape as INTERRUPTED. Update its table with it.
      write(...takeover, track("CREATED"));
      checkpoint(resume ? "RECOVERY_COMPLETED" : "START", [
        move("RUNNING"),
        track("ACTIVE"),
        funds.update(resume ? "RECOVERING" : "ACTIVE"),
      ]);
      if (resume) recoverWaves();
      const interrupted = () => existsSync(this.flag);
      async function sleep(ms: number) {
        const end = performance.now() + ms;
        while (performance.now() < end && !interrupted()) {
          await delay(Math.min(250, Math.ceil(end - performance.now())));
          db.heartbeat(lease);
        }
      }
      const execute = async (t: Task) => {
        check(
          t.depends.every((d) => this.get("tasks/" + d).state === "COMPLETED"),
          "Dependency violation",
        );
        if (task(t).state === "PENDING") write(step(t, "READY"));
        if (task(t).state === "IN_PROGRESS") write(step(t, "RETRYING"));
        if (task(t).state === "BLOCKED") return;
        if (
          task(t).state === "RETRYING" &&
          !paused(t) &&
          task(t).attempt >= Math.min(loop.costBudget, loop.maxAttempts)
        ) {
          write(step(t, "BLOCKED"));
          return;
        }
        while (["READY", "RETRYING", "ASSIGNED"].includes(task(t).state)) {
          const continued = task(t).state === "RETRYING" && paused(t);
          const attemptId =
            continued || task(t).state === "ASSIGNED"
              ? task(t).attemptId
              : randomUUID();
          const verdict = decide(db, t.action, t.id, {
            actor: "native-local",
            task: t.id,
            mission: this.name,
            component: t.component,
            attempt: attemptId,
          });
          if (!funds.available(attemptId) || verdict.decision !== "ALLOW") {
            write(
              audit(db, verdict),
              step(t, "BLOCKED", {
                reason:
                  verdict.decision === "ALLOW"
                    ? "Mission budget exhausted"
                    : "Capability denied",
              }),
            );
            return;
          }
          recheck();
          const material = select(registry, {
            component: t.component,
            technology: t.technology,
            version: t.version,
          });
          const pack = consultation(
            this.name + "/" + t.id,
            t.topic ?? "runtime api " + t.action,
            registry.sources,
            material,
            max,
          );
          if (
            t.technology &&
            (!material.length || (t.topic && !pack.lexicalHit))
          )
            pack.status = "BLOCKED";
          const doc = packChange(db, pack);
          if (task(t).state !== "ASSIGNED") {
            const selection =
              task(t).attempt === 0
                ? routing
                : route({ role: "discovery", effort: "LOW" });
            check(selection.selected, "No qualified local tool after retry");
            write(
              doc,
              audit(db, verdict),
              step(t, "ASSIGNED", {
                documentation: { id: doc.record.metadata.id, ...pack },
                attempt: task(t).attempt + (continued ? 0 : 1),
                attemptId,
                policyDecision: verdict.id,
                lockDigest: pins.digest,
                idempotencyKey: this.name + "/" + t.id,
                reason:
                  t.action === "inventory"
                    ? selection.rationale
                    : "only built-in deterministic observer; no model call",
                tool:
                  t.action === "inventory"
                    ? selection.selected
                    : "native-local",
                started: task(t).started ?? Date.now(),
                pausedBeforeMs: task(t).started
                  ? (task(t).pausedBeforeMs ?? 0)
                  : funds.paused(),
              }),
            );
            write(
              funds.update("RESERVED", t, attemptId, session),
              step(t, "IN_PROGRESS"),
            );
          } else {
            write(
              doc,
              audit(db, verdict),
              funds.update("RESERVED", t, attemptId, session),
              step(t, "IN_PROGRESS", {
                policyDecision: verdict.id,
                documentation: { id: doc.record.metadata.id, ...pack },
              }),
            );
          }
          if (t.technology && task(t).documentation?.status !== "VERIFIED") {
            write(
              funds.update("REJECTED", t, attemptId),
              step(t, "BLOCKED", {
                reason: "Matching version evidence required",
              }),
            );
            return;
          }
          const remaining = Math.min(
            funds.remaining(),
            loop.deadlineMs - spent(t),
          );
          if (t.action === "wait") await sleep(Math.min(t.ms ?? 0, remaining));
          if (interrupted()) return;
          db.heartbeat(lease);
          enforce(db, t.action, t.id, {
            actor: "native-local",
            task: t.id,
            mission: this.name,
            component: t.component,
            attempt: attemptId,
          });
          if (funds.remaining() <= 0 || spent(t) >= loop.deadlineMs) {
            write(
              funds.update("UNMET", t, attemptId),
              step(t, "BLOCKED", {
                reason: "Deadline reached before observation",
              }),
            );
            return;
          }
          const observation =
            t.action === "inventory" || t.action === "digest"
              ? discover(db.root)
              : undefined;
          const actual =
            t.action === "inventory"
              ? String(observation?.files.length)
              : t.action === "digest"
                ? observation?.fingerprint
                : t.action === "wait"
                  ? "elapsed"
                  : "unknown";
          const expected =
            t.action === "inventory"
              ? String(prior.coverage.eligible)
              : t.action === "digest"
                ? mission.fingerprint
                : "elapsed";
          const timeout = funds.remaining() <= 0 || spent(t) >= loop.deadlineMs;
          if (
            !timeout &&
            actual === expected &&
            (!Object.hasOwn(t, "expected") || actual === t.expected)
          ) {
            write(
              funds.update("OBSERVED", t, attemptId),
              step(t, "IMPLEMENTED", { actual, expected }),
            );
            break;
          }
          const stale = task(t).actual === actual ? task(t).stale + 1 : 0;
          const stop =
            t.action === "handoff" ||
            timeout ||
            stale >= loop.maxNoProgress ||
            task(t).attempt >= Math.min(loop.maxAttempts, loop.costBudget);
          write(
            funds.update("UNMET", t, attemptId),
            step(t, stop ? "BLOCKED" : "RETRYING", {
              actual,
              stale,
              reason:
                t.action === "handoff"
                  ? "manual intervention required"
                  : timeout
                    ? "deadline"
                    : "unmet observation",
            }),
          );
          if (stop) return;
          await sleep(
            50 * 2 ** Math.min(task(t).attempt, 4) + Math.random() * 30,
          );
          if (interrupted()) return;
        }
        for (const [a, b] of [
          ["IMPLEMENTED", "REVIEWING"],
          ["REVIEWING", "VERIFYING"],
          ["VERIFYING", "VERIFIED"],
          ["VERIFIED", "COMPLETED"],
        ]) {
          if (task(t).state === a) {
            check(
              task(t).actual === task(t).expected,
              "Local invariant changed",
            );
            write(
              step(t, b, {
                validation: "mechanical only; independent approval separate",
              }),
            );
          }
        }
      };
      const complete = await dispatch(
        graph,
        (t) => task(t).state,
        execute,
        interrupted,
        (wave) => checkpoint("WAVE", [], wave),
      );
      if (interrupted()) {
        checkpoint("PAUSED", [
          move("SUSPENDED"),
          track("PAUSED"),
          funds.update("SUSPENDED"),
        ]);
        unlinkSync(this.flag);
        return this.status();
      }
      if (!complete) {
        checkpoint("ESCALATED", [
          move("BLOCKED"),
          track("FAILED"),
          funds.update("BLOCKED"),
        ]);
        return this.status();
      }
      recheck();
      write(move("VERIFYING"));
      const final = discover(db.root);
      check(
        final.revision === mission.revision &&
          final.fingerprint === mission.fingerprint,
        "Workspace drift during execution",
      );
      if (funds.remaining() <= 0) {
        checkpoint("BUDGET_EXHAUSTED", [
          move("BLOCKED"),
          track("FAILED"),
          funds.update("BLOCKED"),
        ]);
        return this.status();
      }
      recheck();
      checkpoint("FINISHED", [
        move("FINISHED"),
        track("COMPLETED"),
        funds.update("FINISHED"),
      ]);
      return this.status();
    } finally {
      db.release(lease);
    }
  }
}
