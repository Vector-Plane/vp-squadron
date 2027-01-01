// Keep this entry point runnable without the CLI, application package graph,
// plugin registry, configuration or a working provider. No repair or dispatch.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  type BigIntStats,
  readSync,
  realpathSync,
  statfsSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const store = ".squadron/state.sqlite";
const index = "runbook/index.yaml";
const limit = 64 * 1024 * 1024;

function report(reason: string, nextAction: string, checked = false) {
  const observed = reason === "LOCAL_CHECKS_COMPLETE";
  return {
    schemaVersion: 1,
    mode: "READ_ONLY",
    status: observed ? "OBSERVED" : "BLOCKED",
    reason,
    journal: checked ? "CHECKED" : "UNKNOWN",
    projection: observed ? "HEADER_MATCH" : "UNKNOWN",
    dispatch: false,
    authority: "UNKNOWN",
    nextAction,
  };
}

// Local owner custody only. Do not follow links or inspect a live WAL.
// This assumes an owner-controlled directory with no hostile concurrent writer.
export function identity(
  path: string,
  directory: boolean,
  privateMode: boolean,
) {
  const st = lstatSync(path, { bigint: true });
  if (
    st.uid !== BigInt(process.getuid!()) ||
    (st.mode & (privateMode ? 0o077n : 0o022n)) !== 0n ||
    (directory
      ? !st.isDirectory()
      : !st.isFile() ||
        st.nlink !== 1n ||
        st.size < 1n ||
        st.size > BigInt(limit))
  )
    throw Error();
  return [st.dev, st.ino, st.size, st.ctimeNs].join("/");
}

export const queueLimit = 32768;
const privateLimits = { queue: queueLimit, locator: 36, marker: 4096 };

// Only initial absence is a missing file. A name lost after inspection is
// an interrupted read, even when the OS reports ENOENT during open.
export function privateText(path: string, purpose: keyof typeof privateLimits) {
  const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!before) return null;
  if (
    !before.isFile() ||
    before.uid !== BigInt(process.getuid!()) ||
    (before.mode & 0o077n) !== 0n ||
    (before.nlink !== 1n && !(purpose === "marker" && before.nlink === 2n)) ||
    before.size < 1n ||
    before.size > BigInt(privateLimits[purpose])
  )
    throw Error("Unsafe recovery file");
  const same = (now: BigIntStats) =>
    now.isFile() &&
    now.dev === before.dev &&
    now.ino === before.ino &&
    now.size === before.size &&
    now.mode === before.mode &&
    now.uid === before.uid &&
    now.nlink === before.nlink &&
    now.ctimeNs === before.ctimeNs &&
    now.mtimeNs === before.mtimeNs;
  try {
    const fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      if (!same(fstatSync(fd, { bigint: true }))) throw Error();
      const bytes = Buffer.alloc(Number(before.size));
      if (
        readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
        !same(fstatSync(fd, { bigint: true })) ||
        !same(lstatSync(path, { bigint: true }))
      )
        throw Error();
      const text = bytes.toString("utf8");
      if (!bytes.equals(Buffer.from(text))) throw Error();
      return text;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw Error("Unreadable recovery file");
  }
}

export function header(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!fstatSync(fd).isFile()) throw Error();
    const bytes = Buffer.alloc(1024);
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0));
  } finally {
    closeSync(fd);
  }
}

export type ImportKind = "backup" | "runbook" | "handoff";
export interface Marker {
  version: 1;
  state: "QUARANTINED";
  importId: string;
  kind: ImportKind;
  createdAt: string;
  target: { path: string; directory: string };
  source: { sequence: number; head: string };
}
export type Custody =
  | { status: "QUARANTINED"; marker: Marker; digest: string }
  | { status: "UNREADABLE" };
export const markerFile = ".squadron/import-custody.json";

// The inode separates a copied directory from the one that was imported. The
// device number is left out because it can change across restarts.
export function markerTarget(root: string) {
  const folder = lstatSync(join(root, ".squadron"), { bigint: true });
  if (!folder.isDirectory()) throw Error();
  return {
    path: createHash("sha256").update(realpathSync(root)).digest("hex"),
    directory: String(folder.ino),
  };
}

// The only reader of the import marker. It lives here so that the standalone
// observers and the application cannot disagree. Absence means a project that
// never went through an import, including every project created before the
// marker existed. Anything that does not match this exact directory is
// unreadable and stays blocked.
export function importCustody(root: string): Custody | null {
  const file = join(root, markerFile);
  try {
    const text = privateText(file, "marker");
    if (text === null) return null;
    const v = JSON.parse(text);
    // Rebuilding the document rejects unknown, missing and reordered fields.
    const marker: Marker = {
      version: 1,
      state: "QUARANTINED",
      importId: v.importId,
      kind: v.kind,
      createdAt: v.createdAt,
      target: markerTarget(root),
      source: { sequence: v.source.sequence, head: v.source.head },
    };
    if (
      JSON.stringify(marker) === text &&
      /^[0-9a-f-]{36}$/.test(marker.importId) &&
      ["backup", "runbook", "handoff"].includes(marker.kind) &&
      new Date(marker.createdAt).toISOString() === marker.createdAt &&
      Number.isSafeInteger(marker.source.sequence) &&
      marker.source.sequence > 0 &&
      /^[0-9a-f]{64}$/.test(marker.source.head)
    )
      return {
        status: "QUARANTINED",
        marker,
        digest: createHash("sha256").update(text).digest("hex"),
      };
  } catch {
    // An existing marker that cannot be read is never treated as absent.
  }
  return { status: "UNREADABLE" };
}

function sidecars() {
  return ["-wal", "-shm", "-journal"].some(
    (suffix) =>
      lstatSync(store + suffix, { throwIfNoEntry: false }) !== undefined,
  );
}

export function checkStore(db: DatabaseSync) {
  const schemas = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='table' AND name IN ('events','writer') ORDER BY name",
    )
    .all();
  if (
    schemas.length !== 2 ||
    schemas[0].sql !==
      "CREATE TABLE events(seq INTEGER PRIMARY KEY,body TEXT NOT NULL)" ||
    schemas[1].sql !==
      "CREATE TABLE writer(id INTEGER PRIMARY KEY,owner TEXT,fence INTEGER,expires INTEGER)" ||
    db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok"
  )
    throw Error();
}

// Follow one link of the event chain. Throws on any mismatch.
export function verifyEvent(body: string, count: number, head: string) {
  const event = JSON.parse(body);
  const { sequence, path, record, digest, ...rest } = event.spec;
  if (
    event.apiVersion !== "squadron/v3" ||
    event.kind !== "Event" ||
    sequence !== count ||
    rest.previous !== head ||
    record.apiVersion !== "squadron/v3" ||
    typeof path !== "string" ||
    digest !==
      createHash("sha256")
        .update(JSON.stringify({ sequence, path, record, ...rest }))
        .digest("hex")
  )
    throw Error();
  return event;
}

export interface Failure {
  sequence: number;
  digest: string;
  at: string | null;
  seen: { at: string | null; reason: string | null } | null;
}
// The receipt that marks one failure, named by the event that recorded it.
export const acknowledgement = (failure: string) =>
  createHash("sha256")
    .update("acknowledge/" + failure)
    .digest("hex")
    .slice(0, 32);

// The only reading of blocked missions and of the owner's marks. A failure is
// the event that opened the current blocked stretch, so a mission that blocks
// again has a new one. Feed it every event in order.
export class FailureLedger {
  private imported = 0;
  private readonly blocked = new Map<string, Omit<Failure, "seen">>();
  private readonly marks = new Map<
    string,
    {
      sequence: number;
      mission: string;
      opened: number;
      seen: Failure["seen"];
    }
  >();
  add(event: Record<string, any>) {
    const { sequence, path, record, action, digest } = event.spec;
    const { kind, spec } = record;
    const at = event.metadata?.createdAt ?? null;
    const mission = /^missions\/([^/]+)\/mission\.yaml$/.exec(path)?.[1];
    if (mission) {
      if (kind !== "Mission" || spec.state !== "BLOCKED")
        this.blocked.delete(mission);
      else if (!this.blocked.has(mission))
        this.blocked.set(mission, { sequence, digest, at });
    } else if (path.startsWith("operations/center/")) {
      this.marks.delete(path);
      if (
        action === "CENTER_ACKNOWLEDGED" &&
        kind === "HostRecord" &&
        spec.category === "control-command" &&
        spec.action === "acknowledge" &&
        spec.status === "RECORDED" &&
        typeof spec.failure?.digest === "string"
      )
        this.marks.set(path, {
          sequence,
          mission: spec.mission,
          opened: spec.failure.sequence,
          seen: {
            at,
            reason: typeof spec.reason === "string" ? spec.reason : null,
          },
        });
    } else if (action === "CUSTODY_RELEASED")
      this.imported = Number(spec.import?.sequence ?? sequence);
  }
  current(mission: string): Failure | null {
    const failure = this.blocked.get(mission);
    if (!failure) return null;
    const mark = this.marks.get(
      "operations/center/" + acknowledgement(failure.digest) + ".yaml",
    );
    // A mark made at the source of an imported copy is not the local owner's.
    const own =
      mark &&
      mark.mission === mission &&
      mark.opened === failure.sequence &&
      mark.sequence > this.imported;
    return { ...failure, seen: own ? mark.seen : null };
  }
}
export function failures(events: Iterable<Record<string, any>>) {
  const ledger = new FailureLedger();
  for (const event of events) ledger.add(event);
  return ledger;
}

// Structural v3 inspection only. The Kernel retains full semantic replay,
// policy evaluation and checkpoint validation. Never return event contents.
function journalHead(db: DatabaseSync, deadline: number) {
  checkStore(db);
  const writers = db
    .prepare(
      "SELECT id, expires, fence, typeof(owner)='text' AND length(trim(owner))>0 AS identified FROM writer LIMIT 2",
    )
    .all();
  if (
    writers.length &&
    (writers.length !== 1 ||
      writers[0].id !== 1 ||
      writers[0].identified !== 1 ||
      !Number.isSafeInteger(writers[0].fence) ||
      Number(writers[0].fence) < 1 ||
      writers[0].expires !== 0)
  )
    return null;

  let head = "GENESIS",
    count = 0,
    total = 0;
  const checkpoints = new Map<string, string>();
  // Keep oversized bodies on the SQLite side. A NULL sentinel fails the
  // whole inspection rather than skipping history.
  for (const row of db
    .prepare(
      "SELECT seq, CASE WHEN length(CAST(body AS BLOB)) <= 16000000 THEN body END AS body FROM events ORDER BY seq LIMIT 16385",
    )
    .iterate()) {
    if (
      ++count > 16384 ||
      performance.now() > deadline ||
      row.seq !== count ||
      typeof row.body !== "string" ||
      (total += Buffer.byteLength(row.body)) > limit
    )
      throw Error();
    const { record, digest } = verifyEvent(row.body, count, head).spec;
    if (record.kind === "Checkpoint") {
      const cp = record.spec;
      if (
        typeof cp.mission !== "string" ||
        cp.head !== head ||
        cp.sequence !== count ||
        cp.parent !== (checkpoints.get(cp.mission) ?? null) ||
        typeof record.metadata.id !== "string"
      )
        throw Error();
      checkpoints.set(cp.mission, record.metadata.id);
    }
    head = digest;
  }
  if (!count || performance.now() > deadline) throw Error();
  return { count, head };
}

// Custody is added only when present. Ordinary reports keep their format.
export function inspect(args: string[]) {
  const result = examine(args);
  const custody = importCustody(".")?.status;
  if (!custody) return result;
  return {
    ...result,
    custody,
    nextAction:
      result.reason !== "LOCAL_CHECKS_COMPLETE"
        ? result.nextAction
        : custody === "QUARANTINED"
          ? "REVIEW_RECOVERY_RELEASE"
          : "IMPORT_INTO_NEW_TARGET",
  };
}

function examine(args: string[]) {
  if (
    args.length !== 2 ||
    !args.includes("--offline") ||
    !args.includes("--json")
  )
    return report("INVALID_ARGUMENTS", "CHECK_USAGE");
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (process.platform !== "linux" || major !== 24 || minor < 14)
    return report("UNSUPPORTED_RUNTIME", "USE_SUPPORTED_RUNTIME");

  let failure = report("STORE_UNAVAILABLE", "CHECK_OWNER_AND_STORE");
  // Cooperative budget. A synchronous disk operation may itself take longer.
  const deadline = performance.now() + 5000;
  try {
    const dir = identity(".squadron", true, true);
    const before = identity(store, false, true);
    const bytes = header(store);
    if (sidecars() || bytes[18] !== 1 || bytes[19] !== 1)
      return report("STORE_NOT_QUIESCENT", "RECONCILE_WRITER");
    const disk = statfsSync(".squadron");
    if (disk.bavail <= 0) return report("DISK_FULL", "REVIEW_STORAGE");
    failure = report("JOURNAL_UNVERIFIED", "PRESERVE_AND_REVIEW_STORE");
    const db = new DatabaseSync(store, {
      readOnly: true,
      timeout: 250,
      enableDoubleQuotedStringLiterals: false,
    });
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      const cut = journalHead(db, deadline);
      if (!cut) return report("WRITER_UNRESOLVED", "RECONCILE_WRITER");
      failure = report("PROJECTION_UNVERIFIED", "REVIEW_PROJECTION", true);
      const book = identity("runbook", true, false);
      const prior = identity(index, false, false);
      // Match only the canonical index prefix. Never interpret imported YAML.
      const lines = header(index).toString("utf8").split("\n");
      if (
        lines[0] !== "apiVersion: squadron/v3" ||
        lines[1] !== "kind: Index" ||
        lines[2] !== "metadata:" ||
        lines[3] !== "  id: index" ||
        lines[4] !== "  version: " + cut.count ||
        lines[9] !== "spec:" ||
        lines[10] !== "  sequence: " + cut.count ||
        lines[11] !== "  head: " + cut.head
      )
        return failure;
      if (
        book !== identity("runbook", true, false) ||
        prior !== identity(index, false, false) ||
        dir !== identity(".squadron", true, true) ||
        before !== identity(store, false, true) ||
        sidecars()
      )
        return report("STORE_CHANGED", "RECHECK_QUIESCENT_STORE");
      if (performance.now() > deadline)
        return report("INSPECTION_TIMEOUT", "REVIEW_STORAGE");
      return report(
        "LOCAL_CHECKS_COMPLETE",
        "REVIEW_AUTHORITY_AND_EFFECTS",
        true,
      );
    } finally {
      db.close();
    }
  } catch {
    return failure;
  }
}

if (import.meta.main) {
  const result = inspect(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === "OBSERVED" ? 0 : 2;
}
