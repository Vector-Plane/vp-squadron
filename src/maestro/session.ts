import { missionSource } from "./source.js";
import { openRuns, taskBlocksResume } from "../domain/continuity.js";
import type { Change, MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import { transition, type Task } from "../graph/index.js";
import { check } from "../policies/files.js";
import type { Admitted } from "./admission.js";
import { answerTo, pending, waiting } from "./decision.js";
import { missingWaveCheckpoints, type Outcome } from "./dispatch.js";
import type { StoppedBy } from "./pause.js";
import { SlotClock, type Vacancy } from "./refill.js";

// Why a mission is suspended when its plan no longer holds. The standalone
// observer in recovery/watch reads the same text.
export const rulesChanged = "PLAN_RULES_CHANGED";
const reviewBlocker =
  "Review the blocked task and reconcile outstanding effects before planning a new mission ID.";
export const serviceStopped = "SERVICE_STOPPED";
type End = { reason?: string; next?: string; stoppedBy?: StoppedBy };

// The states that begin work on a task. The second one repeats a reviewed run.
export const starts = new Set(["IN_PROGRESS", "REMEDIATING"]);

// Records what one admitted execution does to its mission, session and tasks.
export class MissionSession {
  private id: string;
  private readonly db: MissionJournal;
  readonly slots: SlotClock;
  // Answers to the questions of the plan, recorded when their task advances.
  private readonly answers = new Map<string, Data>();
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
  requireDependencies(t: Task) {
    check(
      t.depends.every(
        (d) => this.admitted.records.get("tasks/" + d).state === "COMPLETED",
      ),
      "Dependency violation",
    );
  }
  // Agent calls that this session waits for, also after a pause.
  calls = 0;
  // Starts refused in this session, for its caller. The records keep the hold.
  readonly refusals: { task: string; reason: string }[] = [];
  // Whether the task may start. A question without an answer holds only it.
  answered(t: Task) {
    if (!t.decide) return true;
    if (this.task(t).state === "PENDING")
      this.write(
        this.step(t, "READY", { hold: "DECIDE", reason: "OPERATOR_QUESTION" }),
      );
    if (this.task(t).state !== "READY") return true;
    const waits = pending(this.db.records, this.admitted.records.name, t.id);
    const given = waits && answerTo(this.db.records, waits);
    if (!given) return false;
    const { subject: decision, answer } = given;
    if (answer === "reject") {
      const reason = "Rejected by the operator";
      this.write(this.step(t, "BLOCKED", { decision, answer, reason }));
      return false;
    }
    this.answers.set(t.id, { decision, answer });
    return true;
  }
  // A task that advances drops its hold unless the step names one.
  step(t: Task, state: string, extra: Data = {}) {
    // The first start in this execution records how long its slot waited.
    const wait = starts.has(state) ? this.slots.take(t.id) : undefined;
    const { hold, ...task } = this.task(t);
    return this.admitted.records.change(
      "tasks/" + t.id,
      "Task",
      {
        ...task,
        state: transition(task.state, state, "task"),
        session: this.id,
        ...(wait && { wait }),
        ...(hold && task.state === "READY" ? this.answers.get(t.id) : {}),
        ...extra,
      },
      "TASK_" + state,
    );
  }
  // The journal refuses a task that repeats its state, so the budget record
  // carries what changes meanwhile. Readers of earlier builds ignore the fields.
  private note(usage: Data, action: string) {
    const { name } = this.admitted.records;
    this.write(
      this.db.change(
        "operations/budgets/" + name + ".yaml",
        "Budget",
        "budget-" + name,
        usage,
        action,
      ),
    );
  }
  // The reason of an empty slot.
  explain(vacancy: Vacancy | null) {
    const usage = { ...this.admitted.funds.current() };
    if (vacancy) usage.vacancy = vacancy;
    else delete usage.vacancy;
    this.note(usage, "BUDGET_VACANCY");
  }
  // A held task that is refused again for another reason. See pending().
  holdAgain(t: Task, waits: { hold: string; reason: string }) {
    const usage = this.admitted.funds.current();
    const { attemptId } = this.task(t);
    const holds = { ...usage.holds, [t.id]: { attemptId, ...waits } };
    this.note({ ...usage, holds }, "BUDGET_HOLD");
  }
  heartbeat() {
    this.db.heartbeat(this.admitted.lease);
  }
  // The reason of an earlier end does not describe the next state.
  private move(state: string, end: End = {}) {
    const current = { ...this.admitted.records.get("mission") };
    delete current.reason;
    delete current.next;
    delete current.stoppedBy;
    return this.admitted.records.change(
      "mission",
      "Mission",
      {
        ...current,
        state: transition(current.state, state, "mission"),
        session: this.id,
        ...end,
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
  checkpoint(
    reason: string,
    changes: Change[] = [],
    waveIndex?: number,
    extra: Data = {},
  ) {
    const { records: own, graph, mission, lease, loop, pins } = this.admitted;
    const unanswered = waiting(this.db.records, own.name, graph);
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
      const open = openRuns(records, own.name);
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
          ...extra,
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
          ...(open.length ? { openRuns: open } : {}),
          ...(unanswered.length ? { waiting: unanswered } : {}),
          budget: loop,
          lockDigest: pins.digest,
          resourceUsage: records.get(
            "operations/budgets/" + own.name + ".yaml",
          )!.spec,
          attempts,
          next:
            completed.length === graph.tasks.length
              ? "review"
              : attempts.some(taskBlocksResume)
                ? reviewBlocker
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
  private fail(reason: string, end?: { reason: string; next: string }) {
    this.checkpoint(reason, [
      this.move("BLOCKED", end),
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
    this.admitted.recheck();
    this.write(...takeover, this.track("CREATED"));
    this.admitted.recheck();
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
  // WAITING means that nothing could continue without the operator or a changed
  // limit. A new reason would make earlier builds refuse the whole journal, so
  // both share one reason and a field that those builds ignore.
  private suspend(suspension: "PAUSED" | "WAITING", end?: End) {
    const blocked = this.admitted.graph.tasks.some((t) =>
      taskBlocksResume(this.task(t)),
    );
    this.checkpoint(
      "PAUSED",
      [
        this.move("SUSPENDED", blocked ? { ...end, next: reviewBlocker } : end),
        this.track("PAUSED"),
        this.admitted.funds.update("SUSPENDED"),
      ],
      undefined,
      { suspension },
    );
  }
  // The rules of the plan changed or cannot be read. The clock stops, and an
  // attempt whose own action was denied goes on under the same reservation. Only
  // the planned rules are admitted again. A failed task still ends the mission.
  rulesChanged() {
    const { graph, pause } = this.admitted;
    if (graph.tasks.some((t) => this.task(t).state === "BLOCKED"))
      return this.fail("ESCALATED");
    const source = pause.present() ? pause.source() : null;
    this.suspend(source ? "PAUSED" : "WAITING", {
      reason: rulesChanged,
      ...(source ? { stoppedBy: source } : {}),
      next: "The policy, agent limits, a prompt, a skill, a plugin or the request changed after the plan, or could not be read. Use mission drift to see the difference. Restore the planned version and use mission resume, or plan a new mission",
    });
    if (source) pause.settle(source);
  }
  close(outcome: Outcome) {
    const { mission, funds, pause, recheck } = this.admitted;
    if (pause.present()) {
      const source = pause.source();
      this.suspend("PAUSED", {
        ...(source.origin === "SERVICE"
          ? {
              reason: serviceStopped,
              next: "The supervisor was stopped while this mission ran. Use mission resume to continue it, or maestro resume while maestro serve runs",
            }
          : {}),
        stoppedBy: source,
      });
      pause.settle(source);
      return;
    }
    // Suspended, because only that state stops the clock of the mission budget.
    if (outcome === "WAITING") return this.suspend("WAITING");
    if (outcome === "STOPPED") return this.fail("ESCALATED");
    recheck();
    this.write(this.move("VERIFYING"));
    const final = missionSource(
      this.db,
      { mission: this.admitted.records.name },
      undefined,
      this.admitted.sourceBinding,
    );
    // Earlier builds know a closed list of checkpoint reasons, so the mission
    // record names this one.
    if (
      final.revision !== mission.revision ||
      final.fingerprint !== mission.fingerprint
    )
      return this.fail("ESCALATED", {
        reason: "WORKSPACE_DRIFT",
        next: "The project changed during the mission. Restore the planned files and revision, then use mission resume before the mission deadline. After it, plan a new mission. To keep the change, use discover and plan a new mission",
      });
    if (funds.remaining() <= 0) return this.fail("BUDGET_EXHAUSTED");
    recheck();
    this.checkpoint("FINISHED", [
      this.move("FINISHED"),
      this.track("COMPLETED"),
      funds.update("FINISHED"),
    ]);
  }
}
