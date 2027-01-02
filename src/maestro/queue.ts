import {
  commandPhase,
  continuityView,
  importedCommand,
  openRuns,
  unresolvedCommands,
} from "../domain/continuity.js";
import {
  command,
  commandPath,
  failCommand,
  finishCommand,
  pausable,
  pauseCommand,
  settleCommands,
} from "./commands.js";
import { existsSync } from "node:fs";
import { privateText, queueLimit } from "../recovery/inspect.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { observeStatus } from "../control-api/state.js";
import { Maestro } from "./index.js";
import { Journal, openSettled, undoInterrupted } from "../storage/journal.js";
import { keepVerified } from "../storage/verified.js";
import { caughtUp } from "../storage/caught-up.js";
import { journalCustody } from "../storage/custody.js";
import { admitWriter } from "../storage/quarantine.js";
import { removeUndoCopies } from "../storage/undo-copies.js";
import { audit, enforce } from "../governance/index.js";
import { orphanedQueues } from "../recovery/watch.js";
import {
  Occurrences,
  permitted,
  schedules,
  scheduleCheckMs,
} from "./occurrences.js";
import { budget } from "../assurance/planning.js";
import { missionSource, requireSource, SourceDenied } from "./source.js";
import { atomic, check, digest, id, safe } from "../policies/files.js";
import { lostAttempt, type AgentSupport } from "../domain/execution.js";
import type { Change, Lease, LeaseAdmission } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";

import { examine } from "./admission.js";
import {
  completed,
  mayReturn,
  readReturn,
  rulesOf,
  type Return,
} from "./autoresume.js";
import { currentHost, shuttingDown } from "./host-end.js";
import {
  heldByOwner,
  isService,
  PauseSignal,
  stoppedBy,
  stoppedForService,
} from "./pause.js";
import { summarize, type Sample } from "./refill.js";
import { rulesChanged, serviceStopped } from "./session.js";
import {
  asideCommand,
  asideCapacity,
  readAside,
  stands,
  superseded,
  type Aside,
  type AsideReason,
} from "./set-aside.js";
import {
  describeWindow,
  lifetime,
  scheduleBinding,
  startWindow,
  validateWindow,
  type StartWindow,
} from "./schedule.js";

type Job = {
  window?: StartWindow;
  // The recurring schedule that this occurrence belongs to.
  schedule?: string;
  mission: string;
  action: "submit" | "resume";
  expires: number;
  binding: string;
  session: string | null;
  claimed: string | null;
  recovered: boolean;
  // Returned without a new request of the owner. See autoresume.ts. It keeps
  // the expiry of the original request.
  automatic?: Return;
};
type Leaves = Pick<Aside, "reason" | "origin" | "by" | "return" | "waits">;
// What a dispatch leaves in the queue. Without `aside` the job is done. HOLD
// keeps it, because its receipt is not settled yet.
type Outcome = {
  last?: { state: string; sequence: number };
  aside?: Leaves | "HOLD";
};
const because = (reason: AsideReason): Leaves => ({ reason });
const capacity = 16;
const sourceDrift = new Error("Drift");

const hash = (values: unknown[]) => digest(JSON.stringify(values));
const blocked = {
  status: "BLOCKED",
  reason: "RECONCILIATION_REQUIRED",
} as const;
// A repeated request is still refused, so callers keep the same exit status.
// The original's state tells a caller whose first reply was lost what happened.
const duplicate = (original: { status: string; expiresAt?: string }) => ({
  status: "BLOCKED",
  reason: "DUPLICATE_REQUEST",
  original,
});

function admission(
  db: Journal,
  mission: string,
  action: Job["action"],
  custody: string,
  own?: Entry,
  agents?: AgentSupport,
) {
  const motor = new Maestro(db, mission, agents);
  const scope = { mission };
  enforce(db, "mission.inspect", mission, scope);
  const policy = enforce(
    db,
    action === "submit" ? "mission.run" : "mission.resume",
    mission,
    scope,
  );
  requireSource(db, scope, policy);
  const plan = motor.get("mission");
  // A pause left on a suspended mission was meant for an execution that ended.
  // The explicit resume supersedes it. An automatic recovery never does.
  check(plan.state === "SUSPENDED" || !existsSync(motor.flag), "Pending pause");
  check(unresolvedCommands(db.records, mission, own) === 0, "Uncertain effect");
  const binding = hash([
    db.root,
    custody,
    db.events[0].spec.digest,
    mission,
    action,
    plan.fingerprint,
    plan.revision,
    motor.get("locks"),
    motor.get("dag"),
    motor.get("loop"),
    policy.policyHash,
  ]);
  return { motor, plan, binding, policy };
}

// Derived from the stored intent, so existing queue files need no new field.
// The expiry distinguishes two requests for the same plan.
const receiptKey = (j: Job) =>
  hash([j.binding, j.session, j.expires]).slice(0, 32);
const requestHash = (action: string, binding: string, session: string | null) =>
  hash([action, binding, session]);

// commandPhase also covers plans and pauses. Only these outcomes can close
// an execution, including takeover and owner settlement of an imported copy.
const executionEnds = new Set([
  "FINISHED",
  "SUSPENDED",
  "BLOCKED",
  "REJECTED",
  "INTERRUPTED",
  "CANCELLED",
]);

// Only this request's own local receipt can authorize a recovery. A recovery
// records a resume under the original key and keeps the original request hash.
function receiptOf(db: Journal, j: Job) {
  const path = commandPath(receiptKey(j));
  const receipt = db.records.get(path);
  if (!receipt) {
    check(!j.claimed, "Missing supervisor receipt");
    return;
  }
  const { spec } = receipt;
  const phase = commandPhase(spec);
  const recovery = spec.recovers !== undefined;
  const resume = j.action === "resume" || recovery;
  check(
    spec.category === "control-command" &&
      spec.origin === "supervisor" &&
      spec.mission === j.mission &&
      spec.requestHash === requestHash(j.action, j.binding, j.session) &&
      spec.action === (resume ? "resume" : "run") &&
      spec.automatic === (j.automatic ? true : undefined) &&
      (!recovery ||
        (j.claimed &&
          typeof spec.recovers === "string" &&
          (j.recovered ||
            (phase === "SETTLED" && spec.recovers === j.claimed)))) &&
      (phase === "SETTLED"
        ? executionEnds.has(spec.status)
        : phase === "OPEN" &&
          ["PENDING", "REVIEW_REQUIRED"].includes(spec.status) &&
          !importedCommand(db.events, path)),
    "Unverified supervisor receipt",
  );
  return receipt;
}

// A settled receipt is final, whoever settled it, and retires its intent.
function settledResult(db: Journal, receipt?: Entry) {
  if (!receipt || commandPhase(receipt.spec) !== "SETTLED") return null;
  const { status } = receipt.spec;
  return {
    state: ["SUSPENDED", "FINISHED"].includes(status)
      ? String(status)
      : blocked.status,
    sequence: db.seq,
  };
}

// This is a private dispatch intent. Only the journal determines mission
// state, task ownership, remaining budget and checkpoint eligibility.
// A claim commits its receipt under the writer lease before saving the queue.
// After a crash an unclaimed intent can therefore already have a receipt.
export class MissionQueue {
  private jobs: Job[] = [];
  // Requests that left the queue without a result. The owner decides on them.
  private aside: Aside[] = [];
  private active?: { db: Journal; motor: Maestro; lease: Lease };
  private busy = false;
  private stalled = false;
  private opened = false;
  private reviewing?: NodeJS.Timeout;
  private closing = false;
  private draining = false;
  // Whether the host itself ends, asked when the service has to end.
  private hostEnds?: Promise<boolean>;
  private turning = false;
  private answered = 0;
  private wake?: NodeJS.Timeout;
  private looking?: NodeJS.Timeout;
  private writerCheckAt: number | null = null;
  private writerRefusals = 0;
  // Waits between missions, for this instance only. A job loaded from the file
  // has no known start of its wait.
  private readonly starts: Sample[] = [];
  private readonly queued = new Map<string, number>();
  private idleFrom = performance.now();
  private writerWaitMs = 0;
  private readonly cancel = new AbortController();
  private last: { state: string; sequence: number } | null = null;
  private readonly custody: string;
  private readonly control: string;
  private readonly file: string;
  private readonly occurrences: Occurrences;
  private readonly instance = randomUUID();
  private readonly started = new Date().toISOString();
  constructor(
    private root: string,
    state: string,
    private closed: () => void,
    private readonly agents?: (db: Journal) => AgentSupport,
  ) {
    admitWriter(root);
    keepVerified(root);
    this.custody = journalCustody(root);
    this.occurrences = new Occurrences(root, this.custody, {
      guard: (db) => this.guard(db),
      waiting: (mission) => {
        const job = this.jobs.find((j) => j.mission === mission);
        return job ? (job.window?.missed ? "MISSED" : "QUEUED") : null;
      },
      submit: (db, schedule, mission, due, latest) =>
        this.enqueue(db, "submit", mission, due, latest, schedule),
      retire: (mission) =>
        this.save(
          this.jobs.filter(
            (j) => j.mission !== mission || !j.schedule || j.claimed,
          ),
        ),
      unclaimed: () =>
        this.jobs.flatMap((j) => (j.schedule && !j.claimed ? j.mission : [])),
      full: () => this.full(),
      changed: () => this.look(),
    });
    const db = openSettled(root);
    try {
      removeUndoCopies(root);
      this.file = safe(
        state,
        "queue-" +
          hash([root, this.custody, db.events[0].spec.digest]) +
          ".json",
      );
      this.control = enforce(db, "center.start", "maestro").policyHash;
      enforce(db, "host.read", "maestro");
      const contents = privateText(this.file, "queue");
      if (contents !== null) {
        const stored = JSON.parse(contents);
        check(
          [1, 2, 3].includes(stored.version) &&
            typeof stored.stalled === "boolean" &&
            Array.isArray(stored.jobs) &&
            stored.jobs.length <= capacity,
          "Invalid queue",
        );
        const ids = new Set<string>();
        for (const j of stored.jobs) {
          check(
            typeof j.mission === "string" &&
              id(j.mission).length <= 32 &&
              !ids.has(j.mission) &&
              (j.action === "submit" || j.action === "resume") &&
              typeof j.recovered === "boolean" &&
              Number.isSafeInteger(j.expires) &&
              j.expires <= Date.now() + lifetime &&
              typeof j.binding === "string" &&
              /^[0-9a-f]{64}$/.test(j.binding) &&
              [j.session, j.claimed].every(
                (v) =>
                  v === null ||
                  (typeof v === "string" && /^[0-9a-f-]{36}$/.test(v)),
              ),
            "Invalid intent",
          );
          if (stored.version >= 2) {
            check(Object.hasOwn(j, "window"), "Missing schedule information");
            if (j.window !== null) {
              validateWindow(j.window, j.binding, j.expires);
              check(
                j.action === "submit" && !(j.window.missed && j.claimed),
                "Invalid scheduled intent",
              );
            } else delete j.window;
          } else check(!Object.hasOwn(j, "window"), "Unknown schedule version");
          check(
            j.schedule === undefined ||
              (typeof j.schedule === "string" && j.window),
            "Invalid schedule owner",
          );
          if (stored.version === 3) {
            check(Object.hasOwn(j, "automatic"), "Missing resume information");
            if (j.automatic === null) delete j.automatic;
          }
          if (j.automatic !== undefined) {
            // A legacy boolean did not preserve the shutdown or consent.
            const offer = readReturn(j.automatic);
            check(
              stored.version === 3 &&
                j.action === "resume" &&
                !j.window &&
                j.session !== null &&
                offer?.binding === j.binding &&
                offer?.expires === j.expires &&
                (offer?.recovered === j.recovered ||
                  (j.claimed && j.recovered)),
              "Invalid automatic resume",
            );
            j.automatic = offer;
          }
          ids.add(j.mission);
        }
        check(
          stored.jobs.filter((j: Job) => j.claimed !== null).length <= 1,
          "Multiple owners",
        );
        this.occurrences.restore(stored.started ?? {});
        this.stalled = stored.stalled;
        if (stored.last) {
          const { state, sequence } = stored.last;
          check(
            ["SUSPENDED", "FINISHED", "BLOCKED"].includes(state) &&
              Number.isSafeInteger(sequence) &&
              sequence >= 0,
            "Invalid dispatch receipt",
          );
          this.last = { state, sequence };
        }
        this.jobs = stored.jobs;
        this.aside = readAside(stored.setAside);
        check(
          stored.version !== 3 || this.jobs.some((j) => j.automatic),
          "Missing automatic resume",
        );
      }
      try {
        // Compares every projected file now, before a request can wait for it.
        db.project();
      } catch {
        // The first mission makes the same comparison and refuses.
      }
    } finally {
      db.close();
    }
  }
  private save(jobs: Job[], aside = this.aside) {
    // Older queues may already be overcommitted. They may drain, but no
    // publication can add to that deficit or discard a retained request.
    check(
      jobs.length <= capacity &&
        aside.length <= asideCapacity &&
        jobs.length + aside.length <=
          Math.max(asideCapacity, this.jobs.length + this.aside.length),
      "Queue retention full. Review retained requests",
    );
    // Older readers cannot enforce a window (v2) or recheck an automatic
    // offer (v3). Keep them from dispatching either as a manual request.
    const version = jobs.some((j) => j.automatic)
      ? 3
      : jobs.some((j) => j.window)
        ? 2
        : 1;
    const text = JSON.stringify({
      version,
      // Ties the file to this project after its journal is replaced.
      root: digest(this.root),
      schedules: this.occurrences.active,
      started: this.occurrences.started,
      jobs:
        version === 1
          ? jobs
          : jobs.map((j) => ({
              ...j,
              window: j.window ?? null,
              ...(version === 3 ? { automatic: j.automatic ?? null } : {}),
            })),
      last: this.last,
      stalled: this.stalled,
      ...(aside.length ? { setAside: aside } : {}),
    });
    check(Buffer.byteLength(text) <= queueLimit, "Queue too large");
    atomic(this.file, text);
    this.jobs = jobs;
    this.aside = aside;
    for (const mission of this.queued.keys())
      if (!jobs.some((j) => j.mission === mission)) this.queued.delete(mission);
  }
  private full() {
    if (this.jobs.length >= capacity) return true;
    if (this.jobs.length + this.aside.length < asideCapacity) return false;
    const db = openSettled(this.root);
    try {
      this.guard(db);
      db.current();
      return this.jobs.length + this.retained(db).length >= asideCapacity;
    } finally {
      db.close();
    }
  }
  private retained(db: Journal) {
    return this.aside.filter((entry) => !superseded(db.records, entry));
  }
  // Work left in the queue of a replaced journal. It is only counted.
  private orphans(db: Journal) {
    return orphanedQueues(
      this.file,
      this.root,
      (mission) =>
        db.records.get("missions/" + mission + "/mission.yaml")?.spec.state,
    ).length;
  }
  private guard(db: Journal) {
    check(
      this.custody === journalCustody(this.root) &&
        enforce(db, "center.start", "maestro").policyHash === this.control,
      "Host changed",
    );
    enforce(db, "host.read", "maestro");
  }
  // Settle receipts the journal can prove. Without an intent left in this
  // queue, nothing will recover an interrupted claim automatically.
  private sweep() {
    const db: Journal = new Journal(this.root, false, false, () =>
      this.guard(db),
    );
    try {
      this.guard(db);
      return settleCommands(db, {
        takeover: (_, r) =>
          r.spec.origin === "supervisor" &&
          !this.jobs.some((j) => j.mission === r.spec.mission),
      });
    } finally {
      db.close();
    }
  }
  // A lease can outlive the process that held it. Review again when it ends.
  private review() {
    clearTimeout(this.reviewing);
    if (this.closing || this.draining) return;
    let retry: number | null = Date.now() + 5000;
    if (!this.active && !this.turning)
      try {
        retry = this.sweep();
      } catch {
        // Receipts stay open and keep blocking their own missions.
        retry = Date.now() + 30000;
      }
    if (retry !== null)
      this.reviewing = setTimeout(
        () => this.review(),
        Math.max(1000, retry - Date.now() + 100),
      ).unref();
  }
  // The owner can still pause a mission that the service is stopping.
  private pause(
    { db, motor, lease }: NonNullable<MissionQueue["active"]>,
    source: unknown,
  ) {
    const service = isService(source);
    const request = hash([service ? "service-stop" : "pause", lease.owner]);
    const key = request.slice(0, 32);
    const prior = db.records.get(commandPath(key));
    if (prior) return duplicate({ status: String(prior.spec.status) });
    check(
      !(service ? existsSync(motor.flag) : heldByOwner(motor.flag)) &&
        pausable(motor, lease),
      "No active work",
    );
    const mission = motor.name;
    return pauseCommand(
      db,
      motor,
      lease,
      key,
      {
        mission,
        origin: "supervisor",
        requestHash: request,
      },
      enforce(db, "mission.pause", mission, { mission }),
      source,
    );
  }
  request(verb: string, mission: string, due?: string, latest?: string) {
    this.answered++;
    if (verb === "stop") {
      const cancelled = this.closing
        ? 0
        : this.jobs.length - (this.active ? 1 : 0);
      this.stop();
      return { status: "DRAINING", cancelled };
    }
    check(
      !this.closing &&
        (!this.draining || ["status", "doctor", "pause"].includes(verb)),
      "Draining",
    );
    if (this.active)
      return this.answer(this.active.db, verb, mission, due, latest);
    const db = openSettled(this.root);
    try {
      this.guard(db);
      // Settling writes through its own connection, so it precedes the snapshot.
      if (
        !this.stalled &&
        !this.turning &&
        (verb === "submit" || verb === "resume") &&
        unresolvedCommands(db.records, mission)
      )
        this.sweep();
      return db.snapshot(() => this.answer(db, verb, mission, due, latest));
    } finally {
      db.close();
    }
  }
  private answer(
    db: Journal,
    verb: string,
    mission: string,
    due?: string,
    latest?: string,
  ) {
    this.guard(db);
    if (verb === "drain") return this.drain(db);
    if (verb === "status" || verb === "doctor") return this.report(db);
    check(!this.stalled, "Reconciliation required");
    if (verb === "pause") {
      check(this.active, "No active work");
      db.heartbeat(this.active.lease);
      return this.pause(this.active, "maestro-pause");
    }
    check(verb === "submit" || verb === "resume", "Unknown command");
    return this.enqueue(db, verb, mission, due, latest);
  }
  private drain(db: Journal) {
    db.current();
    this.rest();
    return { status: "DRAINING", cancelled: 0 };
  }
  // Nothing new starts, and the queue stays for the next start.
  private rest() {
    this.draining = true;
    if (!this.active) this.cancel.abort();
    clearTimeout(this.wake);
    clearTimeout(this.reviewing);
    if (!this.busy) this.closed();
  }
  // The process has to end and nobody cancelled the queue. It rests before the
  // mission stops, so no other one starts in between. `source` says who asks,
  // and an unknown one counts as the owner.
  leave(source?: unknown) {
    if (this.closing) return;
    this.rest();
    if (!this.active) return;
    if (isService(source))
      this.hostEnds ??=
        source === "signal" ? shuttingDown() : Promise.resolve(true);
    this.interrupt(source);
  }
  private interrupt(source: unknown) {
    if (!this.active) return;
    try {
      this.guard(this.active.db);
      this.active.db.heartbeat(this.active.lease);
      this.pause(this.active, source);
    } catch {
      // On a denied pause let the already bounded operation drain.
    }
  }
  // Dispatch has stopped. Allow an owner control already on its way through
  // IPC to reach request() while this session can still accept a pause.
  // Called once per execution. Repeated signals cannot extend this window.
  private async finishServicePause(lease: Lease) {
    const active = this.active;
    check(active?.lease === lease, "Service pause lost its executor");
    if (!this.closing && this.draining && this.hostEnds) await delay(100);
    check(
      this.active === active && pausable(active.motor, lease),
      "Service pause lost its session",
    );
    this.guard(active.db);
    active.db.current();
    active.db.heartbeat(lease);
  }
  private phase() {
    if (this.stalled) return "BLOCKED";
    if (this.active) return "RUNNING";
    if (this.writerCheckAt !== null) return "WAITING_WRITER";
    if (this.busy && !this.turning) return "RECOVERING";
    if (this.jobs.some((j) => !j.window?.missed)) return "WAITING";
    return this.jobs.length ? "REVIEW_REQUIRED" : "IDLE";
  }
  private windows(now: number) {
    const state = (j: Job, window: StartWindow) => {
      if (j.claimed) return "CLAIMED";
      if (window.missed) return "MISSED";
      if (now >= window.latest) return "OVERDUE";
      return now >= window.due ? "DUE" : "SCHEDULED";
    };
    return this.jobs.flatMap((j) =>
      j.window
        ? [{ ...describeWindow(j.window), state: state(j, j.window) }]
        : [],
    );
  }
  private report(db: Journal) {
    enforce(db, "mission.inspect", "journal");
    const observation = observeStatus(db);
    const writer = db.writerStatus();
    if (this.active)
      check(
        writer?.owner === this.active.lease.owner &&
          writer.expires > Date.now(),
        "Stale worker",
      );
    const now = Date.now();
    const windows = this.windows(now);
    this.guard(db);
    db.current();
    return {
      status: "OBSERVED",
      observedAt: new Date(now).toISOString(),
      writerRefusals: this.writerRefusals,
      refill: summarize(this.starts),
      nextWriterCheck: this.writerCheckAt
        ? new Date(this.writerCheckAt).toISOString()
        : null,
      windows,
      instance: this.instance,
      started: this.started,
      phase: this.phase(),
      queueDepth:
        this.jobs.length -
        (this.busy &&
        !this.stalled &&
        !this.turning &&
        this.writerCheckAt === null
          ? 1
          : 0),
      // Automatic recovery never overrides a pause left by a dead execution.
      heldByPause:
        this.stalled &&
        this.jobs.some(
          (j) => j.claimed && heldByOwner(new Maestro(db, j.mission).flag),
        ),
      setAside: this.aside
        .filter((a) => stands(db.records, a))
        .slice(0, capacity)
        .map((a) => ({
          mission: a.mission,
          reason: a.reason,
          since: new Date(a.at).toISOString(),
          ...(a.origin ? { origin: a.origin, by: a.by ?? null } : {}),
          ...(a.waits ? { waits: a.waits } : {}),
          next: asideCommand(db.records, a),
        })),
      orphanedQueues: this.orphans(db),
      rulesChanged: [...db.records.values()].some(
        ({ kind, spec }) =>
          kind === "Mission" &&
          spec.state === "SUSPENDED" &&
          spec.reason === rulesChanged,
      ),
      activeTasks: this.active ? observation.tasks.active : 0,
      executor: "native-local",
      agents: "UNKNOWN",
      last: this.last,
    };
  }
  private enqueue(
    db: Journal,
    verb: Job["action"],
    mission: string,
    due?: string,
    latest?: string,
    schedule?: string,
  ) {
    const queued = this.jobs.find((j) => j.mission === mission);
    const { plan, binding, policy } = admission(
      db,
      mission,
      verb,
      this.custody,
      queued && db.records.get(commandPath(receiptKey(queued))),
    );
    // A lost reply may repeat the request. Report it instead of adding work.
    const requested = scheduleBinding(
      binding,
      due !== undefined
        ? { due: Date.parse(due), latest: Date.parse(latest ?? "") }
        : undefined,
    );
    if (queued?.action === verb && queued.binding === requested)
      return duplicate({
        status: queued.claimed ? "CLAIMED" : "QUEUED",
        ...(queued.window ? describeWindow(queued.window) : {}),
        expiresAt: new Date(queued.expires).toISOString(),
      });
    check(!queued && this.jobs.length < capacity, "Duplicate or full");
    if (verb === "submit" && plan.state !== "PLANNING") {
      const request = requestHash(verb, requested, null);
      const receipt = [...db.records.values()].findLast(
        (r) => r.spec.origin === "supervisor" && r.spec.requestHash === request,
      );
      if (receipt) return duplicate({ status: String(receipt.spec.status) });
    }
    check(
      plan.state === (verb === "submit" ? "PLANNING" : "SUSPENDED"),
      "Mission unavailable",
    );
    check(
      verb === "resume"
        ? !continuityView(db)(mission).resumeRefusal
        : !lostAttempt(db.records, mission),
      "Checkpoint requires review",
    );
    const now = Date.now();
    const window =
      due !== undefined
        ? startWindow(binding, now, due, latest ?? "")
        : undefined;
    const job: Job = {
      ...(window ? { window } : {}),
      ...(schedule ? { schedule } : {}),
      action: verb,
      mission,
      binding: scheduleBinding(binding, window),
      session: plan.session ?? null,
      expires: now + lifetime,
      claimed: null,
      recovered: false,
    };
    this.checkSchedule(db, job, policy);
    requireSource(db, { mission }, policy);
    db.current();
    // A manual request replaces the notice for its own mission. A scheduled
    // occurrence cannot consume an operator's outstanding request.
    const retained = this.retained(db);
    const aside = schedule
      ? retained
      : retained.filter((a) => a.mission !== mission);
    check(
      !aside.some((entry) => entry.mission === mission) &&
        this.jobs.length + 1 + aside.length <= asideCapacity,
      "Queue retention full or mission already retained",
    );
    this.save([...this.jobs, job], aside);
    this.queued.set(mission, performance.now());
    setImmediate(() => this.start());
    return {
      status: "QUEUED",
      ...(window ? describeWindow(window) : {}),
      expiresAt: new Date(job.expires).toISOString(),
    };
  }
  stop() {
    if (this.closing) return;
    const claimed = this.jobs.some((j) => j.claimed);
    if (this.jobs.length || this.aside.length)
      atomic(
        this.file + ".stopped-" + this.instance,
        JSON.stringify({
          jobs: this.jobs,
          at: Date.now(),
          ...(this.aside.length ? { setAside: this.aside } : {}),
        }),
      );
    const prior = this.stalled;
    this.stalled = false;
    try {
      this.save([], []);
    } catch (e) {
      this.stalled = prior;
      throw e;
    }
    this.closing = true;
    clearTimeout(this.wake);
    clearTimeout(this.reviewing);
    this.cancel.abort();
    this.interrupt("maestro-stop");
    if (!this.active && claimed && !this.busy) {
      try {
        this.sweep();
      } catch {
        // The open receipt stays visible. The next start settles it.
      }
    }
    if (!this.busy) this.closed();
  }
  private reconcile(now: number, current?: Job): "PARKED" | undefined {
    const expired = (j: Job) =>
      !j.claimed && j.window && !j.window.missed && now >= j.window.latest;
    const due = this.jobs.filter((j) =>
      j.window ? expired(j) : !j.claimed && now >= j.expires,
    );
    if (!due.length) return;
    // Check the whole batch before changing any job. An open receipt may be
    // waiting on a writer. Only a proven rejection means nothing started.
    const db = openSettled(this.root);
    const rejected: Job[] = [];
    try {
      this.guard(db);
      for (const j of due) {
        const receipt = receiptOf(db, j);
        check(
          !unresolvedCommands(db.records, j.mission) &&
            (!receipt || receipt.spec.status === "REJECTED"),
          "Expiry requires receipt reconciliation",
        );
        if (receipt) rejected.push(j);
      }
    } finally {
      db.close();
    }
    for (const j of rejected) {
      if (j.schedule) this.save(this.jobs.filter((job) => job !== j));
      else this.setAside(j, because("NOT_STARTED"));
    }
    if (this.jobs.some(expired))
      this.save(
        this.jobs.map((j) =>
          expired(j) && j.window
            ? { ...j, window: { ...j.window, missed: true } }
            : j,
        ),
      );
    // An expired request leaves the queue, so the others go on.
    for (const j of this.jobs)
      if (!j.claimed && !j.window && now >= j.expires)
        this.setAside(j, because("REQUEST_EXPIRED"));
    // The same object was observed before and covered by the successful
    // writes above. Absence or a matching mission name alone proves nothing.
    if (current && due.includes(current)) return "PARKED";
  }
  private setAside(job: Job, leaves: Leaves, session = job.session) {
    const { mission } = job;
    let retained = this.aside;
    if (
      retained.length >= asideCapacity ||
      retained.some((a) => a.mission === mission)
    ) {
      const db = openSettled(this.root);
      try {
        this.guard(db);
        db.current();
        retained = this.retained(db);
      } finally {
        db.close();
      }
    }
    check(
      !retained.some((a) => a.mission === mission),
      "Mission already retained. Review retained requests",
    );
    this.save(this.jobs.filter((j) => j.mission !== mission), [
      ...retained,
      { mission, session, at: Date.now(), ...leaves },
    ]);
    // Its receipt has no job anymore, so the review can close it.
    this.review();
  }
  // The journal changed on disk. Wait a moment, so one commit is one look.
  private look() {
    if (this.busy || this.closing || this.draining) return;
    this.looking ??= setTimeout(() => {
      this.looking = undefined;
      this.start();
    }, 200).unref();
  }
  start() {
    clearTimeout(this.wake);
    if (this.busy || this.closing || this.draining) return;
    const opening = !this.opened;
    this.opened = true;
    if (opening) {
      this.review();
      const claim = this.stalled && this.jobs.find((j) => j.claimed);
      if (claim) {
        // Review a held claim once per start. Dispatch refuses to execute it
        // while the queue is stalled.
        this.busy = true;
        void this.settle(claim);
        return;
      }
      try {
        // Without a claim nothing was in doubt. Each request is checked again.
        if (this.stalled) {
          this.stalled = false;
          this.save(this.jobs);
        }
        this.returns();
      } catch {
        this.stalled = true;
      }
    }
    if (this.stalled) return;
    const now = Date.now();
    try {
      this.reconcile(now);
    } catch {
      this.stalled = true;
      return;
    }
    // An outstanding claim always takes precedence over unrelated work.
    const job =
      this.jobs.find((j) => j.claimed) ??
      this.jobs.find(
        (j) => !j.window || (!j.window.missed && now >= j.window.due),
      );
    if (!job) {
      const known = String(this.occurrences.active);
      const next = this.occurrences.advance();
      try {
        if (known !== String(this.occurrences.active)) this.save(this.jobs);
      } catch {
        this.stalled = true;
        return;
      }
      const dated = this.jobs.flatMap((j) =>
        j.window && !j.window.missed ? j.window.due : [],
      );
      if (dated.length) dated.push(Date.now() + 1000);
      const due = Math.min(next, ...dated);
      if (Number.isFinite(due))
        this.wake = setTimeout(
          () => this.start(),
          Math.min(scheduleCheckMs, Math.max(1, due - Date.now())),
        );
      return;
    }
    this.busy = true;
    this.writerWaitMs = 0;
    void this.settle(job);
  }
  private async settle(job: Job) {
    try {
      let result;
      try {
        result = await this.perform(job);
      } catch (error) {
        if (this.closing || this.released(job, error)) return;
        if (
          !(error instanceof SourceDenied) &&
          this.jobs.includes(job) &&
          this.reconcile(Date.now(), job) === "PARKED"
        )
          return;
        this.stalled = true;
        this.last = { state: blocked.status, sequence: 0 };
        this.save(this.jobs);
        return;
      }
      if (result && !this.closing) await this.conclude(job, result);
    } catch {
      // The previous atomic snapshot remains the reconciliation input.
      this.stalled = true;
    } finally {
      this.active = undefined;
      this.busy = false;
      this.idleFrom = performance.now();
      if (this.closing || this.draining) this.closed();
      else setImmediate(() => this.start());
    }
  }
  // Only confirmed source drift can retire an unclaimed scheduled intent.
  // Its schedule finds the unused plan and records why it did not start.
  private dropped(job: Job) {
    if (!job.schedule || job.claimed || !this.jobs.includes(job)) return false;
    check(journalCustody(this.root) === this.custody, "Host changed");
    const db = openSettled(this.root);
    try {
      this.guard(db);
      const { mission } = job;
      if (
        db.records.has(commandPath(receiptKey(job))) ||
        (db.writerStatus()?.expires ?? 0) > Date.now() ||
        [...db.records].some(
          ([path, { spec }]) =>
            path.startsWith("operations/center/") &&
            spec.mission === mission &&
            commandPhase(spec) !== "SETTLED",
        )
      )
        return false;
      const { plan, binding, policy } = admission(
        db,
        mission,
        job.action,
        this.custody,
      );
      if (
        plan.state !== "PLANNING" ||
        job.binding !== scheduleBinding(binding, job.window)
      )
        return false;
      this.checkSchedule(db, job, policy);
      requireSource(db, { mission }, policy);
      this.save(this.jobs.filter((j) => j !== job));
      return true;
    } finally {
      db.close();
    }
  }
  private async conclude({ mission }: Job, { last, aside }: Outcome) {
    const ends = await this.hostEnds;
    // `maestro stop` can arrive during the wait.
    if (this.closing) return;
    if (last) this.last = last;
    const current = this.jobs.find((j) => j.mission === mission);
    if (aside === "HOLD") this.save(this.jobs);
    else if (current && aside)
      this.setAside(
        current,
        aside.return
          ? { ...aside, return: { ...aside.return, ending: ends === true } }
          : aside,
        this.sessionOf(mission),
      );
    else this.save(this.jobs.filter((j) => j.mission !== mission));
  }
  private sessionOf(mission: string): string | null {
    const db = openSettled(this.root);
    try {
      return new Maestro(db, mission).get("mission").session ?? null;
    } finally {
      db.close();
    }
  }
  // Once per start. A mission that ended with its host can go in front again,
  // if the owner turned that on. Each entry has one chance.
  private returns() {
    const offered = this.aside.filter((a) => a.return);
    if (!offered.length) return;
    const db = openSettled(this.root);
    try {
      this.guard(db);
      const back: Job[] = [];
      const overcommitted =
        this.jobs.length + this.aside.length > asideCapacity;
      const left = this.aside.flatMap((entry): Aside[] => {
        const { return: offer, ...kept } = entry;
        if (!offer) return [entry];
        const { mission, session } = entry;
        const waits =
          overcommitted || this.jobs.length + back.length >= capacity
            ? "QUEUE_FULL"
            : !stands(db.records, entry)
              ? "MISSION_MOVED"
              : null;
        const job: Job = {
          automatic: offer,
          action: "resume",
          mission,
          binding: offer.binding,
          session,
          expires: offer.expires,
          claimed: null,
          recovered: offer.recovered,
        };
        if (waits) return [{ ...kept, waits }];
        const refused = this.refusal(db, job);
        if (refused) return [{ ...kept, ...refused }];
        back.push(job);
        return [];
      });
      this.save([...back, ...this.jobs], left);
    } finally {
      db.close();
    }
  }
  // A request without a claim and without a receipt never started. If the
  // journal proves why, it leaves the queue and the others go on. A cause that
  // concerns every request, such as another writer, is not released.
  private released(job: Job, error: unknown) {
    if (error instanceof SourceDenied) return false;
    if (job.schedule) return error === sourceDrift && this.dropped(job);
    if (!this.jobs.includes(job) || job.claimed) return false;
    // The next start checks it again.
    if (this.draining) return true;
    check(journalCustody(this.root) === this.custody, "Host changed");
    const db = openSettled(this.root);
    try {
      if (
        db.records.has(commandPath(receiptKey(job))) ||
        unresolvedCommands(db.records, job.mission)
      )
        return false;
      if (job.window && Date.now() >= job.window.latest) return false;
      this.guard(db);
      const cause = this.cause(db, job);
      if (!cause) return false;
      if (cause === "MOVED") this.save(this.jobs.filter((j) => j !== job));
      else this.setAside(job, cause);
      return true;
    } finally {
      db.close();
    }
  }
  // Why a request that never started cannot start. MOVED: the owner already ran
  // the mission in another way, and its own record tells the result.
  private cause(db: Journal, j: Job): Leaves | "MOVED" | null {
    const agents = this.agents?.(db);
    const motor = new Maestro(db, j.mission, agents);
    const plan = motor.get("mission");
    const resume = j.action === "resume";
    if (
      (plan.session ?? null) !== j.session ||
      plan.state !== (resume ? "SUSPENDED" : "PLANNING")
    )
      return "MOVED";
    const refused = this.refusal(db, j);
    if (refused) return refused;
    if (!this.unchanged(db, j)) return because("PLAN_CHANGED");
    const { refusals } = examine(
      { db, records: motor, resume, agents },
      budget(db, j.mission),
      new PauseSignal(motor.flag, resume),
    );
    // An unsettled delivery stops every mission, not only this one.
    refusals.delete("DELIVERY");
    return refusals.size ? because("NOT_ADMITTED") : null;
  }
  // The request is bound to the plan, the policy and the journal of its day.
  private unchanged(db: Journal, j: Job) {
    try {
      const { binding } = admission(
        db,
        j.mission,
        j.action,
        this.custody,
        db.records.get(commandPath(receiptKey(j))),
      );
      return j.binding === scheduleBinding(binding, j.window);
    } catch (error) {
      if (error instanceof SourceDenied) throw error;
      return false;
    }
  }
  // What only the owner can decide, before anything runs.
  private refusal(db: Journal, j: Job): Leaves | null {
    const origin = j.claimed ? ({ origin: "CRASH", by: null } as const) : {};
    if (Date.now() >= j.expires)
      return { reason: "REQUEST_EXPIRED", ...origin };
    if (!j.claimed) {
      if (!j.automatic) return null;
      const waits = mayReturn(db, j.mission, j.automatic, {
        host: currentHost(),
        custody: this.custody,
        agents: this.agents?.(db),
      });
      if (waits) return { reason: "SERVICE_STOPPED", origin: "SERVICE", waits };
    }
    if (openRuns(db.records, j.mission).length)
      return { reason: "AGENT_CALL_UNSETTLED", ...origin };
    const { flag } = new Maestro(db, j.mission);
    // The system ended a supervisor that was already stopping this mission.
    if (j.claimed && stoppedForService(flag))
      return { reason: "SERVICE_STOPPED", origin: "SERVICE", by: "signal" };
    // A claim with a pause of the owner stays held for review.
    if (heldByOwner(flag)) return j.claimed ? null : because("OPERATOR_PAUSED");
    return this.unchanged(db, j) ? null : { reason: "PLAN_CHANGED", ...origin };
  }
  // The journal proves an interrupted claim. Anything else stays held.
  private sound(db: Journal, mission: string) {
    return ["CONSISTENT", "INTERRUPTED"].includes(
      continuityView(db)(mission).checkpoint.status,
    );
  }
  // A mission that ended only because its supervisor had to end leaves the
  // queue and waits. The journal says who stopped it, so a crash at any moment
  // here changes nothing.
  private follow(
    db: Journal,
    j: Job,
    last: NonNullable<Outcome["last"]>,
  ): Outcome {
    const receipt = receiptOf(db, j);
    const plan = new Maestro(db, j.mission).get("mission");
    // Rejected: the supervisor ended before the mission began.
    if (receipt?.spec.status === "REJECTED")
      return j.schedule ? { last } : { last, aside: because("NOT_STARTED") };
    // Takeover or settlement of an import never offers an automatic return.
    if (
      receipt?.spec.status === "INTERRUPTED" ||
      receipt?.spec.status === "CANCELLED"
    )
      return { last };
    if (
      plan.state !== "SUSPENDED" ||
      plan.reason !== serviceStopped ||
      (j.claimed && plan.session !== j.claimed)
    )
      return { last };
    if (receipt && commandPhase(receipt.spec) !== "SETTLED")
      return { last, aside: "HOLD" };
    const { origin, by } = plan.stoppedBy ?? stoppedBy(undefined);
    return {
      last,
      aside: {
        reason: "SERVICE_STOPPED",
        origin,
        by,
        return: this.offer(db, j),
      },
    };
  }
  // What a later return is checked against. Undefined: this request can never
  // return by itself. The rules are compared with the original request first, so
  // a rule that changed in between is not adopted here.
  private offer(db: Journal, j: Job): Return | undefined {
    if (j.window || !this.hostEnds || !this.unchanged(db, j)) return undefined;
    try {
      const { binding } = admission(db, j.mission, "resume", this.custody);
      return {
        binding,
        expires: j.expires,
        recovered: j.recovered,
        host: currentHost(),
        // Known when the host answered. See conclude.
        ending: false,
        rules: rulesOf(db, j.mission, this.agents?.(db)),
      };
    } catch {
      return undefined;
    }
  }
  // Observe contention only before the first claim. This connection has
  // no write access and cannot renew, release or borrow another lease.
  private async waitForWriter(
    j: Job,
    budget: { end: number; sleeps: number },
    yieldOnce: boolean,
  ): Promise<"PARKED" | undefined> {
    const probe = openSettled(this.root);
    try {
      this.guard(probe);
      for (;;) {
        undoInterrupted(this.root);
        const writer = probe.writerStatus();
        const now = Date.now();
        const observed = performance.now();
        const remaining = budget.end - observed;
        check(
          this.custody === journalCustody(this.root) &&
            this.jobs.includes(j) &&
            now < j.expires &&
            (!j.window || now < j.window.latest) &&
            remaining > 0,
          "Admission expired",
        );
        if (writer)
          check(Number.isSafeInteger(writer.expires), "Invalid writer");
        const ttl = (writer?.expires ?? now) - now;
        if (ttl <= 0 && !yieldOnce) return;
        check(
          budget.sleeps < 64 && ttl <= 30500,
          "Writer wait needs reconciliation",
        );
        // Yield to pending drain/stop requests even when a competing writer
        // has already released between the refusal and this observation.
        yieldOnce = false;
        budget.sleeps++;
        const allowed = Math.min(
          1000,
          remaining,
          ttl,
          j.expires - now,
          (j.window?.latest ?? j.expires) - now,
        );
        const wait = Math.max(1, Math.ceil(allowed));
        this.writerCheckAt = now + wait;
        // Only the sleep requested for a live lease explains idle time.
        // A clean probe, a forced yield and a late wake are not writer waits.
        const start = performance.now();
        const until = observed + allowed;
        try {
          await delay(wait, undefined, { signal: this.cancel.signal });
        } catch (error) {
          if (!this.cancel.signal.aborted) throw error;
        }
        this.writerWaitMs += Math.max(
          0,
          Math.min(performance.now(), until) - start,
        );
        if (this.draining || this.closing) return;
        if (this.reconcile(Date.now(), j) === "PARKED") return "PARKED";
      }
    } finally {
      this.writerCheckAt = null;
      probe.close();
    }
  }

  // Starting a mission in a long journal blocks this process for seconds.
  // Answer what waits. Nothing may write here, and the job is still queued.
  private async turn() {
    this.turning = true;
    const end = performance.now() + 2000;
    let seen;
    try {
      do {
        seen = this.answered;
        await delay(20);
      } while (seen !== this.answered && performance.now() < end);
    } finally {
      this.turning = false;
    }
  }
  private async perform(j: Job): Promise<Outcome | undefined> {
    if (!j.claimed) {
      const budget = { end: performance.now() + 60_000, sleeps: 0 };
      const refused = new Error("Writer occupied before claim");
      const leaving = new Error("Stopping before claim");
      const gate: LeaseAdmission = {
        turn: async () => {
          await this.turn();
          if (this.draining || this.closing) throw leaving;
        },
        validate: () => {
          const now = Date.now();
          check(
            !this.draining &&
              !this.closing &&
              this.jobs.includes(j) &&
              !j.claimed &&
              now < j.expires &&
              performance.now() < budget.end &&
              (!j.window ||
                (!j.window.missed &&
                  j.window.due <= now &&
                  now < j.window.latest)),
            "Stale admission",
          );
        },
        occupied: () => {
          throw refused;
        },
      };
      let retry = false;
      for (;;) {
        if ((await this.waitForWriter(j, budget, retry)) === "PARKED") return;
        await this.turn();
        if (this.draining || this.closing) return;
        try {
          return await this.dispatch(j, gate);
        } catch (error) {
          if (error === leaving) return;
          if (error !== refused) throw error;
          this.writerRefusals++;
          retry = true;
        }
      }
    } else {
      const probe = openSettled(this.root);
      let wait = 0;
      try {
        this.guard(probe);
        const writer = probe.writerStatus();
        if (writer && writer.expires > Date.now()) {
          check(writer.owner === j.claimed, "Different writer");
          wait = writer.expires - Date.now() + 100;
          check(wait <= 30500, "Unexpected lease");
        }
      } finally {
        probe.close();
      }
      if (wait > 0) {
        try {
          await delay(wait, undefined, { signal: this.cancel.signal });
        } catch (error) {
          if (!this.cancel.signal.aborted) throw error;
        }
        if (this.draining || this.closing) return;
      }
    }
    return this.dispatch(j);
  }

  private async dispatch(
    j: Job,
    gate?: LeaseAdmission,
  ): Promise<Outcome | undefined> {
    check(
      !this.closing &&
        !this.draining &&
        this.jobs.includes(j) &&
        journalCustody(this.root) === this.custody,
      "Stale intent",
    );
    const db: Journal = new Journal(this.root, false, false, () =>
      this.guard(db),
    );
    try {
      this.guard(db);
      // A crash can separate a committed event from its YAML view.
      if (j.claimed) {
        // Another control can arrive between comparisons. A normal drain
        // leaves the claim intact for the next authorized supervisor.
        const currentClaim = () => {
          if (this.closing || this.draining) return false;
          check(this.jobs.includes(j), "Stale intent");
          this.guard(db);
          db.current();
          return true;
        };
        await caughtUp(db, () => {
          if (currentClaim()) db.project(true);
        });
        if (!currentClaim()) return;
      }
      const path = commandPath(receiptKey(j));
      if (receiptOf(db, j)) {
        const writer = settleCommands(db, { mission: j.mission });
        const current = receiptOf(db, j);
        check(current, "Missing supervisor receipt");
        const settled = settledResult(db, current);
        if (settled) {
          this.stalled = false;
          return this.follow(db, j, settled);
        }
        // A failed run awaiting review cannot authorize an automatic resume.
        check(
          writer === null &&
            j.claimed &&
            current.spec.status === "PENDING" &&
            commandPhase(current.spec) === "OPEN" &&
            new Maestro(db, j.mission).get("mission").session === j.claimed,
          "Unsettled supervisor receipt",
        );
      }
      if (!j.claimed || this.sound(db, j.mission)) {
        const refused = this.refusal(db, j);
        if (refused) {
          // A refusal stops recovery, but it cannot retire a live claim.
          // Only the journal can prove this exact execution was interrupted.
          if (j.claimed) {
            this.guard(db);
            const writer = settleCommands(db, {
              mission: j.mission,
              takeover: (p, r) => p === path && r.spec.origin === "supervisor",
            });
            check(
              writer === null &&
                receiptOf(db, j)?.spec.status === "INTERRUPTED" &&
                !unresolvedCommands(db.records, j.mission),
              "Unsettled supervisor receipt",
            );
          }
          this.stalled = false;
          return { aside: refused };
        }
      }
      check(!this.stalled && Date.now() < j.expires, "Stale intent");
      const admitted = admission(
        db,
        j.mission,
        j.action,
        this.custody,
        db.records.get(path),
        this.agents?.(db),
      );
      requireSource(db, { mission: j.mission }, admitted.policy);
      check(
        j.binding === scheduleBinding(admitted.binding, j.window),
        "Plan changed",
      );
      const concluded = this.concluded(db, j, admitted.plan);
      // Legacy queues may have more requests than retention slots. Finish
      // reconciling known outcomes, but never start or recover a run whose
      // interruption could leave it without a slot.
      if (!concluded && this.jobs.length + this.aside.length > asideCapacity) {
        this.stalled = true;
        this.save(this.jobs);
        return;
      }
      const last = concluded ?? (await this.execute(db, j, admitted, gate));
      // An explicit stop already archived and cleared the queue. A service
      // stop instead needs the new lease and spent recovery of this receipt.
      if (this.closing) return { last };
      const current = this.jobs.find(
        (job) =>
          job.mission === j.mission && commandPath(receiptKey(job)) === path,
      );
      check(current, "Dispatch receipt changed");
      return this.follow(db, current, last);
    } finally {
      this.active = undefined;
      db.close();
    }
  }
  // A claim whose mission already ended has nothing left to run.
  private concluded(db: Journal, j: Job, plan: Data) {
    if (
      !j.claimed ||
      plan.session !== j.claimed ||
      !["FINISHED", "SUSPENDED", "BLOCKED"].includes(plan.state)
    )
      return null;
    // Earlier builds commit a terminal transition before its checkpoint.
    // Retain an interrupted claim for reconciliation until both agree.
    check(
      continuityView(db)(j.mission).checkpoint.status === "CONSISTENT",
      "Unsettled terminal checkpoint",
    );
    return { state: String(plan.state), sequence: db.seq };
  }
  // Refuses an intent that no longer matches its mission.
  private checkIntent(
    db: Journal,
    j: Job,
    { plan, policy }: ReturnType<typeof admission>,
    resume: boolean,
  ) {
    this.checkSchedule(db, j, policy);
    if (j.claimed !== null)
      check(
        !j.window &&
          !j.recovered &&
          plan.session === j.claimed &&
          ["RUNNING", "VERIFYING"].includes(plan.state),
        "Unknown or exhausted claim",
      );
    else
      check(
        (plan.session ?? null) === j.session &&
          plan.state === (resume ? "SUSPENDED" : "PLANNING"),
        "Stale session",
      );
    check(
      resume
        ? !continuityView(db)(j.mission).resumeRefusal
        : !lostAttempt(db.records, j.mission),
      "Checkpoint requires review",
    );
  }
  // The consent of the operator can end while an occurrence waits.
  private checkSchedule(
    db: Journal,
    j: Job,
    policy: ReturnType<typeof admission>["policy"],
  ) {
    check(!j.schedule || permitted(db, j.mission), "Schedule not active");
    if (
      j.schedule &&
      !schedules(db).some(
        (s) =>
          s.name === j.schedule &&
          s.last?.mission === j.mission &&
          s.policyHash === policy.policyHash,
      )
    )
      throw new SourceDenied("Schedule policy changed");
  }
  // Runs under the lease of the new execution, before its first commit.
  private claim(
    { db, motor, lease }: NonNullable<MissionQueue["active"]>,
    j: Job,
    { plan, policy }: ReturnType<typeof admission>,
    receipt: () => Change[],
  ) {
    const recovering = j.claimed !== null;
    // Maestro honors a pause aimed at a new execution by itself.
    const pausing = () =>
      recovering
        ? existsSync(motor.flag)
        : !!j.automatic && heldByOwner(motor.flag);
    db.current();
    this.guard(db);
    check(Date.now() < j.expires && !pausing(), "Expired or pausing");
    const scope = { mission: j.mission };
    const observed = missionSource(db, scope, undefined, policy);
    if (
      observed.revision !== plan.revision ||
      observed.fingerprint !== plan.fingerprint
    )
      throw sourceDrift;
    db.heartbeat(lease, 30000);
    this.guard(db);
    // The owner may have revoked consent while this job waited for a writer
    // or another supervisor. Recheck under the lease, before any receipt.
    // A durable claim instead follows the single crash recovery policy.
    if (j.automatic && !recovering)
      check(!this.refusal(db, j), "Automatic resume no longer admitted");
    check(
      !this.closing && !this.draining && Date.now() < j.expires && !pausing(),
      "Stale claim",
    );
    const now = Date.now();
    check(this.jobs.includes(j), "Intent changed");
    // No other writer can hold or end the schedule while this lease lasts.
    this.checkSchedule(db, j, policy);
    check(
      !j.window ||
        (!j.window.missed && now >= j.window.due && now < j.window.latest),
      "Outside start window",
    );
    requireSource(db, scope, policy);
    if (!recovering) {
      db.commit(receipt(), lease);
      requireSource(db, scope, policy);
    }
    this.save(
      this.jobs.map((other) =>
        other === j
          ? {
              ...j,
              claimed: lease.owner,
              // One recovery for each request, also after it returned.
              recovered: recovering || j.recovered,
            }
          : other,
      ),
    );
    this.active = { db, motor, lease };
    if (!recovering) this.sample(j);
  }
  // From the moment the job could start and this queue was free. Waiting for
  // another writer is explained time.
  private sample(j: Job) {
    const now = performance.now();
    const queued = this.queued.get(j.mission);
    const due = j.window ? now - (Date.now() - j.window.due) : 0;
    const elapsed = now - Math.max(this.idleFrom, queued ?? 0, due);
    const waitedMs = Math.max(0, Math.round(elapsed));
    this.starts.push({
      waitedMs,
      explainedMs: Math.min(waitedMs, Math.round(this.writerWaitMs)),
      gap: queued === undefined || elapsed < 0,
    });
    if (this.starts.length > 200) this.starts.shift();
    this.queued.delete(j.mission);
  }
  private async execute(
    db: Journal,
    j: Job,
    admitted: ReturnType<typeof admission>,
    gate?: LeaseAdmission,
  ) {
    const recovering = j.claimed !== null;
    const resume = recovering || j.action === "resume";
    const { motor, policy } = admitted;
    this.checkIntent(db, j, admitted, resume);
    const key = receiptKey(j);
    const path = commandPath(key);
    const receipt = () => [
      audit(db, policy),
      command(
        db,
        key,
        {
          requestHash: requestHash(j.action, j.binding, j.session),
          decision: policy.id,
          action: resume ? "resume" : "run",
          mission: j.mission,
          origin: "supervisor",
          ...(recovering
            ? { recovers: j.claimed, stoppedBy: { origin: "CRASH", by: null } }
            : {}),
          // What the next return has to exceed. See mayReturn.
          ...(j.automatic
            ? { automatic: true, completed: completed(db.records, j.mission) }
            : {}),
        },
        "PENDING",
      ),
    ];
    // Maestro admits only the open receipt it is handed.
    requireSource(db, { mission: j.mission }, policy);
    if (recovering) db.commit(receipt());
    let result;
    try {
      result = await motor.run(
        resume,
        (lease) => this.claim({ db, motor, lease }, j, admitted, receipt),
        gate,
        recovering ? db.records.get(path) : undefined,
        policy,
        (lease) => this.finishServicePause(lease),
      );
    } catch (error) {
      // Leave a pending receipt available for reconciliation after revocation.
      if (error instanceof SourceDenied) throw error;
      try {
        failCommand(db, path);
      } catch {
        // An open receipt keeps blocking dispatch until it is reconciled.
      }
      const settled = settledResult(db, receiptOf(db, j));
      if (settled) return settled;
      throw error;
    }
    try {
      finishCommand(db, path, String(result.state));
    } catch {
      // Another writer won the lease. The journal still proves the result
      // for the next settlement.
      this.review();
    }
    return { state: String(result.state), sequence: db.seq };
  }
}
