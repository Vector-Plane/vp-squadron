import { existsSync, lstatSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { observeStatus } from "../control-api/state.js";
import { Maestro } from "./index.js";
import { Journal } from "../storage/journal.js";
import { journalCustody } from "../storage/custody.js";
import { enforce } from "../governance/index.js";
import { discover } from "../discovery/index.js";
import { atomic, check, digest, id, safe } from "../policies/files.js";
import type { Lease, LeaseAdmission } from "../domain/journal.js";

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

function admission(
  db: Journal,
  mission: string,
  action: Job["action"],
  custody: string,
) {
  const motor = new Maestro(db, mission);
  const scope = { mission };
  enforce(db, "mission.inspect", mission, scope);
  const policy = enforce(
    db,
    action === "submit" ? "mission.run" : "mission.resume",
    mission,
    scope,
  );
  const plan = motor.get("mission");
  check(!existsSync(motor.flag), "Pending pause");
  for (const [path, record] of db.records) {
    if (
      path.startsWith("operations/center/") &&
      record.spec.mission === mission
    )
      check(
        !["PENDING", "REVIEW_REQUIRED"].includes(record.spec.status) &&
          (record.spec.status !== "PAUSE_REQUESTED" ||
            record.spec.outcome === "PAUSED"),
        "Uncertain effect",
      );
  }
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
  return { motor, plan, binding };
}

// This is a private dispatch intent. Only the journal determines mission
// state, task ownership, remaining budget and checkpoint eligibility.
export class MissionQueue {
  private jobs: Job[] = [];
  private active?: { db: Journal; motor: Maestro; lease: Lease };
  private busy = false;
  private stalled = false;
  private closing = false;
  private draining = false;
  private wake?: NodeJS.Timeout;
  private writerCheckAt: number | null = null;
  private writerRefusals = 0;
  private readonly cancel = new AbortController();
  private last: { state: string; sequence: number } | null = null;
  private readonly custody: string;
  private readonly control: string;
  private readonly file: string;
  private readonly instance = randomUUID();
  private readonly started = new Date().toISOString();
  constructor(
    private root: string,
    state: string,
    private closed: () => void,
  ) {
    this.custody = journalCustody(root);
    const db = new Journal(root, false, true);
    try {
      this.file = safe(
        state,
        "queue-" +
          hash([root, this.custody, db.events[0].spec.digest]) +
          ".json",
      );
      this.control = enforce(db, "center.start", "maestro").policyHash;
      enforce(db, "host.read", "maestro");
      if (existsSync(this.file)) {
        const st = lstatSync(this.file);
        check(
          st.isFile() &&
            st.nlink === 1 &&
            st.uid === process.getuid?.() &&
            !(st.mode & 0o077) &&
            st.size <= 32768,
          "Unsafe queue",
        );
        const stored = JSON.parse(readFileSync(this.file, "utf8"));
        check(
          (stored.version === 1 || stored.version === 2) &&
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
          ids.add(j.mission);
        }
        check(
          stored.jobs.filter((j: Job) => j.claimed !== null).length <= 1,
          "Multiple owners",
        );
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
        jobs: timed
          ? jobs.map((j) => ({ ...j, window: j.window ?? null }))
          : jobs,
        last: this.last,
        stalled: this.stalled,
      }),
    );
    this.jobs = jobs;
  }
  private guard(db: Journal) {
    check(
      this.custody === journalCustody(this.root) &&
        enforce(db, "center.start", "maestro").policyHash === this.control,
      "Host changed",
    );
    enforce(db, "host.read", "maestro");
  }
  request(verb: string, mission: string, due?: string, latest?: string) {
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
    const db = this.active?.db ?? new Journal(this.root, false, true);
    try {
      this.guard(db);
      if (verb === "drain") {
        db.current();
        this.draining = true;
        if (!this.active) this.cancel.abort();
        clearTimeout(this.wake);
        if (!this.busy) this.closed();
        return { status: "DRAINING", cancelled: 0 };
      }
      if (verb === "status" || verb === "doctor") {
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
        const windows = this.jobs.flatMap((j) =>
          j.window
            ? [
                {
                  ...describeWindow(j.window),
                  state: j.claimed
                    ? "CLAIMED"
                    : j.window.missed
                      ? "MISSED"
                      : now >= j.window.latest
                        ? "OVERDUE"
                        : now >= j.window.due
                          ? "DUE"
                          : "SCHEDULED",
                },
              ]
            : [],
        );
        this.guard(db);
        db.current();
        return {
          status: "OBSERVED",
          observedAt: new Date(now).toISOString(),
          writerRefusals: this.writerRefusals,
          nextWriterCheck: this.writerCheckAt
            ? new Date(this.writerCheckAt).toISOString()
            : null,
          windows,
          instance: this.instance,
          started: this.started,
          phase: this.stalled
            ? "BLOCKED"
            : this.active
              ? "RUNNING"
              : this.writerCheckAt !== null
                ? "WAITING_WRITER"
                : this.busy
                  ? "RECOVERING"
                  : this.jobs.some((j) => !j.window?.missed)
                    ? "WAITING"
                    : this.jobs.length
                      ? "REVIEW_REQUIRED"
                      : "IDLE",
          queueDepth:
            this.jobs.length -
            (this.busy && this.writerCheckAt === null ? 1 : 0),
          activeTasks: this.active ? observation.tasks.active : 0,
          executor: "native-local",
          agents: "UNKNOWN",
          last: this.last,
        };
      }
      check(!this.stalled, "Reconciliation required");
      if (verb === "pause") {
        check(
          this.active && !existsSync(this.active.motor.flag),
          "No active work",
        );
        db.heartbeat(this.active.lease);
        return this.active.motor.pause();
      }
      check(
        (verb === "submit" || verb === "resume") &&
          this.jobs.length < capacity &&
          !this.jobs.some((j) => j.mission === mission),
        "Duplicate or full",
      );
      const { plan, binding } = admission(db, mission, verb, this.custody);
      check(
        plan.state === (verb === "submit" ? "PLANNING" : "SUSPENDED"),
        "Mission unavailable",
      );
      const now = Date.now();
      const window =
        due !== undefined
          ? startWindow(binding, now, due, latest ?? "")
          : undefined;
      const job: Job = {
        ...(window ? { window } : {}),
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
      setImmediate(() => this.start());
      return {
        status: "QUEUED",
        ...(window ? describeWindow(window) : {}),
        expiresAt: new Date(job.expires).toISOString(),
      };
    } finally {
      if (this.active?.db !== db) db.close();
    }
  }
  stop() {
    if (this.closing) return;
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
    this.cancel.abort();
    if (this.active) {
      try {
        this.guard(this.active.db);
        this.active.db.heartbeat(this.active.lease);
        this.active.motor.pause();
      } catch {
        // On a denied pause let the already bounded operation drain.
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
  start() {
    clearTimeout(this.wake);
    if (
      this.busy ||
      this.closing ||
      this.draining ||
      this.stalled ||
      !this.jobs.length
    )
      return;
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
      const due = Math.min(
        ...this.jobs.map((j) =>
          j.window && !j.window.missed ? j.window.due : Infinity,
        ),
      );
      if (Number.isFinite(due))
        this.wake = setTimeout(
          () => this.start(),
          Math.max(1, Math.min(1000, due - Date.now())),
        );
      return;
    }
    this.busy = true;
    void this.settle(job);
  }
  private async settle(job: Job) {
    try {
      let result;
      try {
        result = await this.perform(job);
      } catch {
        if (this.closing) return;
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
      if (this.closing || this.draining) this.closed();
      else setImmediate(() => this.start());
    }
  }
  // Observe contention only before the first claim. This connection has
  // no write access and cannot renew, release or borrow another lease.
  private async waitForWriter(
    j: Job,
    budget: { end: number; sleeps: number },
    yieldOnce: boolean,
  ) {
    const probe = new Journal(this.root, false, true);
    try {
      this.guard(probe);
      for (;;) {
        const writer = probe.writerStatus();
        const now = Date.now();
        const remaining = budget.end - performance.now();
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
        const wait = Math.max(
          1,
          Math.min(
            1000,
            Math.ceil(remaining),
            ttl,
            j.expires - now,
            (j.window?.latest ?? j.expires) - now,
          ),
        );
        this.writerCheckAt = now + wait;
        try {
          await delay(wait, undefined, { signal: this.cancel.signal });
        } catch (error) {
          if (!this.cancel.signal.aborted) throw error;
        }
        if (this.draining || this.closing) return;
        this.reconcile(Date.now());
      }
    } finally {
      this.writerCheckAt = null;
      probe.close();
    }
  }

  private async perform(j: Job) {
    if (!j.claimed) {
      const budget = { end: performance.now() + 60_000, sleeps: 0 };
      const refused = new Error("Writer occupied before claim");
      const gate: LeaseAdmission = {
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
        if (this.draining || this.closing) return;
        try {
          return await this.dispatch(j, gate);
        } catch (error) {
          if (error !== refused) throw error;
          this.writerRefusals++;
          retry = true;
        }
      }
    } else {
      const probe = new Journal(this.root, false, true);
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
      !this.closing &&
        Date.now() < j.expires &&
        journalCustody(this.root) === this.custody,
      "Stale intent",
    );
    const db: Journal = new Journal(this.root, false, false, () =>
      this.guard(db),
    );
    try {
      this.guard(db);
      const { plan, motor, binding } = admission(
        db,
        j.mission,
        j.action,
        this.custody,
      );
      check(j.binding === scheduleBinding(binding, j.window), "Plan changed");
      if (
        j.claimed &&
        plan.session === j.claimed &&
        ["FINISHED", "SUSPENDED", "BLOCKED"].includes(plan.state)
      )
        return { state: String(plan.state), sequence: db.seq };
      const recovering = j.claimed !== null;
      const resume = recovering || j.action === "resume";
      if (recovering) {
        check(
          !j.window &&
            !j.recovered &&
            plan.session === j.claimed &&
            ["RUNNING", "VERIFYING"].includes(plan.state),
          "Unknown or exhausted claim",
        );
      } else {
        check(
          (plan.session ?? null) === j.session &&
            plan.state === (resume ? "SUSPENDED" : "PLANNING"),
          "Stale session",
        );
      }
      if (resume) {
        const cp = db.events.findLast((e) =>
          e.spec.path.startsWith(motor.base + "checkpoints/"),
        )?.spec.record.spec;
        check(
          cp &&
            cp.session === plan.session &&
            cp.executor === "native-local" &&
            cp.fingerprint === plan.fingerprint &&
            cp.revision === plan.revision &&
            cp.lockDigest === motor.get("locks").digest &&
            cp.ambiguous?.length === 0 &&
            (recovering || cp.reason === "PAUSED"),
          "Checkpoint requires review",
        );
      }
      const result = await motor.run(
        resume,
        (lease) => {
          db.current();
          this.guard(db);
          check(
            Date.now() < j.expires && !existsSync(motor.flag),
            "Expired or pausing",
          );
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
          check(
            Date.now() < j.expires && !existsSync(motor.flag),
            "Stale claim",
          );
          const now = Date.now();
          check(this.jobs.includes(j), "Intent changed");
          check(
            !j.window ||
              (!j.window.missed &&
                now >= j.window.due &&
                now < j.window.latest),
            "Outside start window",
          );
          this.save(
            this.jobs.map((other) =>
              other === j
                ? { ...j, claimed: lease.owner, recovered: recovering }
                : other,
            ),
          );
          this.active = { db, motor, lease };
        },
        gate,
      );
      return { state: String(result.state), sequence: db.seq };
    } finally {
      this.active = undefined;
      db.close();
    }
  }
}
