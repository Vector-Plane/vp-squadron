import { discover } from "../discovery/index.js";
import type { Change, MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import { transition, type Task } from "../graph/index.js";
import { check } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import { missingWaveCheckpoints, type Outcome } from "./dispatch.js";
import { SlotClock, type Vacancy } from "./refill.js";

// The states that begin work on a task. The second one repeats a reviewed run.
export const starts = new Set(["IN_PROGRESS", "REMEDIATING"]);

// Records what one admitted execution does to its mission, session and tasks.
export class MissionSession {
  private id: string;
  private readonly db: MissionJournal;
  readonly slots: SlotClock;
  constructor(readonly admitted: Admitted) {
    this.db = admitted.db;
    this.id = admitted.lease.owner;
    this.slots = new SlotClock(
      this.id,
      admitted.mission.state === "RUNNING",
      admitted.funds.current().vacancy ?? null,
    );
  }
  get owner() {
    return this.id;
  }
  task(t: Task) {
    return this.admitted.records.get("tasks/" + t.id);
  }
  write(...changes: Change[]) {
    this.db.commit(changes, this.admitted.lease);
  }
  step(t: Task, state: string, extra: Data = {}) {
    // The first start in this execution records how long its slot waited.
    const wait = starts.has(state) ? this.slots.take(t.id) : undefined;
    return this.admitted.records.change(
      "tasks/" + t.id,
      "Task",
      {
        ...this.task(t),
        state: transition(this.task(t).state, state, "task"),
        session: this.id,
        ...(wait && { wait }),
        ...extra,
      },
      "TASK_" + state,
    );
  }
  // A task cannot repeat its state, so the budget record carries the reason of
  // an empty slot. Readers of earlier builds ignore the field.
  explain(vacancy: Vacancy | null) {
    const { records, funds } = this.admitted;
    const usage = { ...funds.current() };
    if (vacancy) usage.vacancy = vacancy;
    else delete usage.vacancy;
    this.write(
      this.db.change(
        "operations/budgets/" + records.name + ".yaml",
        "Budget",
        "budget-" + records.name,
        usage,
        "BUDGET_VACANCY",
      ),
    );
  }
  heartbeat() {
    this.db.heartbeat(this.admitted.lease);
  }
  private move(state: string) {
    const current = this.admitted.records.get("mission");
    return this.admitted.records.change(
      "mission",
      "Mission",
      {
        ...current,
        state: transition(current.state, state, "mission"),
        session: this.id,
      },
      "MISSION_" + state,
    );
  }
  private track(state: string) {
    const { records, routing } = this.admitted;
    const key = "sessions/" + this.id;
    const before = this.db.records.get(records.base + key + ".yaml");
    return records.change(
      key,
      "Session",
      {
        state: before ? transition(before.spec.state, state, "session") : state,
        mission: records.name,
        executor: "local-read-only",
        routing,
        session: this.id,
      },
      "SESSION_" + state,
    );
  }
  // Moves the session of an earlier execution and keeps its other fields.
  private conclude(session: string, state: string) {
    const key = "sessions/" + session,
      old = this.admitted.records.get(key);
    return this.admitted.records.change(
      key,
      "Session",
      { ...old, state: transition(old.state, state, "session") },
      "SESSION_" + state,
    );
  }
  // Publish a transition and its checkpoint together. A separate commit
  // would leave a window where a crash strands the mission.
  checkpoint(reason: string, changes: Change[] = [], waveIndex?: number) {
    const { records: own, graph, mission, lease, loop, pins } = this.admitted;
    const prior = this.db.events.findLast((e) =>
      e.spec.path.startsWith(own.base + "checkpoints/"),
    );
    this.db.commit(changes, lease, ({ records, sequence, head }) => {
      const attempts = graph.tasks.map(
        (t) => records.get(own.base + "tasks/" + t.id + ".yaml")!.spec,
      );
      const completed = attempts
        .filter((t) => t.state === "COMPLETED")
        .map((t) => t.task);
      return own.change(
        "checkpoints/" + sequence,
        "Checkpoint",
        {
          session: this.id,
          mission: own.name,
          cutVersion: 1,
          sequence,
          parent: prior?.spec.record.metadata.id ?? null,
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
            "operations/budgets/" + own.name + ".yaml",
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
  }
  private recoverWaves() {
    const { records, graph } = this.admitted;
    const history = this.db.events
      .filter(
        (e) =>
          e.spec.path.startsWith(records.base + "checkpoints/") &&
          e.spec.record.spec.reason === "WAVE",
      )
      .map((e) => e.spec.record.spec);
    for (const index of missingWaveCheckpoints(
      graph,
      (t) => this.task(t).state === "COMPLETED",
      history,
    ))
      this.checkpoint("WAVE", [], index);
  }
  private fail(reason: string) {
    this.checkpoint(reason, [
      this.move("BLOCKED"),
      this.track("FAILED"),
      this.admitted.funds.update("BLOCKED"),
    ]);
  }
  open() {
    const { mission, funds, resume } = this.admitted;
    const takeover =
      mission.state === "RUNNING"
        ? [
            this.conclude(mission.session, "INTERRUPTED"),
            this.move("SUSPENDED"),
          ]
        : [];
    // A record changes once per commit, so a crash can still fall here.
    // The records of this commit and their order are a contract. continuityView
    // recognizes exactly this shape as INTERRUPTED. Update its table with it.
    this.write(...takeover, this.track("CREATED"));
    this.checkpoint(resume ? "RECOVERY_COMPLETED" : "START", [
      this.move("RUNNING"),
      this.track("ACTIVE"),
      funds.update(resume ? "RECOVERING" : "ACTIVE"),
    ]);
    if (resume) this.recoverWaves();
  }
  // The tasks ended under an earlier session. Finish it in its own name.
  finalize() {
    const { mission, graph, funds, recheck } = this.admitted;
    check(
      graph.tasks.every((t) => this.task(t).state === "COMPLETED"),
      "Incomplete final verification",
    );
    this.id = mission.session;
    this.recoverWaves();
    if (funds.remaining() <= 0) return this.fail("BUDGET_EXHAUSTED");
    recheck();
    this.checkpoint("RECOVERED_FINALIZATION", [
      this.move("FINISHED"),
      funds.update("FINISHED"),
      this.conclude(this.id, "COMPLETED"),
    ]);
  }
  private suspend() {
    this.checkpoint("PAUSED", [
      this.move("SUSPENDED"),
      this.track("PAUSED"),
      this.admitted.funds.update("SUSPENDED"),
    ]);
  }
  close(outcome: Outcome) {
    const { mission, funds, pause, recheck } = this.admitted;
    if (pause.present()) {
      this.suspend();
      return pause.clear();
    }
    // Suspended, because only that state stops the clock of the mission budget.
    if (outcome === "WAITING") return this.suspend();
    if (outcome === "STOPPED") return this.fail("ESCALATED");
    recheck();
    this.write(this.move("VERIFYING"));
    const final = discover(this.db.root);
    check(
      final.revision === mission.revision &&
        final.fingerprint === mission.fingerprint,
      "Workspace drift during execution",
    );
    if (funds.remaining() <= 0) return this.fail("BUDGET_EXHAUSTED");
    recheck();
    this.checkpoint("FINISHED", [
      this.move("FINISHED"),
      this.track("COMPLETED"),
      funds.update("FINISHED"),
    ]);
  }
}
