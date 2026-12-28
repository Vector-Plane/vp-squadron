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
import type { Lease } from "../domain/journal.js";

type Job = {
  mission: string;
  action: "submit" | "resume";
  expires: number;
  binding: string;
  session: string | null;
  claimed: string | null;
  recovered: boolean;
};
const capacity = 16;
const lifetime = 16 * 60 * 60 * 1000;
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
          st.uid === process.getuid?.() &&
            !(st.mode & 0o077) &&
            st.size <= 32768,
          "Unsafe queue",
        );
        const stored = JSON.parse(readFileSync(this.file, "utf8"));
        check(
          stored.version === 1 &&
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
          ids.add(j.mission);
        }
        this.stalled = stored.stalled === true;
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
    atomic(
      this.file,
      JSON.stringify({
        version: 1,
        jobs,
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
  request(verb: string, mission: string) {
    if (verb === "stop") {
      const cancelled = this.closing
        ? 0
        : this.jobs.length - (this.active ? 1 : 0);
      this.stop();
      return { status: "DRAINING", cancelled };
    }
    check(!this.closing, "Draining");
    const db = this.active?.db ?? new Journal(this.root, false, true);
    try {
      this.guard(db);
      if (verb === "status") {
        enforce(db, "mission.inspect", "journal");
        const observation = observeStatus(db);
        const writer = db.writerStatus();
        if (this.active)
          check(
            writer?.owner === this.active.lease.owner &&
              writer.expires > Date.now(),
            "Stale worker",
          );
        return {
          status: "OBSERVED",
          instance: this.instance,
          started: this.started,
          phase: this.stalled
            ? "BLOCKED"
            : this.active
              ? "RUNNING"
              : this.busy
                ? "RECOVERING"
                : "IDLE",
          queueDepth: this.jobs.length - (this.busy ? 1 : 0),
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
      const job: Job = {
        action: verb,
        mission,
        binding,
        session: plan.session ?? null,
        expires: Date.now() + lifetime,
        claimed: null,
        recovered: false,
      };
      db.current();
      this.save([...this.jobs, job]);
      setImmediate(() => this.start());
      return {
        status: "QUEUED",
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
  start() {
    if (this.busy || this.closing || this.stalled || !this.jobs.length) return;
    this.busy = true;
    this.perform(this.jobs[0])
      .then(
        (result) => {
          this.last = result;
        },
        () => {
          this.stalled = true;
          this.last = { state: blocked.status, sequence: 0 };
        },
      )
      .finally(() => {
        this.active = undefined;
        this.busy = false;
        if (this.closing) {
          this.stalled = false;
          this.save([]);
          this.closed();
          return;
        }
        this.save(this.stalled ? this.jobs : this.jobs.slice(1));
        setImmediate(() => this.start());
      });
  }
  private async perform(j: Job) {
    if (j.claimed) {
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
      if (wait > 0)
        await delay(wait, undefined, { signal: this.cancel.signal });
    }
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
      check(j.binding === binding, "Plan changed");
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
      const result = await motor.run(resume, (lease) => {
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
        check(Date.now() < j.expires && !existsSync(motor.flag), "Stale claim");
        this.save([
          { ...j, claimed: lease.owner, recovered: recovering },
          ...this.jobs.slice(1),
        ]);
        this.active = { db, motor, lease };
      });
      return { state: String(result.state), sequence: db.seq };
    } finally {
      this.active = undefined;
      db.close();
    }
  }
}
