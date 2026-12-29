import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { privateDirectory } from "../config/local.js";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import { check, digest, safe } from "../policies/files.js";
import {
  importCustody,
  markerFile,
  store as storeFile,
} from "../recovery/inspect.js";
import { Journal } from "../storage/journal.js";
import { admitWriter } from "../storage/quarantine.js";
import { hash, policies } from "./bundle.js";
import { backupFile, location, receive, restore } from "./index.js";
import { reads } from "./inventory.js";
import { persistFolder, readIdentity } from "./recipient.js";
import { fingerprint } from "./seal.js";

// The standalone observer refuses a larger database.
const inspectBytes = 64 * 1024 * 1024;
// The copy holds a database, event files and current records. Small files
// occupy whole blocks, so a floor covers short histories.
const spaceFactor = 5;
const spaceFloor = 16 * 1024 * 1024;
const notMeasured = [
  "fetching the recovery key",
  "source files",
  "external artifact bytes",
  "human review",
  "custody release",
];

interface Source {
  receipt: Data;
  policyHash: string;
  sequence: number;
  headAt: string;
  policies?: Data;
}
type Step = "file" | "key" | "open" | "restore" | "check" | "cleanup";

function authorize(db: Journal, id: string, execute: boolean) {
  for (const action of [...reads, "handoff.export"]) enforce(db, action, id);
  if (execute) enforce(db, "report.write", id);
  return enforce(db, "backup.restore", id);
}

// An unrecognized policy file leaves the comparison unknown. It never blocks.
function sections(db: Journal): Data | undefined {
  try {
    return policies(db);
  } catch {
    return undefined;
  }
}

function comparePolicies(current?: Data, stored?: Data) {
  if (!current || !stored) return { policyDiffers: "UNKNOWN" };
  const changedPolicies = Object.keys(current).filter(
    (key) => hash(current[key]) !== hash(stored[key]),
  );
  return { policyDiffers: changedPolicies.length > 0, changedPolicies };
}

// Reads the receipt from the project's own journal, which is the trusted
// origin of the digest.
function readSource(root: string, o: Data, execute: boolean): Source {
  const db = new Journal(root, false, true);
  try {
    const { policyHash } = authorize(db, o.id, execute);
    // A damaged projection would refuse the record after the whole drill.
    db.project();
    const receipt = db.records.get("data/backups/" + o.id + ".yaml")?.spec;
    check(
      receipt &&
        db.events[receipt.sequence - 1]?.spec.digest === receipt.head &&
        (o.digest === undefined || o.digest === receipt.digest),
      "Missing or mismatched creation receipt",
    );
    const writer = db.writerStatus();
    check(
      !execute || !writer || writer.expires <= Date.now(),
      "Another writer is active. Run the drill after it finishes",
    );
    return {
      receipt,
      policyHash,
      sequence: db.seq,
      headAt: db.events.at(-1)!.metadata.createdAt,
      policies: sections(db),
    };
  } finally {
    db.close();
  }
}

function writerRefused(copy: string) {
  try {
    new Journal(copy).close();
    return false;
  } catch (error) {
    return /quarantined/.test((error as Error).message);
  }
}

function observe(copy: string) {
  if (statSync(join(copy, storeFile)).size > inspectBytes)
    return "SKIPPED_OVER_64_MIB";
  const { stdout } = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../recovery/inspect.js", import.meta.url)),
      "--offline",
      "--json",
    ],
    { cwd: copy, env: {}, encoding: "utf8", timeout: 60000 },
  );
  const reason = /"reason": "([A-Z_]+)"/.exec(stdout ?? "")?.[1];
  check(
    reason === "LOCAL_CHECKS_COMPLETE",
    "Recovery inspection of the copy returned " + (reason ?? "no result"),
  );
  return reason;
}

// The copy is never released. It must still be in custody when it is removed.
function checkCopy(copy: string, receipt: Data) {
  check(
    importCustody(copy)?.status === "QUARANTINED" && writerRefused(copy),
    "Restored copy is not in quarantine",
  );
  const db = new Journal(copy, false, true);
  try {
    db.project();
    check(
      db.events[receipt.sequence - 1]?.spec.digest === receipt.head &&
        db.events
          .slice(receipt.sequence)
          .map((e) => e.spec.action)
          .join() === "POLICY_ALLOW,SNAPSHOT_RESTORED",
      "Restored history differs from the snapshot",
    );
    return sections(db);
  } finally {
    db.close();
  }
}

// An interruption at any step must leave a copy that refuses writes. The
// database goes first, so nothing can be released. The custody marker goes
// last, when only empty directories remain.
function removeCopy(folder: string) {
  const state = join(folder, dirname(markerFile));
  const clear = (parent: string, kept: string) => {
    for (const name of readdirSync(parent))
      if (name !== kept) rmSync(join(parent, name), { recursive: true });
    persistFolder(parent);
  };
  if (existsSync(state)) {
    for (const suffix of ["", "-journal", "-wal", "-shm"])
      rmSync(join(folder, storeFile + suffix), { force: true });
    persistFolder(state);
  }
  clear(folder, basename(state));
  if (existsSync(state)) {
    clear(state, basename(markerFile));
    rmSync(join(folder, markerFile), { force: true });
    rmdirSync(state);
  }
  rmdirSync(folder);
}

function createFolder(home: string, id: string) {
  const folder = join(
    privateDirectory(safe(home, "drills"), true),
    id + "-" + randomUUID(),
  );
  mkdirSync(folder, { mode: 0o700 });
  const { dev, ino } = lstatSync(folder);
  return {
    folder,
    remove() {
      const now = lstatSync(folder);
      check(
        now.isDirectory() && now.dev === dev && now.ino === ino,
        "Drill directory was replaced. Review it before removal",
      );
      removeCopy(folder);
    },
  };
}

// Only messages written by this project are safe to keep in the journal.
function reasonOf(error: unknown) {
  if (!(error instanceof Error)) return "Unknown failure";
  const { code } = error as NodeJS.ErrnoException;
  if (code) return "System error " + code;
  return error.constructor === Error
    ? error.message.slice(0, 200)
    : "Unexpected " + error.name;
}

function rehearse(file: string, home: string, o: Data, source: Source) {
  const { receipt } = source;
  let step: Step = "file";
  let copy: ReturnType<typeof createFolder> | undefined;
  const result: Data = { status: "FAILED", ...comparePolicies() };
  let left: string | undefined;
  const fail = (error: unknown) => {
    result.status = "FAILED";
    result.failedStep ??= step;
    result.reason ??= reasonOf(error);
  };
  try {
    check(
      digest(readFileSync(backupFile(file))) === receipt.digest,
      "Backup file differs from its creation receipt",
    );
    step = "key";
    if (receipt.recipient)
      check(
        fingerprint(readIdentity(o.identity)) === receipt.recipient,
        "Sealed backup needs a different recovery key",
      );
    step = "open";
    const input = { id: o.id, identity: o.identity, digest: receipt.digest };
    copy = createFolder(home, o.id);
    restore(copy.folder, input, file, false);
    step = "restore";
    const started = performance.now();
    restore(copy.folder, input, file, true);
    const restored = performance.now();
    step = "check";
    const stored = checkCopy(copy.folder, receipt);
    Object.assign(result, comparePolicies(source.policies, stored));
    result.inspection = observe(copy.folder);
    result.recovery = {
      restoreMs: Math.ceil(restored - started),
      checkMs: Math.ceil(performance.now() - restored),
      notMeasured,
    };
    result.status = "PASSED";
  } catch (error) {
    fail(error);
  }
  try {
    copy?.remove();
    result.copy = copy ? "REMOVED" : "NOT_CREATED";
  } catch (error) {
    step = "cleanup";
    fail(error);
    result.copy = "LEFT_FOR_REVIEW";
    left = copy?.folder;
  }
  return { result, left };
}

function record(root: string, id: string, policyHash: string, details: Data) {
  const db = new Journal(root);
  let lease: ReturnType<Journal["lease"]> | undefined;
  try {
    lease = db.lease(randomUUID(), 30000);
    const decision = authorize(db, id, true);
    check(decision.policyHash === policyHash, "Policy changed. Replan.");
    const name = randomUUID();
    db.commit(
      [
        audit(db, decision),
        db.change(
          "data/drills/" + name + ".yaml",
          "Operation",
          "data-drills-" + name,
          { steps: ["backup drill"], ...details },
          "DATA_DRILLS",
        ),
      ],
      lease,
    );
  } finally {
    if (lease) db.release(lease);
    db.close();
  }
}

// Paths stay out of the journal, because they can name the operator.
function leftoverReview(leftovers: string[]) {
  if (!leftovers.length) return {};
  return {
    leftovers,
    next: "Each entry may be the copy of an interrupted drill and can hold plaintext history, or belong to a drill that is still running. Do not run commands inside it. After you confirm that no drill is running, you can delete it.",
  };
}

// Restores a backup into a private quarantined copy, checks it and removes it.
export function drill(o: Data, root: string, home: string) {
  const execute = o.execute === true && !o.dry;
  const file = location(root, home, o.id, true);
  if (execute) admitWriter(root);
  const source = readSource(root, o, execute);
  const { receipt } = source;
  const drills = safe(home, "drills");
  // Another drill may still be running, so these are reported and kept.
  const leftovers = existsSync(drills)
    ? readdirSync(drills).map((name) => join(drills, name))
    : [];
  const required = spaceFloor + receipt.bytes * spaceFactor;
  const disk = statfsSync(home);
  check(
    disk.bavail * disk.bsize >= required,
    `Not enough free space. The drill needs ${required} bytes`,
  );
  const info = {
    id: o.id,
    digest: receipt.digest,
    encrypted: receipt.recipient !== undefined,
    leftoverCopies: leftovers.length,
  };
  if (!execute) {
    // A sealed backup cannot be compared without its key.
    const readable = !receipt.recipient || o.identity !== undefined;
    const input = { id: o.id, identity: o.identity, digest: receipt.digest };
    const stored = readable
      ? receive(file, input, true, false).spec.policies
      : undefined;
    return {
      ...info,
      ...comparePolicies(source.policies, stored),
      ...leftoverReview(leftovers),
      requiredBytes: required,
      status: "PREVIEW",
    };
  }
  const { result, left } = rehearse(file, home, o, source);
  const review = leftoverReview(left ? [...leftovers, left] : leftovers);
  const details: Data = {
    ...info,
    sequence: receipt.sequence,
    head: receipt.head,
    ...result,
    // Work that this backup would lose if the source disappeared now.
    exposure: {
      events: source.sequence - receipt.sequence,
      ms: Math.max(
        0,
        Date.parse(source.headAt) - Date.parse(receipt.createdAt),
      ),
    },
  };
  try {
    record(root, o.id, source.policyHash, details);
  } catch (error) {
    return {
      ...details,
      ...review,
      status: "FAILED",
      failedStep: details.failedStep ?? "record",
      reason: details.reason ?? reasonOf(error),
      recorded: false,
    };
  }
  return { ...details, ...review, recorded: true };
}
