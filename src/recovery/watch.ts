// Independent observer for the supervisor, its queue and recorded missions.
// Like inspect, it runs on Node built-ins alone so a broken application cannot
// silence it. It never writes, signals, claims, renews, repairs or restarts.
import { createHash } from "node:crypto";
import {
  closeSync,
  openSync,
  readSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statfsSync,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  checkStore,
  FailureLedger,
  header,
  identity,
  importCustody,
  privateText,
  store,
  verifyEvent,
} from "./inspect.js";

// Shared by standalone recovery and update preflight. An occupied address
// blocks a second start, but says nothing about the identity of its holder.
const socketHeader = /^Num +RefCount +Protocol +Flags +Type +St +Inode +Path$/;
const socketRow =
  /^(?:[0-9a-f]{8}|[0-9a-f]{16}): [0-9A-F]{8} [0-9A-F]{8} [0-9A-F]{8} [0-9A-F]{4} [0-9A-F]{2} +[0-9]{1,20}(?: ([^\n]*))?$/;
const address = /^@squadron-maestro-([0-9a-f]{64})$/;
const nameBytes = 108;

// Linux socket paths are byte strings and can contain line breaks. Preserve
// byte lengths and stop on an incomplete or oversized table. No partial result
// can establish absence.
function* socketLines() {
  const buffer = Buffer.alloc(64 * 1024);
  const fd = openSync("/proc/net/unix", "r");
  let tail = "";
  let left = 16 * 1024 * 1024;
  try {
    for (;;) {
      const size = readSync(fd, buffer, 0, buffer.length, null);
      if (!size) break;
      left -= size;
      if (left < 0) throw Error("Socket table too large");
      const parts = (tail + buffer.toString("latin1", 0, size)).split("\n");
      tail = parts.pop()!;
      if (tail.length > 256) throw Error("Unknown socket row");
      yield* parts;
    }
    if (tail) throw Error("Incomplete socket table");
  } finally {
    closeSync(fd);
  }
}

export function supervisors(): Set<string> {
  const projects = new Set<string>();
  let started = false;
  let name: string | undefined;
  function finishRow() {
    const match = name && address.exec(name);
    if (match) projects.add(match[1]);
  }
  for (const line of socketLines()) {
    if (!started) {
      if (!socketHeader.test(line)) throw Error("Unknown socket table");
      started = true;
      continue;
    }
    const fields = socketRow.exec(line);
    if (fields) {
      finishRow();
      name = fields[1];
    } else {
      // A name may imitate a row fragment. Only count a complete address
      // following the kernel columns, never a suffix of another socket name.
      if (name === undefined || /^[0-9a-f]+:/i.test(line))
        throw Error("Unknown socket row");
      name += "\n" + line;
    }
    if (name && name.length > nameBytes) throw Error("Invalid socket name");
  }
  if (!started) throw Error("Missing socket table");
  finishRow();
  return projects;
}

const interval = 5000;
const replyLimit = 5000;
const replyBytes = 16 * 1024;
// A task closes its attempt right after its deadline. Allow that commit.
const grace = 5000;
const longestLease = 30500;
const longestIdleSlot = 60_000;
const missionId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
// Stored numbers can be valid integers and still lie outside the Date range.
const instant = (value: unknown): value is number =>
  whole(value) && value <= 8.64e15;
const iso = (ms: number | null) =>
  instant(ms) ? new Date(ms).toISOString() : null;
const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

// reason: [state, nextAction, guidance]
const outcomes = {
  NO_PENDING_WORK: [
    "IDLE",
    "NONE",
    "No queued or running work was found. No action is needed.",
  ],
  MISSION_PAUSED: [
    "PAUSED",
    "AWAIT_OPERATOR_RESUME",
    "The mission was paused on request. It stays paused until you resume it.",
  ],
  MISSION_STOPPED_BY_SERVICE: [
    "PAUSED",
    "AWAIT_OPERATOR_RESUME",
    "The supervisor was stopped while this mission ran. It waits until you resume it, unless maestro autoresume is on and the computer or your session restarted.",
  ],
  MISSION_WAITING: [
    "PAUSED",
    "REVIEW_WAITING_TASKS",
    "The mission waits for a decision or for a limit to change. Read waiting and vacancy in mission status.",
  ],
  PLAN_RULES_CHANGED: [
    "PAUSED",
    "REVIEW_MISSION_DRIFT",
    "The mission stopped because the rules of its plan changed or could not be read. Use mission drift to see the difference. Restore the planned version before you resume, or plan a new mission.",
  ],
  START_WINDOW_PENDING: [
    "SCHEDULED",
    "WAIT_FOR_START",
    "Queued work is waiting for its start time. Keep the supervisor running.",
  ],
  DISPATCH_PENDING: [
    "SCHEDULED",
    "OBSERVE_AGAIN",
    "Queued work can start now. Observe again in a few seconds.",
  ],
  WRITER_BUSY: [
    "WAITING_WRITER",
    "WAIT_FOR_WRITER",
    "Queued work is waiting for another writer to finish. Do not clear its lease.",
  ],
  RECOVERY_PENDING: [
    "WAITING_WRITER",
    "WAIT_FOR_WRITER",
    "The supervisor is waiting for an interrupted lease to expire before its single recovery attempt.",
  ],
  UNIDENTIFIED_WRITER: [
    "WAITING_WRITER",
    "WAIT_FOR_WRITER",
    "A writer that matches no running mission holds the lease. Observe again after it expires.",
  ],
  WITHIN_DEADLINE: [
    "PROGRESSING",
    "NONE",
    "The mission holds a current lease and is within its deadline.",
  ],
  PAUSE_REQUESTED: [
    "PROGRESSING",
    "WAIT_FOR_PAUSE",
    "A pause was requested. The current step is finishing.",
  ],
  ADMISSION: [
    "PROGRESSING",
    "OBSERVE_AGAIN",
    "The supervisor is starting or closing a mission.",
  ],
  LEASE_EXPIRED: [
    "STALLED",
    "RECONCILE_MISSION",
    "The mission is recorded as running but its lease expired. Confirm that its process ended and review mission status before you decide to resume.",
  ],
  LEASE_RELEASED: [
    "STALLED",
    "RECONCILE_MISSION",
    "The mission is recorded as running but its writer stopped. Review the original error and mission status before you decide to resume.",
  ],
  LEASE_LOST: [
    "STALLED",
    "RECONCILE_MISSION",
    "The mission is recorded as running but another writer took the lease. That writer can be another mission or a recovery that is starting. Wait for it, then review mission status.",
  ],
  DEADLINE_PASSED: [
    "STALLED",
    "INSPECT_WRITER",
    "The deadline passed without a recorded result while the lease is still current. Inspect the process that runs this mission.",
  ],
  SLOT_IDLE: [
    "STALLED",
    "INSPECT_WRITER",
    "Work is ready and a slot has been empty for over 60 seconds without a recorded reason. The lease is still current, so inspect the process that runs this mission.",
  ],
  RECOVERY_INTERRUPTED: [
    "STALLED",
    "RECONCILE_MISSION",
    "A recovery stopped before the mission was running again. Review mission status and the checkpoint before you decide to resume.",
  ],
  COMMIT_UNSETTLED: [
    "STALLED",
    "RECONCILE_DELIVERY",
    "A confirmed commit has no recorded result, and missions do not start until it has one. Run delivery reconcile with the ID in delivery. Its preview shows what the branch has and changes nothing.",
  ],
  IMPORT_QUARANTINED: [
    "REVIEW_REQUIRED",
    "REVIEW_RECOVERY_RELEASE",
    "This project is a restored or imported copy in quarantine. Nothing runs here until you review it with recovery release. Recorded missions describe the source, not this copy.",
  ],
  IMPORT_CUSTODY_UNREADABLE: [
    "REVIEW_REQUIRED",
    "IMPORT_INTO_NEW_TARGET",
    "The import marker is damaged or belongs to another directory. This copy stays blocked and recovery release refuses it. Preserve it and import again into a new empty target.",
  ],
  RECONCILIATION_REQUIRED: [
    "REVIEW_REQUIRED",
    "CHECK_JOURNAL_BEFORE_RETRY",
    "The supervisor holds its queue after a failed or uncertain dispatch. Review the journal before you retry.",
  ],
  MISSION_BLOCKED: [
    "REVIEW_REQUIRED",
    "REVIEW_BLOCKER",
    "The mission stopped as blocked and will not continue by itself. Review its reason and evidence in mission status. A blocked task needs a new mission ID.",
  ],
  TASK_BLOCKED: [
    "REVIEW_REQUIRED",
    "REVIEW_BLOCKER",
    "A task is blocked or its attempt ID is missing. Review the reason and evidence in mission status. Resolve the blocker before planning a new mission ID.",
  ],
  LOGIN_LEAKED: [
    "REVIEW_REQUIRED",
    "REVIEW_BLOCKER",
    "Replace the exposed credential outside Squadron. Review mission status and outstanding costs before recovery. New consent cannot reopen this attempt.",
  ],
  QUEUE_ORPHANED: [
    "REVIEW_REQUIRED",
    "REVIEW_ORPHANED_QUEUE",
    "Work is still listed in a queue saved for another journal, not the one in use here. The supervisor never runs or deletes it. Compare its missions with this journal and submit again what is still wanted. Then move the file named in queue.orphaned out of the Squadron state directory.",
  ],
  SCHEDULE_HELD: [
    "REVIEW_REQUIRED",
    "REVIEW_SCHEDULE",
    "The supervisor stopped a recurring schedule and it starts nothing. Review its reason in schedule list. Then activate it again or end it.",
  ],
  STORAGE_FULL: [
    "REVIEW_REQUIRED",
    "FREE_DISK_SPACE",
    "No space is left on the disk of this project or of the Squadron state directory, so new work cannot be recorded. Free space there. Then check mission status and send again what was refused.",
  ],
  SCHEDULE_UNSERVED: [
    "SUPERVISOR_ABSENT",
    "DECIDE_SUPERVISOR_START",
    "A recurring schedule is active and no supervisor is running, so its next occurrence will not start. Start maestro serve if you still want it. Otherwise hold or end the schedule.",
  ],
  START_WINDOW_MISSED: [
    "REVIEW_REQUIRED",
    "REVIEW_MISSED_OCCURRENCE",
    "A scheduled start was missed. It will not run late. Review it and submit again if it is still wanted.",
  ],
  REQUEST_SET_ASIDE: [
    "REVIEW_REQUIRED",
    "REVIEW_SET_ASIDE_REQUEST",
    "A request left the queue without a result, for example because it expired. It will not run by itself and the other requests go on. Maestro status shows the reason and the next command.",
  ],
  NO_REPLY: [
    "SUPERVISOR_UNRESPONSIVE",
    "INSPECT_SUPERVISOR",
    "The supervisor accepts connections but did not answer in time. Check whether its process is suspended or overloaded. Do not start a second one.",
  ],
  QUEUE_WAITING: [
    "SUPERVISOR_ABSENT",
    "DECIDE_SUPERVISOR_START",
    "Work is queued and no supervisor is running. A drain also leaves this state. Start maestro serve only if you want the queue to run.",
  ],
  CLAIM_UNSETTLED: [
    "SUPERVISOR_ABSENT",
    "RECONCILE_CLAIM",
    "The supervisor ended with claimed or held work. Review mission status first. Starting maestro serve can recover a claim once.",
  ],
  JOURNAL_UNVERIFIED: [
    "UNKNOWN",
    "PRESERVE_AND_REVIEW_STORE",
    "The journal failed its checks. Preserve the files and compare a trusted copy in isolation.",
  ],
  JOURNAL_REWRITTEN: [
    "UNKNOWN",
    "PRESERVE_AND_REVIEW_STORE",
    "Recorded history changed or moved back during this watch. Preserve the files and compare a trusted copy. This watch cannot trust the journal again.",
  ],
  JOURNAL_REPLACED: [
    "UNKNOWN",
    "PRESERVE_AND_REVIEW_STORE",
    "Another journal file took the place of the observed one during this watch. Confirm who replaced it, then start a new watch.",
  ],
  STORE_UNAVAILABLE: [
    "UNKNOWN",
    "CHECK_OWNER_AND_STORE",
    "The journal is missing, not private or above 64 MiB. Check the current directory, owner and permissions.",
  ],
  STORE_BUSY: [
    "UNKNOWN",
    "OBSERVE_AGAIN",
    "The journal stayed locked. Observe again and then inspect the writing process if this continues.",
  ],
  TRANSACTION_UNSETTLED: [
    "UNKNOWN",
    "RECONCILE_WRITER",
    "An unfinished journal transaction blocks read-only access. Preserve a copy and confirm that the writer ended. Then run squadron runbook reconcile or start maestro serve.",
  ],
  LEASE_INVALID: [
    "UNKNOWN",
    "RECONCILE_WRITER",
    "The writer lease is not valid for the current clock. Check for a clock change and review the writer.",
  ],
  MISSION_UNREADABLE: [
    "UNKNOWN",
    "REVIEW_MISSION",
    "The mission has incomplete limits, inconsistent records or an unknown state. Review mission status.",
  ],
  QUEUE_UNREADABLE: [
    "UNKNOWN",
    "REVIEW_QUEUE",
    "The private queue cannot be read safely. Preserve it and check its owner and permissions.",
  ],
  QUEUE_MISMATCH: [
    "UNKNOWN",
    "REVIEW_QUEUE",
    "The supervisor reports queued work that its queue file does not show. Check that both use the same project and user directories.",
  ],
  SUPERVISOR_REFUSED: [
    "UNKNOWN",
    "CHECK_SUPERVISOR",
    "The supervisor refused the observation. Check its terminal, the local policy and the journal.",
  ],
  SUPERVISOR_UNREACHABLE: [
    "UNKNOWN",
    "CHECK_SUPERVISOR",
    "A supervisor may be starting, closing or using other user directories. Its state could not be observed.",
  ],
  OBSERVER_FAILED: [
    "UNKNOWN",
    "CHECK_OWNER_AND_STORE",
    "The observer could not finish. Check the current directory and inspect the journal with recovery inspect.",
  ],
  NOT_OBSERVED: [
    "UNKNOWN",
    "OBSERVE_AGAIN",
    "The watch ended before the first observation was complete.",
  ],
  INVALID_ARGUMENTS: [
    "UNKNOWN",
    "CHECK_USAGE",
    "Use recovery watch --offline --json, with an optional --for from 1 to 3600 seconds.",
  ],
  UNSUPPORTED_RUNTIME: [
    "UNKNOWN",
    "USE_SUPPORTED_RUNTIME",
    "Use Linux with Node 24.14 or later in the 24.x line.",
  ],
} as const;
type Reason = keyof typeof outcomes;
type Finding = {
  reason: Reason;
  mission?: string;
  deadline?: number;
  idleSince?: number;
  // An open receipt from the source refuses every resume in this copy.
  settle?: boolean;
  delivery?: string;
};

const calm = new Set<string>([
  "IDLE",
  "PAUSED",
  "SCHEDULED",
  "WAITING_WRITER",
  "PROGRESSING",
]);

// Reasons where an imported receipt must be settled before the next step.
const settleBeforeAdvice = new Set<string>([
  "MISSION_PAUSED",
  "MISSION_WAITING",
  "MISSION_STOPPED_BY_SERVICE",
  "TASK_BLOCKED",
  "LOGIN_LEAKED",
  "PLAN_RULES_CHANGED",
  "RECOVERY_INTERRUPTED",
  "LEASE_EXPIRED",
  "LEASE_RELEASED",
  "LEASE_LOST",
]);
const settleFirst = [
  "SETTLE_IMPORTED_RECEIPT",
  "This mission cannot resume in this copy while a request from the source is open. List it with recovery settle, check it at the source and close it here first.",
] as const;

type Spec = Record<string, any>;
type Row = { kind: string; spec: Spec; at: number; first: number };
type StoreFailure =
  | "JOURNAL_UNVERIFIED"
  | "JOURNAL_REWRITTEN"
  | "JOURNAL_REPLACED"
  | "STORE_UNAVAILABLE"
  | "STORE_BUSY"
  | "TRANSACTION_UNSETTLED";

// Verify the chain of each event once. When the file changes, compare every
// known event byte for byte with what was verified, then verify the new ones.
// An unchanged file is not reopened.
class Store {
  // What this watch has already verified. It outlives a failed read, so older
  // or different history cannot pass as a first observation.
  private anchor?: { custody: string; count: number; digest: string };
  private diverged?: "JOURNAL_REWRITTEN" | "JOURNAL_REPLACED";
  private seen = "";
  private count = 0;
  private head = "GENESIS";
  private genesis = "";
  private custody = "";
  private lastEvent: number | null = null;
  private imported = 0;
  private records = new Map<string, Row>();
  private failures = new FailureLedger();
  private writer: { owner: string; expires: number } | null = null;

  read() {
    let failure: StoreFailure = "STORE_UNAVAILABLE";
    if (this.diverged) return { status: this.diverged };
    try {
      const directory = identity(".squadron", true, true);
      const file = identity(store, false, true);
      const custody = custodyOf(directory, file);
      if (this.anchor && custody !== this.anchor.custody) {
        this.diverged = "JOURNAL_REPLACED";
        throw Error();
      }
      failure = "JOURNAL_UNVERIFIED";
      // Timestamps are coarse. The change counter separates close commits.
      // Both are taken before loading, so a later commit forces a new read.
      const bytes = header(store);
      const version = file + "/" + bytes.toString("hex", 24, 28);
      if (version !== this.seen) {
        const digest = this.load(bytes);
        this.seen = version;
        this.custody = custody;
        this.anchor = { custody, count: this.count, digest };
      }
      return {
        status: "CHECKED" as const,
        count: this.count,
        genesis: this.genesis,
        custody: this.custody,
        lastEvent: this.lastEvent,
        records: this.records,
        imported: this.imported,
        failures: this.failures,
        writer: this.writer,
      };
    } catch (error) {
      this.reset();
      if (this.diverged) return { status: this.diverged };
      const code =
        error instanceof Error && "errcode" in error
          ? Number(error.errcode) & 0xff
          : 0;
      // SQLITE_BUSY, then SQLITE_READONLY or SQLITE_CANTOPEN for a journal
      // that only a writer may roll back.
      if (code === 5) failure = "STORE_BUSY";
      else if (code === 8 || code === 14) failure = "TRANSACTION_UNSETTLED";
      return { status: failure };
    }
  }
  private reset() {
    this.seen = this.custody = this.genesis = "";
    this.count = 0;
    this.head = "GENESIS";
    this.lastEvent = null;
    this.imported = 0;
    this.records = new Map();
    this.failures = new FailureLedger();
    this.writer = null;
  }
  private load(bytes: Buffer) {
    // Opening a WAL store could create sidecars. Refuse it by its header.
    if (
      bytes.toString("latin1", 0, 16) !== "SQLite format 3\0" ||
      bytes[18] !== 1 ||
      bytes[19] !== 1
    )
      throw Error();
    const db = new DatabaseSync(store, {
      readOnly: true,
      timeout: 1000,
      enableDoubleQuotedStringLiterals: false,
    });
    const hash = createHash("sha256");
    const fresh: string[] = [];
    let writers;
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      checkStore(db);
      writers = db.prepare("SELECT id, owner, expires FROM writer").all();
      const total = Number(
        db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n,
      );
      db.exec("COMMIT");
      // Each batch holds the shared lock briefly. Reading a large journal in
      // one transaction could delay a mission heartbeat past its timeout.
      const batch = db.prepare(
        "SELECT seq, body FROM events WHERE seq>? AND seq<=? ORDER BY seq LIMIT 128",
      );
      let known = this.anchor?.count ?? 0;
      let read = 0;
      while (read < total) {
        const rows = batch.all(read, total);
        if (!rows.length) break;
        for (const row of rows) {
          const body = String(row.body);
          // A gap leaves the sequence behind and fails the check below.
          if (row.seq !== ++read) break;
          hash.update(read + ":" + body.length + ":").update(body);
          if (read > this.count) fresh.push(body);
          if (read === known) {
            if (hash.copy().digest("hex") !== this.anchor?.digest) break;
            known = 0;
          }
        }
        if (rows.at(-1)?.seq !== read) break;
      }
      if (known) this.diverged = "JOURNAL_REWRITTEN";
      if (known || !total || read !== total) throw Error();
    } finally {
      db.close();
    }
    for (const body of fresh) {
      const event = verifyEvent(body, ++this.count, this.head);
      const { path, record, digest, action } = event.spec;
      this.head = digest;
      this.genesis ||= digest;
      const at = Date.parse(event.metadata.createdAt);
      this.lastEvent = Number.isFinite(at) ? at : null;
      if (
        /^(missions|operations\/(budgets|center|schedules|deliveries))\//.test(
          path,
        )
      )
        this.records.set(path, {
          kind: record.kind,
          spec: record.spec,
          at,
          first: this.records.get(path)?.first ?? this.count,
        });
      if (action === "CUSTODY_RELEASED")
        this.imported = Number(record.spec.import?.sequence ?? this.count);
      this.failures.add(event);
    }
    const [writer] = writers;
    if (
      writers.length > 1 ||
      (writer &&
        (writer.id !== 1 ||
          typeof writer.owner !== "string" ||
          !whole(writer.expires)))
    )
      throw Error();
    this.writer = writer
      ? { owner: String(writer.owner), expires: Number(writer.expires) }
      : null;
    return hash.digest("hex");
  }
}
type Journal = Extract<ReturnType<Store["read"]>, { status: "CHECKED" }>;

// These private names are owned by config/local, storage/custody and
// maestro/queue. Recompute them here to stay independent of that code.
function stateDirectory() {
  const base = process.env.XDG_STATE_HOME;
  return join(
    base && isAbsolute(base) ? base : join(homedir(), ".local/state"),
    "squadron",
  );
}

type Job = {
  mission: string;
  claimed: string | null;
  due: number | null;
  missed: boolean;
};
type Queue = {
  status: "OBSERVED" | "NONE_RECORDED" | "UNREADABLE" | "UNKNOWN";
  jobs: Job[];
  held: boolean;
  aside: { mission: string; reason: string; session: string | null }[];
};

const queueFile = (
  root: string,
  journal: Pick<Journal, "custody" | "genesis">,
) =>
  join(
    stateDirectory(),
    "queue-" +
      sha(JSON.stringify([root, journal.custody, journal.genesis])) +
      ".json",
  );

// Mirror the persisted shapes without loading the supervisor or admitting
// work. Only the supervisor can decide whether consent is still current.
const scheduleId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,16}$/;
const queueDigest = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const queueSession = (value: unknown) =>
  value === null ||
  (typeof value === "string" && /^[0-9a-f-]{36}$/.test(value));
const queueLifetime = 16 * 60 * 60 * 1000;

function validOffer(offer: Spec) {
  return (
    queueDigest(offer.binding) &&
    queueDigest(offer.rules) &&
    Number.isSafeInteger(offer.expires) &&
    typeof offer.recovered === "boolean" &&
    typeof offer.ending === "boolean" &&
    [offer.host?.boot, offer.host?.session].every(
      (part) => part === null || queueDigest(part),
    )
  );
}

function validQueueJob(job: Spec, version: number) {
  const { window, automatic, binding, expires, claimed, recovered } = job;
  const requiresWindow = version >= 2;
  if (
    typeof job.mission !== "string" ||
    !missionId.test(job.mission) ||
    !["resume", "submit"].includes(job.action) ||
    !queueDigest(binding) ||
    !instant(expires) ||
    expires > Date.now() + queueLifetime ||
    !queueSession(job.session) ||
    !queueSession(claimed) ||
    typeof recovered !== "boolean" ||
    Object.hasOwn(job, "window") !== requiresWindow ||
    Object.hasOwn(job, "automatic") !== (version === 3) ||
    (job.schedule !== undefined &&
      (typeof job.schedule !== "string" || !window))
  )
    return false;
  if (requiresWindow && window !== null) {
    const { due, latest, missed, occurrence } = window;
    if (
      job.action !== "submit" ||
      !instant(due) ||
      !instant(latest) ||
      !(expires - queueLifetime < due && due < latest && latest <= expires) ||
      typeof missed !== "boolean" ||
      (missed && claimed) ||
      occurrence !==
        sha(JSON.stringify(["native-submit/v1", binding, due, latest]))
    )
      return false;
  }
  if (version !== 3 || automatic === null) return true;
  return (
    job.action === "resume" &&
    job.session !== null &&
    window === null &&
    validOffer(automatic) &&
    automatic.binding === binding &&
    automatic.expires === expires &&
    (automatic.recovered === recovered || (claimed !== null && recovered))
  );
}

export function readQueue(file: string, forUpgrade = false): Queue {
  try {
    const text = privateText(file, "queue");
    if (text === null)
      return { status: "NONE_RECORDED", jobs: [], held: false, aside: [] };
    const value = JSON.parse(text);
    if (
      ![1, 2, 3].includes(value.version) ||
      (forUpgrade && (value.version === 3 || value.setAside !== undefined)) ||
      typeof value.stalled !== "boolean" ||
      !Array.isArray(value.jobs) ||
      value.jobs.length > 16 ||
      new Set(value.jobs.map((j: Spec) => j.mission)).size !==
        value.jobs.length ||
      value.jobs.filter((j: Spec) => j.claimed !== null).length > 1 ||
      (value.version === 3 && !value.jobs.some((j: Spec) => j.automatic))
    )
      throw Error();
    const jobs = value.jobs.map((job: Spec) => {
      if (!validQueueJob(job, value.version)) throw Error();
      const window = job.window ?? null;
      return {
        mission: job.mission,
        claimed: job.claimed,
        due: window?.due ?? null,
        missed:
          !!window &&
          !job.claimed &&
          (window.missed || Date.now() >= window.latest),
      };
    });
    const aside = parkedRequests(value.setAside);
    return { status: "OBSERVED", jobs, held: value.stalled, aside };
  } catch {
    return { status: "UNREADABLE", jobs: [], held: false, aside: [] };
  }
}

// Keep the standalone reader aligned with the supervisor's retained requests.
function parkedRequests(value: unknown): Queue["aside"] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw Error();
  const reasons = [
    "SERVICE_STOPPED",
    "REQUEST_EXPIRED",
    "PLAN_CHANGED",
    "AGENT_CALL_UNSETTLED",
    "OPERATOR_PAUSED",
    "NOT_STARTED",
    "NOT_ADMITTED",
  ];
  return value.map(
    ({ mission, reason, session, at, origin, by, waits, return: offer }: Spec) => {
      if (
        typeof mission !== "string" ||
        !missionId.test(mission) ||
        !reasons.includes(reason) ||
        !queueSession(session) ||
        !Number.isSafeInteger(at) ||
        (origin !== undefined &&
          !["OWNER", "SERVICE", "EMERGENCY", "CRASH"].includes(origin)) ||
        ![by, waits].every(
          (text) =>
            text === undefined ||
            text === null ||
            (typeof text === "string" && /^[A-Za-z_ -]{1,40}$/.test(text)),
        ) ||
        (offer !== undefined && !validOffer(offer))
      )
        throw Error();
      return { mission, reason, session };
    },
  );
}

// For the schedule list. HELD means that nothing is dispatched until a review.
export function queueState(...of: Parameters<typeof queueFile>) {
  const { status, held } = readQueue(queueFile(...of));
  return status === "UNREADABLE" ? status : held ? "HELD" : "OPEN";
}

// A queue file is named after its journal. When that journal is replaced, the
// file stays behind and its work would never be mentioned again. Files saved
// before the root was recorded count only if this journal still waits for one
// of their missions. A mission finished here needs no review. The supervisor
// applies the same rule.
export function orphanedQueues(
  own: string,
  root: string,
  stateOf: (mission: string) => unknown,
) {
  const directory = dirname(own);
  let names: string[];
  try {
    names = readdirSync(directory).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!/^queue-[0-9a-f]{64}\.json$/.test(name) || name === basename(own))
      return [];
    try {
      const path = join(directory, name);
      const text = privateText(path, "queue");
      if (text === null) return [];
      const value = JSON.parse(text);
      if (value.root !== undefined && value.root !== sha(root)) return [];
      const missions: string[] = value.jobs
        .map((job: Spec) => job.mission)
        .filter(
          (mission: unknown) =>
            typeof mission === "string" &&
            missionId.test(mission) &&
            (value.root !== undefined
              ? stateOf(mission) !== "FINISHED"
              : ["PLANNING", "SUSPENDED"].includes(String(stateOf(mission)))),
        );
      // Only a bound queue can identify requests parked by this project.
      if (value.root !== undefined && [1, 2, 3].includes(value.version)) {
        let parked: Queue["aside"] = [];
        try {
          parked = parkedRequests(value.setAside);
        } catch {
          // A damaged collection identifies no parked mission. Keep the
          // separately readable jobs and schedules in this historical file.
        }
        for (const { mission } of parked)
          if (stateOf(mission) !== "FINISHED" && !missions.includes(mission))
            missions.push(mission);
      }
      // A replaced journal also leaves behind the schedules it was serving.
      // Legacy queues without a root can establish a waiting mission
      // above, but cannot attribute arbitrary schedule names to this project.
      if (value.root !== undefined && Array.isArray(value.schedules))
        missions.push(
          ...value.schedules.filter(
            (s: unknown) => typeof s === "string" && scheduleId.test(s),
          ),
        );
      return missions.length ? [{ name, missions }] : [];
    } catch {
      // Without a readable owner it cannot be tied to this project.
      return [];
    }
  });
}

function custodyOf(directory: string, file: string) {
  const place = (id: string) => id.split("/").slice(0, 2);
  return sha(JSON.stringify([...place(directory), ...place(file)]));
}

type Reply = {
  status: "RESPONDING" | "UNRESPONSIVE" | "ABSENT" | "REFUSED" | "UNREACHABLE";
  phase: string | null;
  depth: number;
  current?: (custody: string) => boolean;
  expired?: () => boolean;
};
const silent = (status: Reply["status"]): Reply => ({
  status,
  phase: null,
  depth: 0,
});
const phases = new Set([
  "IDLE",
  "BLOCKED",
  "RECOVERING",
  "RUNNING",
  "REVIEW_REQUIRED",
  "WAITING",
  "WAITING_WRITER",
]);

// Keep at most one unanswered request, so a suspended supervisor does not
// wake up to a backlog created by its own observer.
class Supervisor {
  private request?: { socket?: Socket; reply: Promise<Reply>; done: boolean };
  constructor(private readonly root: string) {}

  async observe(signal: AbortSignal): Promise<Reply> {
    // Samples are serial. The only pending request is one that timed out.
    // Do not attach another waiter or accept its eventual reply as recovery.
    if (this.request && !this.request.done) return silent("UNRESPONSIVE");
    const request = (this.request = { done: false } as NonNullable<
      typeof this.request
    >);
    request.reply = this.ask(request).finally(() => {
      request.done = true;
    });
    const timer = new AbortController();
    try {
      return await Promise.race([
        this.request.reply,
        delay(replyLimit, silent("UNRESPONSIVE"), {
          signal: AbortSignal.any([signal, timer.signal]),
        }),
      ]);
    } finally {
      timer.abort();
    }
  }
  close() {
    this.request?.socket?.destroy();
  }
  // Occupancy alone cannot identify a serving peer or authorize a takeover.
  private missing(): Reply {
    try {
      const live = supervisors().has(sha(this.root));
      return silent(live ? "UNREACHABLE" : "ABSENT");
    } catch {
      return silent("UNREACHABLE");
    }
  }
  private async ask(request: { socket?: Socket }): Promise<Reply> {
    let path: string;
    let current: (custody: string) => boolean;
    let sameEndpoint: () => boolean;
    try {
      const locator = join(stateDirectory(), "endpoint-" + sha(this.root));
      const key = privateText(locator, "locator");
      if (key === null) return this.missing();
      if (!/^[a-f0-9-]{36}$/.test(key)) return silent("UNREACHABLE");
      const marker = identity(locator, false, true);
      path = ".squadron/m-" + key + ".sock";
      const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      const sameLocator = () =>
        privateText(locator, "locator") === key &&
        identity(locator, false, true) === marker;
      // A clean stop removes its socket but may leave the locator.
      if (!info) return sameLocator() ? this.missing() : silent("UNREACHABLE");
      if (
        !info.isSocket() ||
        info.uid !== BigInt(process.getuid!()) ||
        info.mode & 0o077n
      )
        return silent("UNREACHABLE");
      const journalIdentity = () =>
        custodyOf(
          identity(".squadron", true, true),
          identity(store, false, true),
        );
      const initial = journalIdentity();
      sameEndpoint = () => {
        try {
          const socket = lstatSync(path, { bigint: true });
          return (
            journalIdentity() === initial &&
            sameLocator() &&
            socket.dev === info.dev &&
            socket.ino === info.ino &&
            socket.ctimeNs === info.ctimeNs
          );
        } catch {
          return false;
        }
      };
      current = (custody) => custody === initial && sameEndpoint();
    } catch {
      return silent("UNREACHABLE");
    }
    return new Promise((resolve) => {
      const frame = Buffer.alloc(replyBytes);
      let used = 0;
      const sentAt = Date.now();
      const started = performance.now();
      const expired = () => {
        const age = Date.now() - sentAt;
        return (
          age < 0 || age > replyLimit || performance.now() - started > replyLimit
        );
      };
      const socket = createConnection(path, () => socket.write("doctor\n"));
      request.socket = socket;
      socket.on("error", (error) => {
        const code = errorCode(error);
        resolve(
          // A killed process can leave an unchanged, unbound socket.
          code === "ECONNREFUSED" && sameEndpoint()
            ? this.missing()
            : silent(code === "EAGAIN" ? "UNRESPONSIVE" : "UNREACHABLE"),
        );
      });
      socket.on("data", (part: Buffer) => {
        if (used < 0) return;
        if (part.length > frame.length - used) {
          used = -1;
          socket.destroy();
          return;
        }
        used += part.copy(frame, used);
      });
      socket.on("close", () => {
        if (expired()) return resolve(silent("UNRESPONSIVE"));
        if (used < 1 || frame[used - 1] !== 10)
          return resolve(silent("REFUSED"));
        const line = frame.toString("utf8", 0, used);
        if (!Buffer.from(line).equals(frame.subarray(0, used)))
          return resolve(silent("REFUSED"));
        resolve(parseReply(line, sentAt, current, expired));
      });
    });
  }
}

function parseReply(
  data: string,
  sentAt: number,
  current: (custody: string) => boolean,
  expired: () => boolean,
): Reply {
  // Keep only recognized fields. Never reflect the private payload.
  try {
    if (data.indexOf("\n") !== data.length - 1) return silent("REFUSED");
    const value = JSON.parse(data);
    const now = Date.now();
    const observed = Date.parse(value.observedAt);
    if (
      value.status === "OBSERVED" &&
      typeof value.instance === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        value.instance,
      ) &&
      instant(observed) &&
      iso(observed) === value.observedAt &&
      sentAt <= observed &&
      observed <= now &&
      phases.has(value.phase) &&
      whole(value.queueDepth) &&
      value.queueDepth <= 16 &&
      (value.phase !== "IDLE" || value.queueDepth === 0) &&
      (!["RUNNING", "RECOVERING"].includes(value.phase) ||
        value.queueDepth < 16) &&
      (!["WAITING", "WAITING_WRITER", "REVIEW_REQUIRED"].includes(value.phase) ||
        value.queueDepth > 0)
    )
      return {
        status: "RESPONDING",
        phase: value.phase,
        depth: value.queueDepth,
        current,
        expired,
      };
  } catch {
    /* an empty or malformed reply is a refusal */
  }
  return silent("REFUSED");
}

function pausePending(mission: string) {
  return !!lstatSync(".squadron/pause-" + mission, { throwIfNoEntry: false });
}

// Missions with a receipt that recovery settle would list. The same reading as
// commandPhase and importedCommand in domain/continuity.
function awaitingSettle({ records, imported }: Journal) {
  const missions = new Set<unknown>();
  for (const [path, { kind, spec, first }] of records)
    if (
      path.startsWith("operations/center/") &&
      kind === "HostRecord" &&
      spec.category === "control-command" &&
      first <= imported &&
      (["PENDING", "REVIEW_REQUIRED"].includes(spec.status) ||
        (spec.status === "PAUSE_REQUESTED" && spec.outcome !== "PAUSED"))
    )
      missions.add(spec.mission);
  return missions;
}

function lastCheckpoint(journal: Journal, mission: string) {
  const base = "missions/" + mission + "/checkpoints/";
  let last: Spec | undefined;
  for (const [path, { spec }] of journal.records)
    if (path.startsWith(base) && !(spec.sequence <= last?.sequence))
      last = spec;
  return last;
}

function missionsOf(journal: Journal) {
  type Found = {
    name: string;
    state: string;
    session: string;
    reason: unknown;
  };
  const found: Found[] = [];
  for (const [path, { kind, spec }] of journal.records) {
    const name = /^missions\/([^/]+)\/mission\.yaml$/.exec(path)?.[1];
    if (kind === "Mission" && name)
      found.push({
        ...{ name, state: spec.state },
        ...{ session: spec.session, reason: spec.reason },
      });
  }
  return found;
}

// The same limits as activeUntil in control-api/state, without its wait timer.
// An agent task states its own limit. Recorded pauses extend both the task
// deadline and the mission budget.
function deadlineOf(journal: Journal, name: string, session: string) {
  const base = "missions/" + name + "/";
  const budget = journal.records.get(
    "operations/budgets/" + name + ".yaml",
  )?.spec;
  const loop = journal.records.get(base + "loop.yaml")?.spec;
  const paused = budget?.pausedMs ?? 0;
  if (
    !budget ||
    !loop ||
    ![
      budget.started,
      budget.wallLimitMs,
      budget.recoveryReserveMs,
      loop.deadlineMs,
      paused,
    ].every(whole)
  )
    return null;
  let until =
    budget.started + budget.wallLimitMs - budget.recoveryReserveMs + paused;
  for (const [path, { spec }] of journal.records) {
    if (
      !path.startsWith(base + "tasks/") ||
      !["IN_PROGRESS", "REMEDIATING"].includes(spec.state) ||
      spec.session !== session
    )
      continue;
    const before = spec.pausedBeforeMs ?? 0;
    const limit = spec.deadlineMs ?? loop.deadlineMs;
    if (![spec.started, before, limit].every(whole)) return null;
    until = Math.min(until, spec.started + limit + paused - before);
  }
  return instant(until) ? until : null;
}

// Whether one of the tasks is in the set or still depends on one that is.
function leadsTo(
  tasks: Spec[],
  from: string[],
  wanted: ReadonlySet<string>,
  done: ReadonlyMap<string, number>,
) {
  const seen = new Set(from);
  for (const id of seen) {
    if (wanted.has(id)) return true;
    if (done.has(id)) continue;
    for (const d of tasks.find((t) => t.id === id)?.depends ?? []) seen.add(d);
  }
  return false;
}

// When the longest empty slot of a running mission became free for work that is
// ready, or null without one. Never earlier than the records prove. The mission
// records its reason after 10 seconds. That reason explains the wait only while
// the work behind it is still active, so a dispatcher that hangs later shows.
function idleSlotSince(journal: Journal, name: string, session: string) {
  const base = "missions/" + name + "/";
  const dag = journal.records.get(base + "dag.yaml")?.spec;
  const opened = journal.records.get(base + "sessions/" + session + ".yaml");
  const usage = journal.records.get(
    "operations/budgets/" + name + ".yaml",
  )?.spec;
  if (!Array.isArray(dag?.tasks) || !whole(dag.parallel) || !opened)
    return null;
  const vacancy = usage?.vacancy?.session === session ? usage.vacancy : null;
  const reason: unknown = vacancy?.reason ?? null;
  // Earlier builds did not record which tasks keep the reason true.
  const by: string[] | null = Array.isArray(vacancy?.by) ? vacancy.by : null;
  const ended: number[] = [];
  const done = new Map<string, number>();
  const waiting: Spec[] = [];
  let active = 0;
  // Work that keeps the recorded reason true, and when it last did.
  const support = new Set<string>();
  let explained = opened.at;
  for (const task of dag.tasks) {
    const row = journal.records.get(base + "tasks/" + task.id + ".yaml");
    if (!row) return null;
    const { state, hold, session: owner } = row.spec;
    // A blocked task stops every new start on purpose.
    if (state === "BLOCKED") return null;
    if (state === "COMPLETED") done.set(task.id, row.at);
    const own = owner === session;
    const supports = by
      ? by.includes(task.id)
      : reason !== "PROVIDER_LIMIT" || task.action === "handoff";
    if (state === "COMPLETED" || hold) {
      // Held work waits for the operator, also when an earlier session held it.
      if (own) {
        ended.push(row.at);
        if (reason && supports) explained = Math.max(explained, row.at);
      }
      // A held writer still keeps later writers of the same files waiting.
      if (by && hold && reason === "WRITE_CONFLICT") support.add(task.id);
    } else if (own && state !== "PENDING") {
      active++;
      if (by || supports) support.add(task.id);
    } else waiting.push(task);
  }
  const free = dag.parallel - active;
  const ready = waiting
    .filter((task) => task.depends.every((id: string) => done.has(id)))
    .map((task) =>
      Math.max(
        opened.at,
        ...task.depends.map((id: string) => done.get(id) ?? NaN),
      ),
    );
  if (free <= 0 || !ready.length) return null;
  if (reason && (by ? leadsTo(dag.tasks, by, support, done) : support.size))
    return null;
  // With this many slots empty now, one has been empty since that end.
  const freed = ended.sort((a, b) => b - a)[free - 1] ?? opened.at;
  const since = Math.max(freed, explained, Math.min(...ready));
  return instant(since) ? since : null;
}

// The same states as unsettled in domain/delivery. Any other one either waits
// for the owner on purpose, is running checks without effect or is closed. A
// current lease can belong to the process that is committing now.
const settledDelivery = new Set([
  "PREPARED",
  "CHECKING",
  "READY",
  "CHECKS_FAILED",
  "STALE",
  "DISCARDED",
  "COMMITTED",
]);
function assessDeliveries({ records, writer }: Journal, now: number) {
  const findings: Finding[] = [];
  if (writer && writer.expires > now) return findings;
  for (const [path, { kind, spec }] of records) {
    const delivery =
      /^operations\/deliveries\/([A-Za-z0-9][A-Za-z0-9_-]{0,47})\.yaml$/.exec(
        path,
      )?.[1];
    if (delivery && kind === "Operation" && !settledDelivery.has(spec.status))
      findings.push({
        reason: "COMMIT_UNSETTLED",
        mission: missionId.test(spec.mission) ? spec.mission : undefined,
        delivery,
      });
  }
  return findings;
}

// Standalone counterpart of resumeRefusal in domain/continuity. Check every
// planned task before reporting a blocker: inconsistent records take priority.
const taskStates = new Set([
  "PENDING",
  "READY",
  "ASSIGNED",
  "IN_PROGRESS",
  "RETRYING",
  "IMPLEMENTED",
  "REVIEWING",
  "REMEDIATING",
  "VERIFYING",
  "VERIFIED",
  "COMPLETED",
  "BLOCKED",
]);

function pausedBlocker({ records }: Journal, mission: string) {
  const base = "missions/" + mission + "/";
  const dag = records.get(base + "dag.yaml");
  const tasks = dag?.spec?.tasks;
  if (
    dag?.kind !== "DAG" ||
    !Array.isArray(tasks) ||
    !tasks.length ||
    tasks.length > 100
  )
    return "MISSION_UNREADABLE";
  const seen = new Set<string>();
  let blocked = false;
  let exposed = false;
  for (const task of tasks) {
    const id = task?.id;
    if (
      typeof id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id) ||
      seen.has(id)
    )
      return "MISSION_UNREADABLE";
    seen.add(id);
    const row = records.get(base + "tasks/" + id + ".yaml");
    const spec = row?.spec;
    if (
      row?.kind !== "Task" ||
      !spec ||
      spec.mission !== mission ||
      spec.task !== id ||
      !taskStates.has(spec.state)
    )
      return "MISSION_UNREADABLE";
    if (
      spec.state === "BLOCKED" ||
      (["ASSIGNED", "IN_PROGRESS"].includes(spec.state) && !spec.attemptId)
    )
      blocked = true;
    if (
      spec.reason === "LOGIN_LEAKED" &&
      ["REVIEWING", "VERIFYING", "RETRYING", "IMPLEMENTED"].includes(spec.state)
    )
      exposed = true;
  }
  return blocked ? "TASK_BLOCKED" : exposed ? "LOGIN_LEAKED" : null;
}

function assessMissions(
  journal: Journal,
  supervisor: Reply,
  queue: Queue,
  now: number,
): Finding[] {
  const missions = missionsOf(journal);
  const { writer } = journal;
  const held = !!writer && writer.expires > now;
  const claim = queue.jobs.find((job) => job.claimed);
  const identified =
    held &&
    (writer.owner === claim?.claimed ||
      missions.some((m) => m.session === writer.owner));
  const unsettled = awaitingSettle(journal);
  const findings: Finding[] = [];
  if (held && !identified) findings.push({ reason: "UNIDENTIFIED_WRITER" });
  for (const { name, state, session, reason } of missions) {
    const mission = missionId.test(name) ? name : undefined;
    const add = (reason: Reason, deadline?: number, idleSince?: number) =>
      findings.push({
        reason,
        mission,
        deadline,
        idleSince,
        settle: unsettled.has(name) && settleBeforeAdvice.has(reason),
      });
    const claimed = claim?.mission === name;
    if (state === "SUSPENDED") {
      const recorded = journal.records.get(
        "missions/" + name + "/sessions/" + session + ".yaml",
      );
      if (recorded?.spec?.state === "PAUSED") {
        const blocker =
          !mission ||
          typeof session !== "string" ||
          !session ||
          recorded.kind !== "Session" ||
          recorded.spec.mission !== name ||
          recorded.spec.session !== session
            ? "MISSION_UNREADABLE"
            : pausedBlocker(journal, name);
        add(
          blocker ??
            (reason === "PLAN_RULES_CHANGED"
              ? reason
              : reason === "SERVICE_STOPPED"
                ? "MISSION_STOPPED_BY_SERVICE"
                : lastCheckpoint(journal, name)?.suspension === "WAITING"
                  ? "MISSION_WAITING"
                  : "MISSION_PAUSED"),
        );
      } else if (claimed && held) add("ADMISSION");
      else add("RECOVERY_INTERRUPTED");
    } else if (state === "RUNNING" || state === "VERIFYING") {
      // A restarted supervisor waits out the lease of its dead predecessor.
      // That lease is still current, so check for this before trusting it.
      if (
        claimed &&
        claim.claimed === session &&
        supervisor.phase === "RECOVERING"
      )
        add("RECOVERY_PENDING");
      else if (held && writer.owner === session) {
        const deadline = deadlineOf(journal, name, session);
        const pausing = !!mission && pausePending(mission);
        const idle = pausing ? null : idleSlotSince(journal, name, session);
        const idleTooLong =
          idle !== null && now - idle > longestIdleSlot ? idle : undefined;
        if (deadline === null) add("MISSION_UNREADABLE");
        else if (now > deadline + grace)
          add("DEADLINE_PASSED", deadline, idleTooLong);
        else if (idleTooLong !== undefined)
          add("SLOT_IDLE", deadline, idleTooLong);
        else add(pausing ? "PAUSE_REQUESTED" : "WITHIN_DEADLINE", deadline);
      } else if (claimed && held && writer.owner === claim.claimed)
        add("ADMISSION");
      else if (writer?.owner !== session) add("LEASE_LOST");
      else add(writer.expires > 0 ? "LEASE_EXPIRED" : "LEASE_RELEASED");
    } else if (state === "BLOCKED") {
      if (!journal.failures.current(name)?.seen) add("MISSION_BLOCKED");
    } else if (!["PLANNING", "FINISHED"].includes(state))
      add("MISSION_UNREADABLE");
  }
  // A mission that the service stopped is already reported above. The same rule
  // as `stands` in maestro/set-aside.
  for (const { mission, reason, session } of queue.aside) {
    const plan = missions.find((m) => m.name === mission);
    if (
      reason !== "SERVICE_STOPPED" &&
      plan &&
      plan.state !== "FINISHED" &&
      (plan.session ?? null) === session
    )
      findings.push({ reason: "REQUEST_SET_ASIDE", mission });
  }
  return findings;
}

// Report one state. The most urgent positive observation wins, and a source
// that could not be read never falls through to IDLE.
function assess(
  journal: ReturnType<Store["read"]>,
  supervisor: Reply,
  queue: Queue,
  findings: Finding[],
  now: number,
): Finding {
  if (
    journal.status === "JOURNAL_UNVERIFIED" ||
    journal.status === "JOURNAL_REWRITTEN" ||
    journal.status === "JOURNAL_REPLACED"
  )
    return { reason: journal.status };
  if (supervisor.status === "UNRESPONSIVE") return { reason: "NO_REPLY" };
  if (journal.status !== "CHECKED") return { reason: journal.status };
  if (journal.writer && journal.writer.expires > now + longestLease)
    return { reason: "LEASE_INVALID" };
  if (queue.status === "UNREADABLE") return { reason: "QUEUE_UNREADABLE" };
  const [first] = queue.jobs;
  const claim = queue.jobs.find((job) => job.claimed);
  if (supervisor.status === "ABSENT" && first)
    return claim || queue.held
      ? { reason: "CLAIM_UNSETTLED", mission: claim?.mission }
      : { reason: "QUEUE_WAITING", mission: first.mission };

  const of = (...states: string[]) =>
    findings.find((f) => states.includes(outcomes[f.reason][0]));
  const urgent = of("STALLED") ?? of("UNKNOWN");
  if (urgent) return urgent;
  if (supervisor.phase === "BLOCKED" || queue.held)
    return { reason: "RECONCILIATION_REQUIRED" };
  const missed = queue.jobs.find((job) => job.missed);
  if (missed) return { reason: "START_WINDOW_MISSED", mission: missed.mission };
  if (supervisor.status === "REFUSED" || supervisor.status === "UNREACHABLE") {
    // A mission outside the queue proves its own lease. A claimed mission
    // needs its supervisor, because the lease can outlive a dead owner.
    const direct = of("PROGRESSING");
    if (direct && direct.mission !== claim?.mission) return direct;
    return {
      reason:
        supervisor.status === "REFUSED"
          ? "SUPERVISOR_REFUSED"
          : "SUPERVISOR_UNREACHABLE",
    };
  }
  if (supervisor.depth > 0 && !first) return { reason: "QUEUE_MISMATCH" };
  if (supervisor.phase === "WAITING_WRITER")
    return { reason: "WRITER_BUSY", mission: first?.mission };
  const moving = of("WAITING_WRITER") ?? of("PROGRESSING");
  if (moving) return moving;
  if (supervisor.phase === "RUNNING" || supervisor.phase === "RECOVERING")
    return { reason: "ADMISSION", mission: claim?.mission };
  if (first) {
    const ready = queue.jobs.find((job) => job.due === null || job.due <= now);
    return ready
      ? { reason: "DISPATCH_PENDING", mission: ready.mission }
      : { reason: "START_WINDOW_PENDING", mission: first.mission };
  }
  return (
    of("REVIEW_REQUIRED") ??
    of("SUPERVISOR_ABSENT") ??
    of("PAUSED") ?? { reason: "NO_PENDING_WORK" }
  );
}

type Attention = { mission: string | null; state: string; reason: Reason }[];

// Every mission that needs an operator, whatever the reported state is.
function attentionOf(findings: Finding[]): Attention {
  return findings
    .map(({ mission, reason }) => ({
      mission: mission ?? null,
      state: outcomes[reason][0],
      reason,
    }))
    .filter(({ state }) => !calm.has(state));
}

// One key per notice. Other writers change how a lost lease looks without any
// change to the mission, so the lease reasons count as one.
function noticeOf(finding: Finding, attention: Attention | null) {
  const { reason, mission = null } = finding;
  const lease = ["LEASE_EXPIRED", "LEASE_RELEASED", "LEASE_LOST"];
  return JSON.stringify([
    lease.includes(reason) ? "LEASE" : reason,
    mission,
    !!finding.settle,
    attention
      ?.filter((other) => mission === null || other.mission !== mission)
      .map((other) => [other.mission, other.state]) ?? null,
  ]);
}

// A passed deadline stays the reason when a slot was idle for too long as well.
const alsoIdle =
  " Work is also ready and a slot has been empty for over 60 seconds without a recorded reason.";

type Kind = "SAMPLE" | "TRANSITION" | "END";
function describe(
  kind: Kind,
  finding: Finding,
  attention: Attention | null = null,
  facts: object = {},
) {
  const [state, ...step] = outcomes[finding.reason];
  const [action, own] = finding.settle ? settleFirst : step;
  const advice =
    finding.reason === "DEADLINE_PASSED" && finding.idleSince !== undefined
      ? own + alsoIdle
      : own;
  const review = calm.has(state) && !!attention?.length;
  return {
    schemaVersion: 1,
    mode: "READ_ONLY",
    type: kind,
    status:
      state === "UNKNOWN"
        ? "UNKNOWN"
        : calm.has(state) && !review
          ? "OBSERVED"
          : "ATTENTION",
    state,
    reason: finding.reason,
    mission: finding.mission ?? null,
    nextAction: review ? "REVIEW_ATTENTION" : action,
    guidance: review
      ? advice + " Other missions need review. See attention."
      : advice,
    attention,
    ...facts,
  };
}

// History that changed while being watched outranks custody.
const diverged = (status: string) =>
  status === "JOURNAL_REWRITTEN" || status === "JOURNAL_REPLACED";
const custodyFinding = (status: "QUARANTINED" | "UNREADABLE"): Finding => ({
  reason:
    status === "QUARANTINED"
      ? "IMPORT_QUARANTINED"
      : "IMPORT_CUSTODY_UNREADABLE",
});

async function sample(store: Store, supervisor: Supervisor, end: AbortSignal) {
  // Every source is read after this instant, so age never understates it.
  const observed = Date.now();
  const response = await supervisor.observe(end);
  const journal = store.read();
  const checked = journal.status === "CHECKED" ? journal : null;
  const root = realpathSync(".");
  const file = checked && queueFile(root, checked);
  const queue: Queue = file
    ? readQueue(file)
    : { status: "UNKNOWN", jobs: [], held: false, aside: [] };
  // An imported mission belongs to the source, so its lease says nothing here.
  const custody = importCustody(".")?.status;
  const orphaned =
    file && !custody
      ? orphanedQueues(
          file,
          root,
          (mission) =>
            checked.records.get("missions/" + mission + "/mission.yaml")?.spec
              .state,
        )
      : [];
  const schedules =
    checked && !custody
      ? [...checked.records]
          .filter(([path]) => path.startsWith("operations/schedules/"))
          .map(([, { spec }]) => spec)
      : null;
  const held = schedules?.filter((s) => s.state === "HELD") ?? [];
  const storageFull =
    checked && !custody && [".squadron", stateDirectory()].some(full);
  // Validate the peer after local storage reads, at the decision boundary.
  const reply =
    response.current && (!checked || !response.current(checked.custody))
      ? silent("UNREACHABLE")
      : response.expired?.()
        ? silent("UNRESPONSIVE")
        : response;
  const now = Date.now();
  const findings =
    checked && !custody
      ? [
          ...assessDeliveries(checked, now),
          ...assessMissions(checked, reply, queue, now),
        ]
      : [];
  for (const { missions } of orphaned)
    for (const mission of missions)
      findings.push({ reason: "QUEUE_ORPHANED", mission });
  // A hold requested by the operator is only counted.
  for (const { name, reason } of held)
    if (reason !== "OPERATOR")
      findings.push({ reason: "SCHEDULE_HELD", mission: name });
  if (checked && reply.status === "ABSENT")
    for (const schedule of schedules ?? [])
      if (awaitsSupervisor(schedule, checked.custody, now))
        findings.push({ reason: "SCHEDULE_UNSERVED", mission: schedule.name });
  // First, because it can explain the others.
  if (storageFull) findings.unshift({ reason: "STORAGE_FULL" });
  const finding =
    custody && !diverged(journal.status)
      ? custodyFinding(custody)
      : assess(journal, reply, queue, findings, now);
  const attention = checked && !custody ? attentionOf(findings) : null;
  const missions = checked && missionsOf(checked);
  const total = (...states: string[]) =>
    missions && missions.filter((m) => states.includes(m.state)).length;
  const due = queue.jobs.flatMap((job) =>
    job.due === null || job.claimed || job.missed ? [] : [job.due],
  );
  const known = queue.status === "OBSERVED" || queue.status === "NONE_RECORDED";
  const facts = {
    observedAt: iso(observed),
    observationAgeMs: now - observed,
    deadlineAt: iso(finding.deadline ?? null),
    slotIdleSince: iso(finding.idleSince ?? null),
    delivery: finding.delivery ?? null,
    slotIdleMs: finding.idleSince ? now - finding.idleSince : null,
    supervisor: { status: reply.status, phase: reply.phase },
    queue: {
      status: queue.status,
      pending: known ? queue.jobs.length : null,
      claimed: known ? queue.jobs.filter((job) => job.claimed).length : null,
      held: known ? queue.held : null,
      nextDueAt: iso(due.length ? Math.min(...due) : null),
      orphaned: orphaned.map(({ name }) => name),
    },
    journal: {
      status: journal.status,
      sequence: checked?.count ?? null,
      lastEventAt: iso(checked?.lastEvent ?? null),
      lastEventAgeMs:
        checked?.lastEvent == null
          ? null
          : Math.max(0, now - checked.lastEvent),
      lease: !checked
        ? "UNKNOWN"
        : !checked.writer?.expires
          ? "NONE"
          : checked.writer.expires > now
            ? "HELD"
            : "EXPIRED",
      leaseExpiresAt: iso(checked?.writer?.expires || null),
    },
    schedules: schedules && {
      active: schedules.filter((s) => s.state === "ACTIVE").length,
      held: held.length,
    },
    missions: {
      planned: total("PLANNING"),
      running: total("RUNNING", "VERIFYING"),
      suspended: total("SUSPENDED"),
      blocked: total("BLOCKED"),
      acknowledged:
        checked && !custody
          ? missionsOf(checked).filter(
              (m) => checked.failures.current(m.name)?.seen,
            ).length
          : null,
      finished: total("FINISHED"),
    },
    automaticAction: false,
  };
  return { finding, attention, facts };
}

// Reads the free space and writes nothing. Quotas are not visible here. Only
// root can use the reserved blocks.
function full(directory: string) {
  try {
    const { blocks, bfree, bavail } = statfsSync(directory);
    return blocks > 0 && (process.getuid?.() === 0 ? bfree : bavail) <= 0;
  } catch {
    return false;
  }
}

// Whether a supervisor started now could still run an occurrence. The rules live
// in maestro/recurrence, which this standalone observer cannot load.
function awaitsSupervisor(s: Spec, custody: string, now: number) {
  const anchor = Date.parse(s.anchor);
  const step = s.everyMinutes * 60_000;
  const until = Date.parse(s.until);
  // An occurrence can start until its window closes.
  const passed = Math.max(
    now - s.windowMinutes * 60_000,
    s.cursor ? Date.parse(s.cursor) : -Infinity,
  );
  const next =
    anchor + Math.max(0, Math.floor((passed - anchor) / step) + 1) * step;
  return (
    s.state === "ACTIVE" &&
    s.custody === custody &&
    s.runs < s.maxRuns &&
    now < until &&
    next < until
  );
}

// The sources are read one after another. Confirm anything that needs
// attention once, so work that moved between two reads is not reported.
async function settled(
  store: Store,
  supervisor: Supervisor,
  end: AbortSignal,
  notice = "",
) {
  const first = await sample(store, supervisor, end);
  const { finding, attention } = first;
  if (
    finding.reason === "NO_REPLY" ||
    noticeOf(finding, attention) === notice ||
    (calm.has(outcomes[finding.reason][0]) && !attention?.length)
  )
    return first;
  await delay(250, undefined, { signal: end });
  return sample(store, supervisor, end);
}

function duration(args: string[]) {
  const rest = [...args];
  let seconds = 0;
  const at = rest.indexOf("--for");
  if (at >= 0) {
    const value = rest.splice(at, 2)[1] ?? "";
    seconds = /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : Infinity;
  }
  return seconds <= 3600 &&
    rest.length === 2 &&
    rest.includes("--offline") &&
    rest.includes("--json")
    ? seconds
    : null;
}

// Prints its own output because a follow run emits one line per change.
export async function watch(args: string[]) {
  const finish = (value: ReturnType<typeof describe>, follow = false) => {
    console.log(JSON.stringify(value, null, follow ? 0 : 2));
    process.exitCode = value.status === "OBSERVED" ? 0 : 2;
  };
  const seconds = duration(args);
  if (seconds === null)
    return finish(describe("SAMPLE", { reason: "INVALID_ARGUMENTS" }));
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (process.platform !== "linux" || major !== 24 || minor < 14)
    return finish(describe("SAMPLE", { reason: "UNSUPPORTED_RUNTIME" }));

  const end = new AbortController();
  const store = new Store();
  let supervisor: Supervisor | undefined;
  if (!seconds) {
    try {
      supervisor = new Supervisor(realpathSync("."));
      const { finding, attention, facts } = await settled(
        store,
        supervisor,
        end.signal,
      );
      return finish(describe("SAMPLE", finding, attention, facts));
    } catch {
      // Never print a stack. It would show local paths and no next action.
      return finish(describe("SAMPLE", { reason: "OBSERVER_FAILED" }));
    } finally {
      supervisor?.close();
    }
  }
  const stop = () => end.abort("OPERATOR_STOP");
  const timer = setTimeout(() => end.abort("TIME_LIMIT"), seconds * 1000);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdout.on("error", stop);
  let last: Awaited<ReturnType<typeof sample>> | undefined;
  let notice = "";
  let transitions = 0;
  let failed = false;
  try {
    supervisor = new Supervisor(realpathSync("."));
    for (;;) {
      last = await settled(store, supervisor, end.signal, notice);
      const { finding, attention, facts } = last;
      const next = noticeOf(finding, attention);
      if (next !== notice) {
        if (notice) transitions++;
        notice = next;
        console.log(
          JSON.stringify(describe("TRANSITION", finding, attention, facts)),
        );
      }
      await delay(interval, undefined, { signal: end.signal });
    }
  } catch {
    failed = !end.signal.aborted;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    supervisor?.close();
  }
  const observedAt = last?.facts.observedAt ?? null;
  const outcome = failed
    ? { reason: "OBSERVER_FAILED" as const }
    : (last?.finding ?? { reason: "NOT_OBSERVED" as const });
  finish(
    describe("END", outcome, last?.attention, {
      ended: failed ? "FAILED" : end.signal.reason,
      transitions,
      observedAt,
      observationAgeMs: observedAt ? Date.now() - Date.parse(observedAt) : null,
      automaticAction: false,
    }),
    true,
  );
}

if (import.meta.main) await watch(process.argv.slice(2));
