import { readiness, successors } from "../assurance/history.js";
import {
  continuityView,
  exposureRecorded,
  hasBlockedTask,
} from "../domain/continuity.js";
import { deliveries, deliveryAt } from "../domain/delivery.js";
import {
  runPath,
  subjectDigest,
  type AgentSupport,
} from "../domain/execution.js";
import {
  isHandoverState,
  type Card,
  type InboxReading,
  type When,
} from "../domain/inbox.js";
import type { MissionJournal } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import { decide, sharePolicy } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import type { ProjectState } from "../discovery/index.js";
import { failures, type Failure } from "../recovery/inspect.js";
import { passing } from "./agent-start.js";
import type { DeliveryView, MissionAutonomy } from "./autonomy.js";
import {
  answerTo,
  asked,
  chatNow,
  exposureStop,
  fromChat,
  pending,
  previewPermitted,
  resumePermitted,
  differsFromPlan,
  type Pending,
} from "./decision.js";
import { reviewLoops } from "./review-loop.js";

type Records = ReadonlyMap<string, Entry>;
type Reading = ReturnType<MissionAutonomy["observe"]>;
type Draft = Omit<Card, "goesOn"> & { sequence: number };

export interface InboxSources {
  agents?: Pick<AgentSupport, "tasks">;
  observe(
    mission: string,
  ):
    | Pick<Reading, "limits" | "refused">
    | ReturnType<MissionAutonomy["recordedObstacles"]>;
  delivery(mission: string): Pick<DeliveryView, "id" | "phase"> | null;
  // Whether nothing can continue this delivery: it came with an import, or its
  // approval was revoked.
  closed(delivery: string): boolean;
  // Runs of this journal whose call ended and whose cost nobody knows.
  unpriced(): { run: string; mission: string | null }[];
  // How many findings are recorded for the diff of this run.
  findings(run: string): number;
  // The project as it is now. Undefined while its first reading goes on.
  project(): ProjectState | "WITHHELD" | undefined;
}

// The reasons of a whole mission that only the operator can end, and where to
// read about them. An open cost has the card of its run.
const missionReasons: Readonly<Record<string, (mission: string) => string>> = {
  DEADLINE: (mission) => "mission autonomy --mission " + mission,
  COST_CEILING: () => "agents usage",
  OUT_OF_SCOPE: (mission) => "mission autonomy --mission " + mission,
  LOGIN_LEAKED: () => "agents allow",
  CONSENT_MISSING: () => "agents allow",
  POLICY_DENIED: (mission) => "mission autonomy --mission " + mission,
  AGENT_UNAVAILABLE: (mission) => "mission autonomy --mission " + mission,
  INTENT_NOT_APPROVED: (mission) => "intent history --mission " + mission,
  INTENT_CHANGED: (mission) => "intent history --mission " + mission,
  POLICY_CHANGED: (mission) => "mission drift --mission " + mission,
  LOCK_CHANGED: (mission) => "mission drift --mission " + mission,
};
const deliveryReasons: Readonly<Record<string, [string, string]>> = {
  CHECKS_FAILED: ["CHECKS_FAILED", "delivery status --id "],
  READY: ["CONFIRM_COMMIT", "delivery commit --id "],
  COMMITTING: ["RECONCILE_COMMIT", "delivery reconcile --id "],
  NEEDS_DECISION: ["RECONCILE_COMMIT", "delivery reconcile --id "],
};
// Causes that this mission can never lose: a limit or a revision of its plan,
// time already spent, or an answer that came with an import.
const lasting = [
  "TASK_CEILING",
  "MISSION_CEILING",
  "MISSION_BUDGET_EXHAUSTED",
  "ANSWER_IMPORTED",
  "INPUT_IMPORTED",
  "INPUT_BASE_CHANGED",
  "INPUT_CONFLICT",
];
// A reason can name its task or run after a colon.
const remedy = (reason: string): NonNullable<Card["advice"]> => ({
  code: lasting.includes(reason.split(":", 1)[0]!)
    ? "PLAN_AGAIN"
    : "RESOLVE_CAUSE",
  facts: { reason },
});
const working = new Set(["ASSIGNED", "IN_PROGRESS", "REMEDIATING"]);
const hash = (value: unknown) => digest(JSON.stringify(value));

interface Began {
  key: string;
  at: string;
  sequence: number;
}
// When each open wait began, by the rule of the mission summary: the first
// record of the present state, or the refusal that replaced its reason.
function beginnings(events: readonly Entry[]) {
  const began = new Map<string, Began>();
  const note = (name: string, value: unknown, event: Entry) => {
    const key = hash(value);
    if (began.get(name)?.key !== key)
      began.set(name, {
        key,
        at: event.metadata.createdAt,
        sequence: event.spec.sequence,
      });
  };
  for (const event of events) {
    const { path, record } = event.spec;
    const { kind, spec } = record as Entry;
    if (kind === "Task" && path.startsWith("missions/"))
      note(path, spec.state, event);
    else if (path.startsWith("operations/budgets/"))
      for (const [task, held] of Object.entries<Data>(spec.holds ?? {}))
        note(path + "/" + task, [held.attemptId, held.reason], event);
    else if (
      path.startsWith("operations/agent-runs/") ||
      path.startsWith("operations/deliveries/")
    )
      note(path, spec.status, event);
  }
  return began;
}

// By the delivery that each one takes back. A later one replaces it.
const lastReverts = (events: readonly Entry[]) =>
  new Map(
    events.flatMap(({ spec }) => {
      if (spec.action !== "DELIVERY_PREPARED") return [];
      const made = deliveryAt(spec.path, spec.record);
      return made?.delivery.reverts ? [[made.delivery.reverts, made.id]] : [];
    }),
  );

// Whether a card depends on the state of the project now. It can also count a
// mission that the list withholds.
export const comparesProject = (records: Records) =>
  [...records.keys()].some((path) => {
    const task = /^missions\/([^/]+)\/tasks\/([^/]+)\.yaml$/.exec(path);
    const waits = task && pending(records, task[1]!, task[2]!);
    return (
      !!waits && fromChat(records, waits) && answerTo(records, waits) === null
    );
  });

// What every mission of one reading shares.
interface Scene {
  db: MissionJournal;
  continuity: ReturnType<typeof continuityView>;
  sources: InboxSources;
  began: ReadonlyMap<string, Began>;
  // Missions that have a card for the cost of a call.
  unpriced: ReturnType<InboxSources["unpriced"]>;
  // The writer of the project now. The mission is null when it is another
  // command, or a mission that the reader may not see.
  writer: { owner: unknown; shown: string | null } | null;
  failure(mission: string): Failure | null;
}

const wholeMission = ({ kind }: Pick<Card, "kind">) =>
  kind === "MISSION" || kind === "COST";
const cardId = (mission: string | null, kind: Card["kind"], cause: unknown) =>
  hash(["card", mission, kind, cause]);
const card = (
  mission: string | null,
  cause: unknown,
  {
    kind,
    reason,
    next,
    ...given
  }: Pick<Card, "kind" | "reason" | "next"> &
    Partial<Omit<Card, "id" | "mission" | "since" | "goesOn">>,
  began?: Began,
): Draft => ({
  id: cardId(mission, kind, cause),
  ...{ mission, tasks: [], kind, reason },
  since: began?.at ?? null,
  sequence: began?.sequence ?? Infinity,
  ...{ stops: [], answers: [], answered: null },
  ...{ when: "ELSEWHERE", after: null, advice: null, proof: {} },
  ...given,
  next: "squadron " + next,
});

// What keeps this start from happening. Some reasons end by themselves.
const obstacle = ({ reasons }: Reading["refused"][number]) =>
  reasons.find((r) => !passing.includes(r));

class MissionCards {
  private readonly base: string;
  private readonly graph: Graph;
  private readonly plan: Data;
  private readonly drafts: Draft[] = [];
  private startsAssessed = true;
  constructor(
    private readonly scene: Scene,
    private readonly mission: string,
  ) {
    this.base = "missions/" + mission + "/";
    this.graph = this.spec("dag") as Graph;
    this.plan = this.spec("mission");
  }
  private get records(): Records {
    return this.scene.db.records;
  }
  private spec(key: string): Data {
    const record = this.records.get(this.base + key + ".yaml");
    check(record, "Incomplete mission");
    return record.spec;
  }
  private done(id: string) {
    return this.spec("tasks/" + id).state === "COMPLETED";
  }
  private stops(tasks: readonly string[]) {
    const held = new Set(tasks);
    // A plan can list a task before the one it depends on.
    for (let size = -1; size !== held.size;) {
      size = held.size;
      for (const { id, depends } of this.graph.tasks)
        if (depends.some((d) => held.has(d))) held.add(id);
    }
    return this.graph.tasks
      .map(({ id }) => id)
      .filter((id) => held.has(id) && !tasks.includes(id) && !this.done(id));
  }
  // Whether this mission is the one at work.
  private running() {
    const { writer } = this.scene;
    return !!writer && writer.owner === this.plan.session;
  }
  // The same conditions that make `mission decide` refuse an answer.
  private when(mayResume: boolean): { when: When; after?: string | null } {
    if (this.running()) return { when: "AFTER_RUNNING_TASKS" };
    const { writer } = this.scene;
    if (writer) return { when: "AFTER_OTHER_WRITER", after: writer.shown };
    if (this.plan.state === "SUSPENDED") return { when: "NOW" };
    return { when: mayResume ? "AFTER_RESUME" : "ELSEWHERE" };
  }
  private add(...[cause, given, began]: Skip<Parameters<typeof card>>) {
    const stops = this.stops(given.tasks ?? []);
    this.drafts.push(card(this.mission, cause, { stops, ...given }, began));
  }
  private advice(
    task: string,
    waits: Pending,
    loops: ReturnType<typeof reviewLoops>,
  ): Card["advice"] {
    const { state, attempt } = this.spec("tasks/" + task);
    const { subject, answers, run } = waits;
    const { reason } = waits;
    // It waits for the operator, not for a cause to be corrected.
    const { chat } = chatNow(this.records, waits);
    if (chat)
      return {
        code: "WORK_IN_CHAT",
        facts: {
          ...{ chat: chat.state, mission: this.mission },
          ...("run" in chat ? { run: String(chat.run) } : {}),
        },
      };
    if (subject.kind === "RETRY") {
      if (reason === "RUN_MISSING")
        return { code: "RECONCILE_RUN", facts: { reason } };
      if (!answers.length) return { code: "PLAN_AGAIN", facts: { reason } };
      // Refused before the call, so a resume tries again by itself.
      if (state === "ASSIGNED") return remedy(reason);
      if (!answers.includes("retry"))
        return { code: "ONLY_REJECT", facts: { attempts: Number(attempt) } };
    }
    const loop = loops.find((found) => found.task === task);
    if (loop)
      return {
        code: "DO_NOT_REPEAT",
        facts: { repeats: loop.repeats, result: loop.kind },
      };
    if (subject.kind === "RETRY" && reason === "PROTECTED_PATH")
      return { code: "PROTECTED_PATH", facts: {} };
    if (subject.kind !== "DIFF" || !run) return null;
    const findings = this.scene.sources.findings(run);
    return findings
      ? { code: "READ_FINDINGS", facts: { findings, run } }
      : null;
  }
  private moved() {
    const { db, sources } = this.scene;
    const { mission } = this;
    if (
      decide(db, "inventory", mission, { mission }).decision !== "ALLOW" ||
      decide(db, "git.read", "repository", { mission }).decision !== "ALLOW"
    )
      return "WITHHELD";
    const project = sources.project();
    return project === "WITHHELD"
      ? project
      : project && differsFromPlan(db, this.mission, project);
  }
  private since(id: string, returned: string | null): Began | undefined {
    const { began } = this.scene;
    if (returned) return began.get(runPath(returned));
    const { state, attemptId } = this.spec("tasks/" + id);
    const budget = "operations/budgets/" + this.mission + ".yaml";
    const later = this.records.get(budget)?.spec.holds?.[id];
    return state === "ASSIGNED" && later?.attemptId === attemptId
      ? began.get(budget + "/" + id)
      : began.get(this.base + "tasks/" + id + ".yaml");
  }
  // A mission refusal replaces answered task cards. Individual start
  // obstacles still belong to `refusals`.
  private answersWanted(refused: Reading["refused"], stopped: boolean) {
    const held: string[] = [];
    const running = this.running();
    const mayResume = resumePermitted(this.scene.db, this.mission);
    const loop = this.spec("loop");
    const loops = reviewLoops(this.records, this.mission);
    for (const { id, decide: question } of this.graph.tasks) {
      const waits = pending(this.records, this.mission, id);
      if (!waits) continue;
      const { subject, run, answers, reason } = waits;
      // The mission limit and any cost card already carry the next action.
      if (reason === "SETTLE_COST_FIRST" || exposureStop(waits)) {
        held.push(id);
        continue;
      }
      // read() already excludes replaced missions before entering this loop.
      const request = asked(this.records, waits, {
        running,
        replaced: false,
        resumeRefused: stopped,
      });
      if (!request) {
        if (stopped) held.push(id);
        continue;
      }
      const given = request.answer;
      if (given !== null && refused.some((r) => r.task === id && obstacle(r)))
        continue;
      held.push(id);
      // The mission at work applies its answers by itself.
      if (request.action === "APPLY") continue;
      // The preview requires task-scoped permission. Applying a recorded
      // answer requires permission to resume the mission as a whole.
      const { mission } = this;
      const preview = given === null;
      const permitted = preview
        ? previewPermitted(this.scene.db, mission, id)
        : mayResume;
      if (!permitted) {
        this.add(
          subjectDigest(subject),
          {
            kind: subject.kind,
            reason,
            tasks: [id],
            answered: given,
            advice: {
              code: preview ? "DECISION_WITHHELD" : "RESUME_WITHHELD",
              facts: {},
            },
            ...(!mayResume ? { resumeWithheld: true } : {}),
            next: "mission status --mission " + mission,
          },
          this.since(id, null),
        );
        continue;
      }
      const task = this.spec("tasks/" + id);
      const chat = fromChat(this.records, waits);
      // The answer refuses it too, also while nobody knows it here yet. Only
      // the work of a chat depends on this.
      const moved = chat && given === null && this.moved();
      const advice =
        given !== null || moved ? null : this.advice(id, waits, loops);
      const needsResume =
        advice?.code === "RESOLVE_CAUSE" || advice?.code === "WORK_IN_CHAT";
      // The stop removes the instruction, not the observed handover state.
      // Carry no reservation identifier or command into the read-only view.
      const stoppedChat =
        stopped &&
        mayResume &&
        subject.kind === "RETRY" &&
        reason === "CHAT_WORK" &&
        !run &&
        answers.length === 1 &&
        answers[0] === "reject" &&
        advice?.code === "WORK_IN_CHAT"
          ? advice.facts.chat
          : undefined;
      this.add(
        subjectDigest(subject),
        {
          ...{ kind: subject.kind, reason, tasks: [id] },
          answered: given,
          ...(!mayResume ? { resumeWithheld: true } : {}),
          ...(given !== null
            ? { advice: { code: "RESUME", facts: { answer: given } } }
            : {
                answers: answers.filter(
                  (a) => moved === false || a !== "accept",
                ),
                ...(answers.length ? this.when(mayResume && !stopped) : {}),
                advice:
                  moved === "WITHHELD"
                    ? { code: "COMPARISON_WITHHELD", facts: {} }
                    : moved
                      ? { code: "PROJECT_CHANGED", facts: {} }
                      : needsResume && !mayResume
                        ? { code: "RESUME_WITHHELD", facts: {} }
                        : needsResume && stopped
                          ? null
                          : advice,
              }),
          proof: {
            digest: subjectDigest(subject),
            ...(run ? { run } : {}),
            ...(chat ? { handover: "RETURNED" } : {}),
            ...(isHandoverState(stoppedChat) && stoppedChat !== "RETURNED"
              ? { handover: stoppedChat }
              : {}),
            ...(question
              ? {}
              : {
                  attempt: Number(task.attempt),
                  attempts: Math.min(loop.maxAttempts, loop.costBudget),
                }),
          },
          next: `mission decide --mission ${this.mission} --task ${id}`,
        },
        // It came back before the mission takes it in.
        this.since(id, chat && task.state === "ASSIGNED" ? run : null),
      );
    }
    return held;
  }
  // Tasks that could start but would be refused, one card for each reason.
  private refusals(held: readonly string[], refused: Reading["refused"]) {
    const byReason = new Map<string, string[]>();
    for (const found of refused) {
      const id = found.task;
      const task = this.graph.tasks.find((t) => t.id === id)!;
      const reason = obstacle(found);
      if (!reason || held.includes(id)) continue;
      if (task.depends.every((d) => this.done(d)))
        byReason.set(reason, [...(byReason.get(reason) ?? []), id]);
    }
    const mayResume = resumePermitted(this.scene.db, this.mission);
    for (const [reason, tasks] of byReason) {
      const advice = remedy(reason);
      this.add([reason, tasks], {
        ...{ kind: "START", reason, tasks },
        advice:
          advice.code === "RESOLVE_CAUSE" && !mayResume
            ? { code: "RESUME_WITHHELD", facts: {} }
            : advice,
        next: "mission autonomy --mission " + this.mission,
      });
    }
  }
  private costs() {
    for (const { run, mission } of this.scene.unpriced) {
      if (mission !== this.mission) continue;
      const task = this.records.get(runPath(run))?.spec.task;
      const tasks = task ? [String(task)] : [];
      this.add(run, { ...unpricedCard(run), tasks }, this.began(runPath(run)));
    }
  }
  private began(path: string) {
    return this.scene.began.get(path);
  }
  // A change that waits, and the last delivery that takes each commit back.
  private deliveries() {
    const recordedOnly = !this.scene.sources.agents;
    const reverts = lastReverts(this.scene.db.events);
    const found = deliveries(this.records).filter(
      ({ id, delivery: d }) =>
        d.mission === this.mission &&
        Object.hasOwn(deliveryReasons, d.status) &&
        (d.kind === "CHANGE" ||
          (reverts.get(d.reverts!) === id && !this.scene.sources.closed(id))),
    );
    const view = found.length
      ? this.scene.sources.delivery(this.mission)
      : null;
    for (const { id, delivery } of found) {
      const change = delivery.kind === "CHANGE";
      if (change && view?.id !== id) continue;
      if (recordedOnly) {
        const phase = delivery.status;
        this.add(
          [id, phase],
          {
            kind: "MISSION",
            reason: "DELIVERY_UNCHECKED",
            proof: { delivery: id, phase },
            advice: { code: "DELIVERY_UNCHECKED", facts: { phase } },
            next: "mission status --mission " + this.mission,
          },
          this.began("operations/deliveries/" + id + ".yaml"),
        );
        continue;
      }
      const phase = change ? view!.phase : delivery.status;
      if (!Object.hasOwn(deliveryReasons, phase)) continue;
      const [reason, command] = deliveryReasons[phase]!;
      this.add(
        [id, phase],
        {
          ...{ kind: "MISSION", reason, proof: { delivery: id } },
          next: command + id,
        },
        this.began("operations/deliveries/" + id + ".yaml"),
      );
    }
  }
  private blocked() {
    const failure = this.scene.failure(this.mission);
    // The operator already marked it as seen.
    if (!failure || failure.seen) return;
    const reason = "MISSION_BLOCKED";
    const { at, sequence } = failure;
    const exposed = this.graph.tasks.some(({ id }) => {
      const task = this.spec("tasks/" + id);
      return task.state === "BLOCKED" && task.reason === "LOGIN_LEAKED";
    });
    this.add(
      failure.digest,
      {
        ...{ kind: "MISSION", reason },
        advice: {
          code: "PLAN_AGAIN",
          facts: { reason: exposed ? "LOGIN_LEAKED" : reason },
        },
        next: "mission status --mission " + this.mission,
      },
      at ? { key: "", at, sequence } : undefined,
    );
  }
  private unfinished() {
    const { limits, refused } = this.scene.sources.observe(this.mission);
    this.startsAssessed = refused !== null;
    // A stopped mission can still accept a scoped decision. It cannot apply
    // that answer, retry a call or offer another handover in the same cut.
    const running = this.running();
    // A writer can still hold its lease after publishing the pause. During
    // active work only terminal facts, not a changing checkpoint, stop advice.
    const refusal =
      running && this.plan.state !== "SUSPENDED"
        ? hasBlockedTask(this.records, this.mission)
          ? "TASK_BLOCKED"
          : null
        : this.scene.continuity(this.mission).resumeRefusal;
    const exposed = exposureRecorded(this.records, this.mission) === true;
    const stopped =
      refusal === "TASK_BLOCKED" || refusal === "CHECKPOINT" || exposed;
    // A limit of the mission already stops every start. A pause does not
    // change what a later start needs.
    const whole = limits.some((l) => l !== "PAUSE_REQUESTED");
    const starts = whole || running || stopped ? [] : (refused ?? []);
    const held = this.answersWanted(starts, stopped);
    if (refusal === "TASK_BLOCKED" || refusal === "CHECKPOINT") {
      const reason =
        refusal === "CHECKPOINT" ? "CHECKPOINT_UNSETTLED" : refusal;
      this.add(reason, {
        kind: "MISSION",
        reason,
        next: "mission status --mission " + this.mission,
      });
    }
    // The lock holds the policy, so a change of policy always changes both.
    const once = new Set<string>(limits);
    if (exposed) once.add("LOGIN_LEAKED");
    if (once.has("POLICY_CHANGED")) once.delete("LOCK_CHANGED");
    for (const reason of once)
      if (Object.hasOwn(missionReasons, reason))
        this.add(reason, {
          ...{ kind: "MISSION", reason },
          next:
            (exposed && reason === "LOGIN_LEAKED") ||
            (!this.scene.sources.agents &&
              (reason === "POLICY_CHANGED" || reason === "LOCK_CHANGED"))
              ? "mission status --mission " + this.mission
              : missionReasons[reason]!(this.mission),
        });
    this.refusals(held, starts);
    return limits.includes("UNRESOLVED_COST");
  }
  // A mission that another one replaced asks for nothing but its costs.
  private replaced() {
    return (
      successors(this.records, this.mission).length > 0 ||
      readiness(this.scene.db, this.mission).reason === "MISSION_REPLACED"
    );
  }
  private goesOn() {
    // Nothing goes on in a mission that waits as a whole.
    if (!this.startsAssessed || this.drafts.some(wholeMission)) return [];
    const waits = new Set(this.drafts.flatMap((d) => [...d.tasks, ...d.stops]));
    return this.graph.tasks
      .filter(({ id, depends }) => {
        const task = this.spec("tasks/" + id);
        if (waits.has(id) || task.hold) return false;
        return (
          working.has(task.state) ||
          (["PENDING", "READY"].includes(task.state) &&
            depends.every((d) => this.done(d)))
        );
      })
      .map(({ id }) => id);
  }
  // `unpriced` tells that some call of the operator has no known cost, which can
  // be one of another project.
  read() {
    const { state } = this.plan;
    let unpriced = false;
    this.costs();
    if (state === "FINISHED") this.deliveries();
    else if (state !== "CANCELLED" && !this.replaced()) {
      if (state === "BLOCKED") this.blocked();
      else unpriced = this.unfinished() && !this.running();
    }
    const goesOn = this.goesOn();
    const withheld = this.startsAssessed
      ? {}
      : { goesOnWithheld: true as const };
    return {
      cards: this.drafts.map((d) => ({ ...d, goesOn, ...withheld })),
      unpriced,
    };
  }
}
type Skip<T extends unknown[]> = T extends [unknown, ...infer Rest]
  ? Rest
  : never;
const unpricedCard = (run: string) => ({
  ...{ kind: "COST" as const, reason: "SETTLE_COST_FIRST" },
  advice: { code: "SETTLE_COST" as const, facts: { run } },
  ...{ proof: { run }, next: "agents usage" },
});

type Ordered = Card & { sequence: number };
const named = (c: Card) => (c.mission ?? "") + "/" + (c.tasks[0] ?? "");
const compareText = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
// The whole mission first, then what holds the most work, then the oldest.
// Multiple mission-wide stops can share the same cut and have no task.
const order = (a: Ordered, b: Ordered) =>
  Number(wholeMission(b)) - Number(wholeMission(a)) ||
  b.stops.length - a.stops.length ||
  (a.sequence === b.sequence ? 0 : a.sequence - b.sequence) ||
  compareText(named(a), named(b)) ||
  compareText(a.id, b.id);

// The rule of the mission summary for its plan and calls, and for every other
// record of the mission that a card would quote.
const restricted = (records: Records, mission: string) =>
  [...records].some(
    ([path, { metadata, spec }]) =>
      metadata.classification === "RESTRICTED" &&
      (path.startsWith("missions/" + mission + "/") ||
        (path.startsWith("operations/") && spec.mission === mission)),
  );

export const visibleMission = (db: MissionJournal, mission: string) =>
  decide(db, "mission.inspect", mission, { mission }).decision === "ALLOW" &&
  !restricted(db.records, mission);

// A standalone run has no mission grant to narrow the read. Withhold its
// identifier if an aggregate read is denied, even by a narrower rule.
function visibleStandalone(db: MissionJournal, id: string) {
  const run = db.records.get(runPath(id));
  return (
    !!run &&
    !run.spec.mission &&
    run.metadata.classification !== "RESTRICTED" &&
    decide(db, "mission.inspect", "project").decision === "ALLOW" &&
    decide(db, "data.read", "project").decision === "ALLOW"
  );
}

// A card can name another writer. Recheck the full coverage, including unread
// missions, before limiting the list. An old view cannot be redacted by just
// dropping the newly hidden mission's own cards.
export function checkInboxScope(db: MissionJournal, reading: InboxReading) {
  check(
    sharePolicy(db, () =>
      [...reading.read, ...reading.unread].every((name) =>
        visibleMission(db, name),
      ),
    ),
    "Inbox access changed during the reading",
  );
  for (const { mission, proof } of reading.cards) {
    if (mission !== null || typeof proof.run !== "string") continue;
    check(visibleStandalone(db, proof.run), "Inbox run unavailable");
  }
}

// Read-only. The caller checks that the policy did not change meanwhile.
export function readInbox(
  db: MissionJournal,
  sources: InboxSources,
): Omit<InboxReading, "moving"> {
  const missions = [...db.records].flatMap(([path, { kind }]) => {
    const name = /^missions\/([^/]+)\/mission\.yaml$/.exec(path)?.[1];
    return name && kind === "Mission" ? [name] : [];
  });
  const visible = new Set(missions.filter((name) => visibleMission(db, name)));
  const lease = db.writerStatus();
  const busy = !!lease && lease.expires > Date.now();
  const at = (mission: string) =>
    db.records.get("missions/" + mission + "/mission.yaml")?.spec;
  const ledger = failures(db.events);
  const scene: Scene = {
    ...{ db, sources, began: beginnings(db.events) },
    continuity: continuityView(db),
    unpriced: sources.unpriced(),
    writer: busy
      ? {
          owner: lease.owner,
          shown:
            [...visible].find((m) => at(m)?.session === lease.owner) ?? null,
        }
      : null,
    failure: (mission) => ledger.current(mission),
  };
  const cards: Ordered[] = [];
  const read: string[] = [];
  const unread: string[] = [];
  let unpriced = false;
  const inspect = () => {
    for (const mission of visible)
      try {
        const result = new MissionCards(scene, mission).read();
        cards.push(...result.cards);
        unpriced ||= result.unpriced;
        read.push(mission);
      } catch {
        unread.push(mission);
      }
  };
  if (sources.agents) sources.agents.tasks.reading(inspect);
  else inspect();
  // Calls outside every mission. A call of another project has no record here,
  // and one of a hidden mission is not named.
  for (const { run, mission } of scene.unpriced)
    if (mission === null && visibleStandalone(db, run))
      cards.push({
        ...card(null, run, unpricedCard(run), scene.began.get(runPath(run))),
        goesOn: [],
      });
  if (unpriced && !cards.some(({ kind }) => kind === "COST"))
    cards.push({
      ...card(null, "elsewhere", {
        ...{ kind: "COST", reason: "UNRESOLVED_COST" },
        next: "agents usage",
      }),
      goesOn: [],
    });
  cards.sort(order);
  return {
    ...{ version: 1, status: "OBSERVED", sequence: db.seq },
    observedAt: new Date().toISOString(),
    cards: cards.map(({ sequence: _, ...shown }) => shown),
    read,
    hidden: missions.length - visible.size,
    unread,
  };
}
