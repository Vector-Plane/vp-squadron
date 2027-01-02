import {
  commandPhase,
  continuityView,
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
import { privateText } from "../recovery/inspect.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { observeStatus } from "../control-api/state.js";
import { Maestro } from "./index.js";
import { Journal, openSettled, undoInterrupted } from "../storage/journal.js";
import { keepVerified } from "../storage/verified.js";
import { journalCustody } from "../storage/custody.js";
import { admitWriter } from "../storage/quarantine.js";
import { removeUndoCopies } from "../storage/undo-copies.js";
import { audit, enforce } from "../governance/index.js";
import { orphanedQueues } from "../recovery/watch.js";
import { Occurrences, permitted } from "./occurrences.js";
import { discover } from "../discovery/index.js";
import { atomic, check, digest, id, safe } from "../policies/files.js";
import { lostAttempt, type AgentSupport } from "../domain/execution.js";
import type { Change, Lease, LeaseAdmission } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";

import { summarize, type Sample } from "./refill.js";
import { rulesChanged } from "./session.js";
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
};
const capacity = 16;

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

// A settled receipt is final, whoever settled it, and retires its intent.
function settledResult(db: Journal, path: string) {
  const receipt = db.records.get(path);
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
// A claim first commits a receipt to the journal under the writer lease.
// Until then nothing was dispatched, so an unclaimed intent has no receipt.
export class MissionQueue {
  private jobs: Job[] = [];
  private active?: { db: Journal; motor: Maestro; lease: Lease };
  private busy = false;
  private stalled = false;
  private opened = false;
  private reviewing?: NodeJS.Timeout;
  private closing = false;
  private draining = false;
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
        this.save(this.jobs.filter((j) => j.mission !== mission)),
      unclaimed: () =>
        this.jobs.flatMap((j) => (j.schedule && !j.claimed ? j.mission : [])),
      full: () => this.jobs.length >= capacity,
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
        // Saving with this writer would discard parked requests. An automatic
        // offer also needs a consent check this supervisor cannot perform.
        check(
          (stored.version === 1 || stored.version === 2) &&
            !Object.hasOwn(stored, "setAside") &&
            typeof stored.stalled === "boolean" &&
            Array.isArray(stored.jobs) &&
            stored.jobs.length <= capacity,
          "Invalid queue",
        );
        const ids = new Set<string>();
        for (const j of stored.jobs) {
          check(
            typeof j.mission === "string" &&
              !Object.hasOwn(j, "automatic") &&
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
          if (stored.version === 2) {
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
  private save(jobs: Job[]) {
    // Legacy readers must refuse a dated intent instead of running it now.
    const timed = jobs.some((j) => j.window);
    atomic(
      this.file,
      JSON.stringify({
        version: timed ? 2 : 1,
        // Ties the file to this project after its journal is replaced.
        root: digest(this.root),
        schedules: this.occurrences.active,
        started: this.occurrences.started,
        jobs: timed
          ? jobs.map((j) => ({ ...j, window: j.window ?? null }))
          : jobs,
        last: this.last,
        stalled: this.stalled,
      }),
    );
    this.jobs = jobs;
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
  private pause({ db, motor, lease }: NonNullable<MissionQueue["active"]>) {
    const key = hash(["pause", lease.owner]).slice(0, 32);
    const prior = db.records.get(commandPath(key));
    if (prior) return duplicate({ status: String(prior.spec.status) });
    check(!existsSync(motor.flag) && pausable(motor, lease), "No active work");
    const mission = motor.name;
    return pauseCommand(
      db,
      motor,
      lease,
      key,
      {
        mission,
        origin: "supervisor",
        requestHash: hash(["pause", lease.owner]),
      },
      enforce(db, "mission.pause", mission, { mission }),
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
      return this.pause(this.active);
    }
    check(verb === "submit" || verb === "resume", "Unknown command");
    return this.enqueue(db, verb, mission, due, latest);
  }
  private drain(db: Journal) {
    db.current();
    this.draining = true;
    if (!this.active) this.cancel.abort();
    clearTimeout(this.wake);
    clearTimeout(this.reviewing);
    if (!this.busy) this.closed();
    return { status: "DRAINING", cancelled: 0 };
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
          (j) => j.claimed && existsSync(new Maestro(db, j.mission).flag),
        ),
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
    const { plan, binding } = admission(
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
    db.current();
    this.save([...this.jobs, job]);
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
    if (this.jobs.length)
      atomic(
        this.file + ".stopped-" + this.instance,
        JSON.stringify({ jobs: this.jobs, at: Date.now() }),
      );
    const prior = this.stalled;
    this.stalled = false;
    try {
      this.save([]);
    } catch (e) {
      this.stalled = prior;
      throw e;
    }
    this.closing = true;
    clearTimeout(this.wake);
    clearTimeout(this.reviewing);
    this.cancel.abort();
    if (this.active) {
      try {
        this.guard(this.active.db);
        this.active.db.heartbeat(this.active.lease);
        this.pause(this.active);
      } catch {
        // On a denied pause let the already bounded operation drain.
      }
    } else if (claimed && !this.busy) {
      try {
        this.sweep();
      } catch {
        // The open receipt stays visible. The next start settles it.
      }
    }
    if (!this.busy) this.closed();
  }
  private reconcile(now: number) {
    const expired = (j: Job) =>
      !j.claimed && j.window && !j.window.missed && now >= j.window.latest;
    if (this.jobs.some(expired))
      this.save(
        this.jobs.map((j) =>
          expired(j) && j.window
            ? { ...j, window: { ...j.window, missed: true } }
            : j,
        ),
      );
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
          Math.max(1, due - Date.now()),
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
      } catch {
        if (this.closing || this.dropped(job.mission)) return;
        // Never remove a failed or uncertain claim. Only a durably parked,
        // unclaimed occurrence allows unrelated dispatch to proceed.
        this.reconcile(Date.now());
        if (!this.jobs.find((j) => j.mission === job.mission)?.window?.missed) {
          this.stalled = true;
          this.last = { state: blocked.status, sequence: 0 };
          this.save(this.jobs);
        }
        return;
      }
      if (result && !this.closing) {
        this.last = result;
        this.save(this.jobs.filter((j) => j.mission !== job.mission));
      }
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
  // An occurrence without a claim and without a receipt never started. It only
  // leaves the queue. Its schedule finds the plan unused and records why.
  private dropped(mission: string) {
    const job = this.jobs.find((j) => j.mission === mission);
    if (!job?.schedule || job.claimed) return false;
    check(journalCustody(this.root) === this.custody, "Host changed");
    const db = openSettled(this.root);
    try {
      if (db.records.has(commandPath(receiptKey(job)))) return false;
    } finally {
      db.close();
    }
    this.save(this.jobs.filter((j) => j !== job));
    return true;
  }
  // Observe contention only before the first claim. This connection has
  // no write access and cannot renew, release or borrow another lease.
  private async waitForWriter(
    j: Job,
    budget: { end: number; sleeps: number },
    yieldOnce: boolean,
  ) {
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
        this.reconcile(Date.now());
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
  private async perform(j: Job) {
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
        await this.waitForWriter(j, budget, retry);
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

  private async dispatch(j: Job, gate?: LeaseAdmission) {
    check(
      !this.closing && journalCustody(this.root) === this.custody,
      "Stale intent",
    );
    const db: Journal = new Journal(this.root, false, false, () =>
      this.guard(db),
    );
    try {
      this.guard(db);
      // A crash can separate a committed event from its YAML view.
      if (j.claimed) db.project(true);
      const path = commandPath(receiptKey(j));
      if (db.records.has(path)) {
        settleCommands(db, { mission: j.mission });
        const settled = settledResult(db, path);
        if (settled) {
          this.stalled = false;
          return settled;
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
      check(
        j.binding === scheduleBinding(admitted.binding, j.window),
        "Plan changed",
      );
      return (
        this.concluded(db, j, admitted.plan) ??
        (await this.execute(db, j, admitted, gate))
      );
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
  private checkIntent(db: Journal, j: Job, plan: Data, resume: boolean) {
    this.checkSchedule(db, j);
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
  private checkSchedule(db: Journal, j: Job) {
    check(!j.schedule || permitted(db, j.mission), "Schedule not active");
  }
  // Runs under the lease of the new execution, before its first commit.
  private claim(
    { db, motor, lease }: NonNullable<MissionQueue["active"]>,
    j: Job,
    plan: Data,
    receipt: () => Change[],
  ) {
    const recovering = j.claimed !== null;
    // Maestro honors a pause aimed at a new execution by itself.
    const pausing = () => recovering && existsSync(motor.flag);
    db.current();
    this.guard(db);
    check(Date.now() < j.expires && !pausing(), "Expired or pausing");
    enforce(db, "inventory", j.mission, { mission: j.mission });
    enforce(db, "git.read", "repository", { mission: j.mission });
    const observed = discover(this.root);
    check(
      observed.revision === plan.revision &&
        observed.fingerprint === plan.fingerprint,
      "Drift",
    );
    db.heartbeat(lease, 30000);
    this.guard(db);
    check(Date.now() < j.expires && !pausing(), "Stale claim");
    const now = Date.now();
    check(this.jobs.includes(j), "Intent changed");
    // No other writer can hold or end the schedule while this lease lasts.
    this.checkSchedule(db, j);
    check(
      !j.window ||
        (!j.window.missed && now >= j.window.due && now < j.window.latest),
      "Outside start window",
    );
    if (!recovering) db.commit(receipt(), lease);
    this.save(
      this.jobs.map((other) =>
        other === j
          ? { ...j, claimed: lease.owner, recovered: recovering }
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
    { plan, motor, policy }: ReturnType<typeof admission>,
    gate?: LeaseAdmission,
  ) {
    const recovering = j.claimed !== null;
    const resume = recovering || j.action === "resume";
    this.checkIntent(db, j, plan, resume);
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
          ...(recovering ? { recovers: j.claimed } : {}),
        },
        "PENDING",
      ),
    ];
    // Maestro admits only the open receipt it is handed.
    if (recovering) db.commit(receipt());
    let result;
    try {
      result = await motor.run(
        resume,
        (lease) => this.claim({ db, motor, lease }, j, plan, receipt),
        gate,
        recovering ? db.records.get(path) : undefined,
      );
    } catch (error) {
      try {
        failCommand(db, path);
      } catch {
        // An open receipt keeps blocking dispatch until it is reconciled.
      }
      const settled = settledResult(db, path);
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
