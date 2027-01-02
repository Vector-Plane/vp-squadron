import { checkpointIntegrity, runs } from "../domain/continuity.js";
import { transition, schedule, type Graph } from "../graph/index.js";
import { DatabaseSync } from "node:sqlite";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  statSync,
  readFileSync,
  readSync,
  readdirSync,
  mkdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { ProjectionScope } from "./projection-scope.js";
import {
  atomic,
  check,
  safe,
  digest,
  unchangedFile,
} from "../policies/files.js";
import { admitWriter, importCustody, type ImportPermit } from "./quarantine.js";
import { InterruptedWrite, isInterrupted } from "./interrupted.js";
import { hideFromGit } from "./private-folder.js";
import { journalCustody } from "./custody.js";
import { sideFile } from "./side-file.js";
import { ProjectionSeals, sealOf } from "./seals.js";
import { settleInterrupted } from "./undo.js";
import { verifiedHistory } from "./verified.js";
import {
  admit,
  conforms,
  valid,
  load,
  loadBytes,
  entry,
  metadataOf,
  yaml,
  type Entry,
  type Data,
} from "../domain/record.js";
import type {
  Change,
  Lease,
  LeaseAdmission,
  MissionJournal,
  Seal,
} from "../domain/journal.js";
export type { Change } from "../domain/journal.js";
const unsafe = "Unsafe link or special file";
// Saving rewrites every seal, so a long mission does it once per this many files.
const maxUnsealed = 256;
const projectionLimit = 16_000_000;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const eventId = (n: number) => "event-" + n;
export const eventFile = (n: number) =>
  "events/" + String(n).padStart(9, "0") + ".yaml";
function key(p: string) {
  check(
    /^(?:[\w-]+\/)*[\w.-]+\.yaml$/.test(p) &&
      !p.startsWith("events/") &&
      p !== "index.yaml",
    "Invalid record path",
  );
  return p;
}
export function files(
  base: string,
  prefix = "",
  checked?: ReadonlySet<string>,
  confirm?: Array<() => void>,
): string[] {
  const directory = safe(base, prefix);
  if (confirm) {
    // Page identities alone cannot reveal an extra name in an already
    // enumerated directory. Check each directory after confirming the pages.
    const before = lstatSync(directory, { bigint: true });
    check(before.isDirectory() && before.ino > 0n, unsafe);
    confirm.push(() => {
      const now = lstatSync(directory, { bigint: true });
      check(
        now.isDirectory() &&
          now.dev === before.dev &&
          now.ino === before.ino &&
          now.uid === before.uid &&
          now.mode === before.mode,
        "Runbook directory changed",
      );
      if (now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs)
        throw new ProjectionChange("Runbook membership changed");
    });
  }
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((d) => {
      const name = prefix + d.name;
      if (d.isDirectory()) return files(base, name + "/", checked, confirm);
      // Listing this folder has already checked every folder above the file.
      if (!d.isFile() || !checked?.has(name)) {
        const stat = lstatSync(join(base, name), { throwIfNoEntry: false });
        if (!stat && confirm)
          throw new ProjectionChange("Runbook membership changed");
        check(stat?.isFile() && stat.nlink === 1, unsafe);
      }
      return name.endsWith(".yaml") ? [name] : [];
    });
}
// A write that stopped after its commit leaves files with the version before
// it. Any other difference is no sign of that and gets no advice to repair.
const leftBehind =
  " is behind the journal, probably because a process stopped during a write, so run squadron runbook reconcile";
function indexRecord(last: Entry, sequence: number, records: string[]) {
  const r = entry(
    "Index",
    "index",
    { sequence, head: last.spec.digest, records },
    sequence,
  );
  r.metadata.createdAt = last.metadata.createdAt;
  return r;
}
// The same canonical header and list prefix drive publication and admission.
const indexItem = "\n    - ";
function indexHeader(r: Entry) {
  const open = yaml({ ...r, spec: { ...r.spec, records: [] } });
  check(open.endsWith(" []\n"), "Unexpected index format");
  return open.slice(0, -" []\n".length);
}
function indexBytes(r: Entry) {
  const lines = r.spec.records.map((path: string) => indexItem + path);
  return Buffer.from(indexHeader(r) + lines.join("") + "\n");
}
function requireIndexSpace(last: Entry, sequence: number, listBytes: number) {
  const header = indexHeader(indexRecord(last, sequence, []));
  check(
    Buffer.byteLength(header) + listBytes + 1 <= projectionLimit,
    "Runbook index exceeds 16 MB. Preserve the journal and review project scope",
  );
}
// A verified snapshot must fit before the restore creates custody. Allow space
// for the subsequent receipt as well. Nothing is appended by this calculation.
export function checkRestoreIndex(events: Entry[], receiptPaths: string[]) {
  const last = events.at(-1);
  check(last, "Missing snapshot history");
  const distinct = new Set<string>();
  let listBytes = 0;
  for (const event of events) {
    const path = event.spec.path;
    if (distinct.has(path)) continue;
    distinct.add(path);
    listBytes += indexItem.length + path.length;
  }
  requireIndexSpace(last, events.length, listBytes);
  for (const path of receiptPaths) listBytes += indexItem.length + path.length;
  requireIndexSpace(last, events.length + receiptPaths.length, listBytes);
}
const stale = "Stale sequence. Reopen and reconcile";
// Only a known publication delay can be retried without a newer commit.
class ProjectionChange extends Error {
  constructor(
    message: string,
    readonly late = false,
  ) {
    super(message);
  }
}
// Read through the checked handle and retain observations for comparison.
class Pages {
  private readonly folders = new Set<string>();
  readonly checked = new Set<string>();
  // Each put compares and replaces one page before reading another.
  private last?: { name: string; file: import("node:fs").BigIntStats | null };
  constructor(
    private readonly base: string,
    private readonly reading = false,
  ) {}
  targetCheck(name: string) {
    const seen = this.last;
    check(seen?.name === name, "Missing projection observation");
    return () => {
      const now = lstatSync(safe(this.base, name), {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (seen.file ? !unchangedFile(seen.file, now) : !!now)
        throw new ProjectionChange("Projection changed after reading " + name);
    };
  }
  path(name: string) {
    const folder = dirname(name);
    if (!this.folders.has(folder)) {
      safe(this.base, folder);
      this.folders.add(folder);
    }
    return this.base + "/" + name;
  }
  private inspect(fd: number, name: string) {
    const file = fstatSync(fd, { bigint: true });
    check(file.isFile() && file.ino > 0n, unsafe);
    // Atomic publication can retire an open descriptor. Never use those
    // bytes or grant a grace period without a verified journal advance.
    if (this.reading && file.nlink === 0n && !name.startsWith("events/")) {
      const next = lstatSync(safe(this.base, name), { bigint: true });
      check(
        next.isFile() &&
          next.nlink === 1n &&
          next.ino > 0n &&
          (file.dev !== next.dev || file.ino !== next.ino),
        unsafe,
      );
      throw new ProjectionChange("Projection replaced while reading " + name);
    }
    check(file.nlink === 1n, unsafe);
    return file;
  }
  read(name: string) {
    this.last = undefined;
    let fd: number;
    try {
      fd = openSync(
        this.path(name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") {
        this.last = { name, file: null };
        return null;
      }
      check(code !== "ELOOP" && code !== "ENXIO", unsafe);
      throw error;
    }
    try {
      const file = this.inspect(fd, name);
      check(file.size <= projectionLimit, "Oversized YAML");
      const bytes = Buffer.alloc(Number(file.size));
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        check(count > 0, "Projection length changed");
        offset += count;
      }
      check(
        unchangedFile(file, this.inspect(fd, name)),
        "Projection changed while reading",
      );
      this.checked.add(name);
      this.last = { name, file };
      return bytes;
    } finally {
      closeSync(fd);
    }
  }
}
// Highest writer fence in the history, or null when writers could not safely
// continue above it. The reserve keeps room for every later lease.
const fenceReserve = 2 ** 32;
export function importedFence(events: readonly Entry[]) {
  let highest = 0;
  for (const { spec } of events)
    for (const n of [spec.record.spec.fence, spec.record.spec.lease?.fence]) {
      if (typeof n !== "number") continue;
      if (
        !Number.isSafeInteger(n) ||
        n < 0 ||
        n > Number.MAX_SAFE_INTEGER - fenceReserve
      )
        return null;
      highest = Math.max(highest, n);
    }
  return highest;
}
export function replay(events: Entry[]) {
  return advance(events, new Map(), []);
}
// For a history that comes from files. The digest of an event covers only its
// spec, so its metadata is compared with what a commit writes. Nothing proves
// the time of an event.
export function replayImported(
  events: Entry[],
  purpose: "inspect" | "restore" = "inspect",
) {
  const records = advance(events, new Map(), [], purpose === "restore");
  for (const { metadata, spec } of events) {
    const expected = Object.entries(metadataOf(eventId(spec.sequence)));
    const found = new Map<string, unknown>(Object.entries(metadata));
    const place = "Changed event " + eventFile(spec.sequence) + " at metadata";
    for (const [field, value] of expected)
      check(
        field === "createdAt" || found.get(field) === value,
        place + "." + field,
      );
    check(found.size === expected.length, place + ": unknown field");
  }
  return records;
}
// Transactions extend the last validated prefix. Imports always replay from genesis.
function advance(
  events: Entry[],
  current: Map<string, Entry>,
  prefix: Entry[],
  publishing = false,
) {
  const map = new Map(current),
    ids = new Map<string, string>(),
    checkpoints = new Map<string, string>(),
    agentRuns = new Map<string, Entry>();
  // key() admits ASCII paths. Count distinct lines during the existing walk,
  // without sorting or serializing the full index while holding the writer.
  let listBytes = 0;
  for (const [path, r] of current) {
    if (publishing) listBytes += indexItem.length + path.length;
    if (path.startsWith(runs)) agentRuns.set(path, r);
    ids.set(r.metadata.id, path);
    if (r.kind === "Checkpoint") checkpoints.set(r.spec.mission, r.metadata.id);
  }
  let previous = prefix.at(-1)?.spec.digest ?? "GENESIS",
    seq = prefix.length;
  for (const ev of events) {
    const { sequence, path, record, digest: hash, ...rest } = valid(ev).spec;
    check(
      ev.kind === "Event" &&
        sequence === ++seq &&
        rest.previous === previous &&
        hash === digest(JSON.stringify({ sequence, path, record, ...rest })),
      "Invalid event chain at " + seq,
    );
    const r = conforms(record);
    key(path);
    const prior = map.get(path);
    if (publishing && !prior) listBytes += indexItem.length + path.length;
    const s = r.spec;
    const reserved = path.match(
      /^missions\/[^/]+\/(mission|dag|loop|tasks|sessions|checkpoints)(?:\/[^/]+)?\.yaml$/,
    );
    if (reserved) {
      const expected: Record<string, string> = {
        mission: "Mission",
        dag: "DAG",
        loop: "Loop",
        tasks: "Task",
        sessions: "Session",
        checkpoints: "Checkpoint",
      };
      check(
        r.kind === expected[reserved[1]],
        "Reserved path requires " + expected[reserved[1]],
      );
    }
    if (path === "discovery/inventory.yaml")
      check(r.kind === "Discovery", "Invalid inventory kind");
    if (r.kind === "Evidence")
      check(
        Array.isArray(s.scenarioIds) &&
          s.scenarioIds.every((x: unknown) => typeof x === "string"),
        "Invalid scenario IDs",
      );
    if (r.kind === "DAG") schedule(s as Graph);
    if (r.kind === "Loop")
      check(
        s.maxAttempts <= 10 &&
          s.maxNoProgress <= 5 &&
          s.deadlineMs <= 60000 &&
          s.costBudget <= 10,
        "Loop limits exceeded",
      );
    if (["Mission", "Session", "Task", "Checkpoint"].includes(r.kind)) {
      const parts = path.split("/");
      check(
        parts[0] === "missions" &&
          r.metadata.id === parts.slice(1).join("-").slice(0, -5),
        "Inconsistent mission record",
      );
      if (r.kind !== "Mission") check(parts[1] === s.mission, "Wrong mission");
      if (r.kind === "Checkpoint") {
        check(
          s.head === previous &&
            s.sequence === sequence &&
            s.parent === (checkpoints.get(s.mission) ?? null) &&
            !prior,
          "Broken checkpoint lineage",
        );
        // New cuts must be complete before the transaction can publish them.
        // Pre-contract checkpoints remain inspectable under the old schema.
        if (s.cutVersion !== undefined)
          check(
            s.cutVersion === 1 &&
              path ===
                "missions/" +
                  s.mission +
                  "/checkpoints/" +
                  sequence +
                  ".yaml" &&
              checkpointIntegrity(map, s, agentRuns) === "CONSISTENT",
            "Invalid mission checkpoint cut",
          );
        checkpoints.set(s.mission, r.metadata.id);
      } else {
        const machine = r.kind.toLowerCase() as "mission" | "task" | "session";
        if (prior) transition(prior.spec.state, s.state, machine);
        else
          check(
            s.state ===
              { mission: "PLANNING", task: "PENDING", session: "CREATED" }[
                machine
              ],
            "Illegal initial state",
          );
        if (r.kind === "Task")
          check(parts[3] === s.task + ".yaml", "Wrong task path");
      }
    }
    check(
      !["Index", "Event"].includes(r.kind) &&
        (!prior ||
          (prior.kind === r.kind && prior.metadata.id === r.metadata.id)) &&
        r.metadata.version === (prior?.metadata.version ?? 0) + 1,
      "Bad record history " + path,
    );
    check(
      !ids.has(r.metadata.id) || ids.get(r.metadata.id) === path,
      "Duplicate ID " + r.metadata.id,
    );
    ids.set(r.metadata.id, path);
    map.set(path, r);
    if (path.startsWith(runs)) agentRuns.set(path, r);
    previous = hash;
  }
  if (publishing && events.length)
    requireIndexSpace(events.at(-1)!, seq, listBytes);
  return map;
}
// Existing portfolio and distribution stores are inspected without opening
// a writer, repairing a projection or initializing an empty database.
export function readJournalSnapshot(
  root: string,
  scope: "portfolio" | "distribution",
) {
  const file = safe(root, ".squadron/state.sqlite");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = sideFile(file + suffix);
    if (scope === "portfolio")
      check(!sidecar, "Project journal needs reconciliation");
  }
  if (scope === "portfolio")
    check(
      statSync(file).size <= 64 * 1024 * 1024,
      "Journal exceeds local portfolio budget",
    );
  const db = new DatabaseSync(file, {
    readOnly: true,
    timeout: 1000,
    enableDoubleQuotedStringLiterals: false,
  });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
    const rows = db
      .prepare(
        scope === "distribution"
          ? "SELECT seq, body FROM events ORDER BY seq LIMIT 1025"
          : "SELECT seq, body FROM events ORDER BY seq",
      )
      .all();
    if (scope === "distribution")
      check(
        rows.length < 1025,
        "Distribution history exceeds local limit. Archive and review before continuing",
      );
    const events: Entry[] = rows.map((row, index) => {
      check(row.seq === index + 1, "Invalid journal sequence");
      check(
        typeof row.body === "string" && row.body.length > 0,
        "Invalid journal body",
      );
      return JSON.parse(row.body);
    });
    return {
      records: replay(events),
      seq: events.length,
      head: events.at(-1)?.spec.digest,
      genesis: events[0]?.spec.digest,
    };
  } finally {
    db.close();
  }
}

export class Journal implements MissionJournal {
  readonly #db: DatabaseSync;
  readonly book: string;
  private readonly projection: ProjectionScope;
  seq = 0;
  records = new Map<string, Entry>();
  events: Entry[] = [];
  // The index file as this object last wrote it.
  private indexed?: Buffer;
  private counted?: { version: unknown; n: number };
  private readonly hot: string;
  // Seals of the files that this object wrote, until they are saved.
  private readonly written = new Map<string, string>();
  constructor(
    readonly root: string,
    create = false,
    readonly readOnly = false,
    private readonly verifyOwner?: () => void,
    private readonly permit?: ImportPermit,
  ) {
    check(!readOnly || !create, "Cannot create in read-only mode");
    // Every writer passes here, before SQLite can create or change a file.
    if (!readOnly) admitWriter(root, permit);
    const path = safe(root, ".squadron/state.sqlite");
    for (const suffix of ["-wal", "-shm", "-journal"]) sideFile(path + suffix);
    check(
      create || existsSync(path),
      importCustody(root)
        ? "Import incomplete. Review squadron recovery release"
        : "Missing local database. Use init or runbook restore",
    );
    this.projection = new ProjectionScope(root, create);
    this.book = this.projection.book;
    // Before the database and before any pairing key.
    if (!readOnly) hideFromGit(root, create);
    this.hot = path + "-journal";
    this.settle();
    this.#db = new DatabaseSync(path, {
      timeout: 5000,
      readOnly,
      enableDoubleQuotedStringLiterals: false,
    });
    try {
      this.projection.bindDatabase();
      this.#db.exec("PRAGMA trusted_schema=OFF");
      if (!readOnly)
        this.#db.exec(`PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,body TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS immutable BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
 CREATE TRIGGER IF NOT EXISTS retain BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
 CREATE TABLE IF NOT EXISTS writer(id INTEGER PRIMARY KEY,owner TEXT,fence INTEGER,expires INTEGER);`);
      this.reload();
    } catch (error) {
      this.close();
      throw readOnly && isInterrupted(error) ? new InterruptedWrite() : error;
    }
  }
  close() {
    this.sealWritten();
    if (this.#db.isOpen) this.#db.close();
  }
  private readonly verifyProjection = () => {
    this.verifyOwner?.();
    this.projection.check();
  };
  // Seals avoid parsing canonical projections again on later reads.
  private sealWritten() {
    if (!this.written.size) return;
    try {
      // The project can have been replaced or removed since the last commit.
      this.verifyProjection();
      if (existsSync(join(this.root, ".squadron/state.sqlite"))) {
        const seals = new ProjectionSeals(this.root);
        for (const [path, seal] of this.written) seals.keep(path, seal);
        seals.save(this.verifyProjection);
      }
    } catch {
      // The next complete check can rebuild them.
    }
    this.written.clear();
  }
  // SQLite would undo an interrupted write by itself at the next statement of
  // a writer. Without such a write this costs one look for the file.
  private settle() {
    if (!this.readOnly && existsSync(this.hot))
      undoInterrupted(this.root, this.permit);
  }
  // Every statement outside a transaction starts here.
  private prepare(sql: string) {
    if (!this.#db.isTransaction) this.settle();
    return this.#db.prepare(sql);
  }
  // Throws unless a copy with the write undone is a valid history that holds
  // everything already shown in the runbook, which is only written after a
  // commit. The writer fence must not fall behind that history.
  static reviewUndone(
    copy: string,
    leaseEnds: number,
    root: string,
    permit?: ImportPermit,
  ) {
    const raw = new DatabaseSync(join(copy, ".squadron/state.sqlite"), {
      readOnly: true,
    });
    const shown = (name: string) => existsSync(safe(root, "runbook/" + name));
    try {
      const empty =
        !raw.prepare("SELECT 1 FROM sqlite_schema WHERE name='events'").get() ||
        !raw.prepare("SELECT 1 FROM events LIMIT 1").get();
      if (empty) {
        // The first write of a new journal, or of an import that can repeat.
        check(
          permit || !(shown("index.yaml") || shown(eventFile(1))),
          "The runbook is ahead of the journal",
        );
        return;
      }
      const writer = raw.prepare("SELECT fence FROM writer WHERE id=1").get();
      const db = new Journal(copy, false, true);
      try {
        // An import has no writer until its release continues above the source.
        // An older journal must not erase the lease of a release that runs.
        if (permit && !writer && leaseEnds > Date.now())
          throw new InterruptedWrite("WRITER_ACTIVE");
        const highest = importedFence(db.events);
        check(
          (permit && !writer) ||
            (highest !== null && Number(writer?.fence ?? 0) >= highest),
          "The writer fence is behind the history",
        );
        check(!permit || permit.matches(db.events), "Another import");
        db.checkIntegrity();
        const { sequence, head } = load(safe(root, "runbook/index.yaml")).spec;
        check(
          db.events[sequence - 1]?.spec.digest === head &&
            !shown(eventFile(db.seq + 1)),
          "The runbook is ahead of the journal",
        );
      } finally {
        db.close();
      }
    } finally {
      raw.close();
    }
  }
  checkIntegrity() {
    check(
      this.prepare("PRAGMA quick_check").get()?.quick_check === "ok",
      "Store integrity check failed",
    );
  }
  // Consultation records share the writer lock but stay outside YAML projections.
  async decision(
    command: import("../collaboration/decision.js").DecisionCommand,
    custody: string,
  ) {
    const { consult } = await import("./consultations.js");
    const revalidate = () =>
      check(journalCustody(this.root) === custody, "Changed local journal");
    return this.transaction(() => {
      // Only an inspection may follow what other processes recorded meanwhile.
      if (!command.execute) this.follow();
      this.current();
      check(command.execute === !this.readOnly, "Wrong journal mode");
      const writer = this.writerStatus();
      check(
        !command.execute || !writer || writer.expires <= Date.now(),
        "Writer active",
      );
      revalidate();
      const result = consult(this, this.#db, command, custody);
      revalidate();
      return result;
    });
  }
  // Observation only. Never expose the writer fence to projection clients.
  writerStatus() {
    const row = this.prepare(
      "SELECT owner, expires FROM writer WHERE id=1",
    ).get();
    return row && { owner: row.owner, expires: Number(row.expires) };
  }
  // A failed commit may already be durable. Check the append-only tail and
  // the writer together, without renewing the lease or repairing a hot journal.
  unchangedWriter(lease: Lease, sequence: number) {
    const verify = this.verifyOwner;
    if (!verify || this.seq !== sequence) return false;
    const file = safe(this.root, ".squadron/state.sqlite");
    const confirm = () => {
      verify();
      for (const suffix of ["-wal", "-shm", "-journal"])
        check(!sideFile(file + suffix), "Pending journal work");
    };
    return this.observeWriter(lease, confirm, sequence) > 0;
  }
  private observeWriter(lease: Lease, verify: () => void, sequence?: number) {
    check(!this.readOnly && !this.#db.isTransaction, "Live writer required");
    verify();
    // The writer's prepare() can initiate recovery. Observe committed state only.
    const reader = new DatabaseSync(safe(this.root, ".squadron/state.sqlite"), {
      readOnly: true,
      timeout: 1000,
      enableDoubleQuotedStringLiterals: false,
    });
    let expires: unknown;
    try {
      reader.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
      const sql = "SELECT expires FROM writer WHERE id=1 AND owner=? AND fence=?";
      expires = sequence === undefined
        ? reader.prepare(sql).get(lease.owner, lease.fence)?.expires
        : reader
            .prepare(sql + " AND (SELECT MAX(seq) FROM events)=?")
            .get(lease.owner, lease.fence, sequence)?.expires;
    } finally {
      reader.close();
    }
    verify();
    check(
      typeof expires === "number" && Number.isSafeInteger(expires),
      "Writer lease unavailable",
    );
    const remaining = expires - Date.now();
    check(remaining > 0 && remaining <= lease.ttl, "Invalid writer deadline");
    return remaining;
  }
  leaseRemaining(lease: Lease) {
    const custody = journalCustody(this.root);
    return this.observeWriter(lease, () => {
      this.verifyProjection();
      check(journalCustody(this.root) === custody, "Changed local journal");
    });
  }
  reload() {
    const through = this.lastSequence();
    check(through >= this.seq, stale);
    const read = () => this.batches(0, through);
    const verified = verifiedHistory(this.root);
    if (verified) {
      Object.assign(this, verified.open(read, advance));
    } else {
      const events = Array.from(read(), (row) => JSON.parse(String(row.body)));
      const records = replay(events);
      this.events = events;
      this.records = records;
    }
    this.seq = through;
  }
  private lastSequence(): number {
    const row = this.prepare(
      "SELECT seq, (SELECT seq FROM events ORDER BY seq LIMIT 1) AS firstSeq FROM events ORDER BY seq DESC LIMIT 1",
    ).get();
    if (!row) return 0;
    check(
      row.firstSeq === 1 &&
        typeof row.seq === "number" &&
        Number.isSafeInteger(row.seq) &&
        row.seq > 0,
      "Invalid journal sequence",
    );
    return row.seq;
  }
  // The journal is append-only. Fix the end before the first page so a busy
  // writer cannot keep this reader chasing an ever-growing tail. The first
  // key is checked along with the head, including on incremental reads.
  private *batches(after: number, through: number) {
    check(after <= through, stale);
    if (after === through) return;
    let cursor = after;
    while (cursor < through) {
      // Recheck interrupted writes before each page outside a transaction.
      const rows = this.prepare(
        "SELECT seq, body FROM events WHERE seq>? AND seq<=? ORDER BY seq LIMIT 256",
      ).all(cursor, through);
      check(rows.length > 0, "Incomplete journal sequence");
      for (const row of rows) {
        check(row.seq === ++cursor, "Invalid journal sequence");
        check(
          typeof row.body === "string" && row.body.length > 0,
          "Invalid journal event body",
        );
        yield row;
      }
    }
  }
  transaction<T>(fn: () => T) {
    this.settle();
    this.#db.exec(this.readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (err) {
      this.counted = undefined;
      // SQLite already ended it when the disk is full. Keep that error.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw err;
    }
  }
  lease(owner: string, ttl = 5000, admission?: LeaseAdmission) {
    const result = this.transaction(() => {
      const row = this.prepare("SELECT * FROM writer WHERE id=1").get();
      const now = Date.now();
      if (admission) {
        this.current();
        admission.validate();
        if (row) {
          check(
            typeof row.owner === "string" &&
              row.owner.trim().length > 0 &&
              row.owner !== owner &&
              typeof row.fence === "number" &&
              Number.isSafeInteger(row.fence) &&
              row.fence > 0 &&
              row.fence < Number.MAX_SAFE_INTEGER &&
              typeof row.expires === "number" &&
              Number.isSafeInteger(row.expires) &&
              row.expires >= 0 &&
              row.expires - now <= 30500,
            "Writer needs reconciliation",
          );
          if (row.expires > now) return null;
        }
      }
      check(
        !row || Number(row.expires) <= now,
        "Maestro lease busy. Wait for expiry",
      );
      const fence = Number(row?.fence ?? 0) + 1;
      this.prepare("INSERT OR REPLACE INTO writer VALUES(1,?,?,?)").run(
        owner,
        fence,
        Date.now() + ttl,
      );
      return { owner, fence, ttl };
    });
    // Never turn an ambiguous SQL failure into a retryable refusal.
    if (result === null) {
      check(admission, "Missing admission");
      return admission.occupied();
    }
    return result;
  }
  heartbeat(
    l: { owner: string; fence: number; ttl?: number },
    ttl = l.ttl ?? 5000,
  ) {
    // BEGIN IMMEDIATE can wait for another writer. Judge expiry only
    // after that wait. Commit already holds the same write transaction.
    const renew = () => {
      const update = this.prepare(
        "UPDATE writer SET expires=? WHERE id=1 AND owner=? AND fence=? AND expires>?",
      );
      const now = Date.now();
      check(
        update.run(now + ttl, l.owner, l.fence, now).changes === 1,
        "Expired or fenced lease",
      );
    };
    if (this.#db.isTransaction) renew();
    else this.transaction(renew);
  }
  release(l: { owner: string; fence: number }) {
    this.prepare("UPDATE writer SET expires=0 WHERE owner=? AND fence=?").run(
      l.owner,
      l.fence,
    );
  }
  // An imported copy starts without the source fence. Continue above every
  // generation its history mentions. Later source generations stay unknown.
  cutover(owner: string, ttl: number) {
    check(this.permit, "Import custody required");
    return this.transaction(() => {
      this.current();
      const row = this.prepare("SELECT * FROM writer WHERE id=1").get();
      check(
        !row || Number(row.expires) <= Date.now(),
        "Maestro lease busy. Wait for expiry",
      );
      const imported = importedFence(this.events);
      check(imported !== null, "Imported writer fence is unusable");
      const fence = Math.max(imported, Number(row?.fence ?? 0)) + 1;
      this.prepare("INSERT OR REPLACE INTO writer VALUES(1,?,?,?)").run(
        owner,
        fence,
        Date.now() + ttl,
      );
      return { owner, fence, ttl };
    });
  }
  change(
    path: string,
    kind: string,
    id: string,
    spec: Data,
    action?: string,
  ): Change {
    return {
      path,
      action,
      record: entry(
        kind,
        id,
        spec,
        (this.records.get(path)?.metadata.version ?? 0) + 1,
      ),
    };
  }
  // Counting reads the whole table. SQLite changes data_version when any other
  // connection commits. A commit adds its own events to the count.
  private atHead() {
    const version = this.prepare("PRAGMA data_version").get()?.data_version;
    let counted = this.counted;
    if (counted?.version !== version) {
      const row = this.prepare("SELECT COUNT(*) AS n FROM events").get();
      counted = this.counted = { version, n: Number(row?.n) };
    }
    return counted?.n === this.seq;
  }
  refreshIfStale() {
    if (!this.atHead()) this.reload();
  }
  // Read and decide on one snapshot while another process keeps writing. Only
  // the new tail is replayed here, because the snapshot delays that writer.
  snapshot<T>(fn: () => T) {
    check(this.readOnly, "Snapshots belong to read-only connections");
    return this.transaction(() => {
      this.follow();
      this.current();
      return fn();
    });
  }
  // Validate and append only what other processes wrote since the last read.
  follow() {
    this.take(this.lastSequence());
  }
  // Pin just one tail per retry. Malformed data, unsafe paths, loss of
  // custody and retreat are never classified as publication delays.
  followProjection(error: unknown, allowAdvance: boolean) {
    if (!this.readOnly) return this.follow();
    if (!(error instanceof ProjectionChange)) throw error;
    this.projection.check();
    const through = this.lastSequence();
    if (through === this.seq && error.late) return;
    if (!allowAdvance || through <= this.seq) throw error;
    this.take(through);
    this.projection.check();
  }
  private take(through: number) {
    if (through === this.seq) return;
    const rows = this.batches(this.seq, through);
    const verified = verifiedHistory(this.root);
    let tail: Entry[], records: Map<string, Entry>;
    if (verified) {
      ({ tail, records } = verified.follow(rows, this, advance));
    } else {
      tail = Array.from(rows, (row) => JSON.parse(String(row.body)));
      records = advance(tail, this.records, this.events);
    }
    // A long suffix can exceed the argument limit of a spread call.
    for (const event of tail) this.events.push(event);
    this.records = records;
    this.seq = through;
  }
  current() {
    check(this.atHead(), stale);
  }
  commit(
    changes: Change[],
    lease?: { owner: string; fence: number },
    seal?: Seal,
  ) {
    this.verifyProjection();
    check(changes.length || seal, "Empty operation");
    const correlation = randomUUID();
    const fresh: Entry[] = [];
    const next = this.transaction(() => {
      this.current();
      if (lease) this.heartbeat(lease);
      else
        check(
          !this.prepare("SELECT id FROM writer WHERE id=1 AND expires>?").get(
            Date.now(),
          ),
          "Maestro lease busy. Retry after completion",
        );
      let previous = this.events.at(-1)?.spec.digest ?? "GENESIS";
      const pages = new Pages(this.book);
      // Retain only the targets of this transaction, never the full journal.
      const validatePages: Array<() => void> = [];
      const append = ({ path, record, action }: Change) => {
        admit(path, record, this.records.values());
        const bytes = pages.read(key(path));
        validatePages.push(pages.targetCheck(path));
        if (bytes)
          check(
            same(
              loadBytes(bytes),
              this.records.get(path) ?? (this.seq === 0 ? record : undefined),
            ),
            "Projection conflict " + path,
          );
        const sequence = this.seq + fresh.length + 1;
        const data = {
          sequence,
          path,
          record,
          previous,
          action: action ?? record.kind.toUpperCase() + "_RECORDED",
          correlation,
        };
        previous = digest(JSON.stringify(data));
        const event = entry("Event", eventId(sequence), {
          ...data,
          digest: previous,
        });
        check(
          Buffer.byteLength(yaml(event)) <= projectionLimit,
          "Projection exceeds 16 MB. Narrow the scope",
        );
        fresh.push(event);
        this.prepare("INSERT INTO events VALUES(?,?)").run(
          sequence,
          JSON.stringify(event),
        );
        if (this.counted) this.counted.n++;
      };
      changes.forEach(append);
      if (seal)
        append(
          seal({
            records: advance(fresh, this.records, this.events),
            sequence: this.seq + fresh.length + 1,
            head: previous,
          }),
        );
      const result = advance(fresh, this.records, this.events, true);
      this.verifyProjection();
      for (const validate of validatePages) validate();
      if (lease) this.heartbeat(lease);
      return result;
    });
    for (const event of fresh) this.events.push(event);
    this.seq = this.events.length;
    this.records = next;
    this.verifyOwner?.();
    this.project(true, fresh);
    if (this.written.size >= maxUnsealed) this.sealWritten();
  }
  index(events = this.events) {
    return indexRecord(
      events.at(-1)!,
      events.length,
      [...new Set<string>(events.map((x) => x.spec.path))].sort(),
    );
  }
  project(repair = false, batch?: Entry[]) {
    check(!repair || !this.readOnly, "Read-only journal cannot repair files");
    this.projection.check();
    // A commit projects only its own batch and seals it later with others.
    const seals = batch ? undefined : new ProjectionSeals(this.root);
    const verified = batch ? undefined : verifiedHistory(this.root);
    const reading = this.readOnly && !repair && !batch;
    const compare = () => {
      check(this.seq, "Empty journal");
      if (repair) {
        this.verifyOwner?.();
        this.projection.prepare();
      }
      const pages = new Pages(this.book, reading);
      const confirm: Array<() => void> = [];
      const write = (p: string, record: Entry, bytes: Buffer) => {
        const validate = pages.targetCheck(p);
        atomic(pages.path(p), bytes, () => {
          this.verifyProjection();
          validate();
        });
        if (seals) seals.add(p, record, bytes);
        else this.written.set(p, sealOf(record, bytes));
      };
      // An older file is accepted only where a repair can replace it.
      const put = (
        p: string,
        r: Entry,
        before: (value: Data) => Entry | undefined,
      ) => {
        const bytes = pages.read(p);
        if (bytes) {
          if (reading) confirm.push(pages.targetCheck(p));
          // Skip expensive parsing only for byte-identical canonical serializations.
          if (verified?.matches(p, r, bytes)) return;
          if (seals?.matches(p, r, bytes)) return verified?.add(p, r, bytes);
          const keep = () => {
            seals?.add(p, r, bytes);
            verified?.add(p, r, bytes);
          };
          if (bytes.length > 2048 && bytes.equals(Buffer.from(yaml(r))))
            return keep();
          const v = loadBytes(bytes);
          if (same(v, r)) return keep();
          const old = before(v);
          const behind = old !== undefined && same(v, old);
          if (reading)
            throw new ProjectionChange(
              "Conflicting projection " + p + (behind ? leftBehind : ""),
              behind,
            );
          check(
            repair && behind,
            "Conflicting projection " + p + (behind ? leftBehind : ""),
          );
        }
        if (!repair)
          throw new ProjectionChange(
            "Missing projection " + p + ". Use runbook reconcile to restore it",
            true,
          );
        write(p, r, Buffer.from(yaml(r)));
      };
      for (const e of batch ?? this.events)
        put(eventFile(e.spec.sequence), e, () => undefined);
      for (const p of batch
        ? new Set<string>(batch.map((e) => e.spec.path))
        : this.records.keys()) {
        const r = this.records.get(p)!;
        put(
          p,
          r,
          () =>
            this.events.findLast(
              (e) =>
                e.spec.path === p &&
                e.spec.record.metadata.version === r.metadata.version - 1,
            )?.spec.record,
        );
      }
      const name = "index.yaml";
      const next = this.index();
      const text = batch && indexBytes(next);
      // Usually the file is the index from just before this batch.
      const last =
        batch && batch.length < this.seq
          ? (this.indexed ??
            indexBytes(this.index(this.events.slice(0, -batch.length))))
          : undefined;
      if (text && last && pages.read(name)?.equals(last))
        write(name, next, text);
      else
        put(name, next, (observed) => {
          const n = observed?.spec?.sequence;
          if (Number.isInteger(n) && n > 0 && n < this.seq)
            return this.index(this.events.slice(0, n));
        });
      this.indexed = text;
      if (!batch) {
        const names = files(
          this.book,
          "",
          pages.checked,
          reading ? confirm : undefined,
        );
        if (
          names.length !== this.seq + this.records.size + 1 ||
          (reading &&
            (pages.checked.size !== names.length ||
              names.some((p) => !pages.checked.has(p))))
        )
          throw new ProjectionChange("Unregistered YAML in runbook");
        for (const validate of confirm) validate();
      }
    };
    if (reading) {
      // The journal is append-only. Bracket the file walk with short reads
      // of the same cut, never pin the SQLite reader lock during file I/O.
      const confirmHead = () =>
        this.transaction(() => {
          const through = this.lastSequence();
          if (through > this.seq) throw new ProjectionChange(stale);
          check(through === this.seq, stale);
          this.current();
        });
      confirmHead();
      compare();
      confirmHead();
    } else {
      this.transaction(() => {
        this.current();
        compare();
      });
    }
    this.projection.check();
    if (!this.readOnly) seals?.save(this.verifyProjection);
  }
  restore(events: Entry[]) {
    check(
      this.permit?.matches(events) &&
        this.permit.marker.source.sequence === events.length,
      "Import custody required",
    );
    check(
      !this.seq && events.length,
      "Import needs empty database and nonempty history",
    );
    advance(events, new Map(), [], true);
    check(
      events.every((e) => Buffer.byteLength(yaml(e)) <= projectionLimit),
      "Oversized event",
    );
    this.transaction(() => {
      this.current();
      this.verifyProjection();
      this.counted = undefined;
      for (const ev of events)
        this.prepare("INSERT INTO events VALUES(?,?)").run(
          ev.spec.sequence,
          JSON.stringify(ev),
        );
      this.verifyProjection();
    });
    this.reload();
    this.project(true);
  }
}
// Undo what a dead process left, before a reader looks at the journal. Only a
// component that may write calls this.
export function undoInterrupted(root: string, permit?: ImportPermit) {
  // SQLite deletes this file last, once a write is complete or undone.
  if (!sideFile(join(safe(root, ".squadron"), "state.sqlite-journal"))) return;
  admitWriter(root, permit);
  settleInterrupted(root, (copy, leaseEnds) =>
    Journal.reviewUndone(copy, leaseEnds, root, permit),
  );
}
export function openSettled(root: string) {
  undoInterrupted(root);
  return new Journal(root, false, true);
}
export function layout(root: string) {
  for (const p of [
    ".squadron",
    "runbook",
    ...[
      "governance",
      "runtime",
      "agents",
      "architecture/decisions",
      "architecture/contracts",
      "specifications",
      "discovery",
      "knowledge",
      "missions",
      "events",
      "quality/evidence",
      "quality/findings",
      "operations",
      "publication",
      "schemas",
    ].map((d) => "runbook/" + d),
  ])
    mkdirSync(safe(root, p), { recursive: true, mode: 0o700 });
}
export function checksum(path: string) {
  return digest(readFileSync(path));
}
