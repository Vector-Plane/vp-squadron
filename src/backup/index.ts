import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, parse } from "node:path";
import {
  bundleBytes,
  compactBundle,
  type Data,
  load,
  loadBundle,
  yaml,
} from "../domain/record.js";
import {
  audit,
  decideFromPolicy,
  enforce,
  validatePolicy,
} from "../governance/index.js";
import { installExtension } from "../intelligence/registry.js";
import { check, digest, safe } from "../policies/files.js";
import { pin } from "../runbook/index.js";
import { caughtUp } from "../storage/caught-up.js";
import { checkRestoreIndex, checksum, Journal } from "../storage/journal.js";
import { beginImport } from "../storage/quarantine.js";
import {
  bundle,
  hash,
  paths,
  policies,
  retention,
  runtimePin,
  summary,
  verify,
} from "./bundle.js";
import {
  inside,
  persistFolder,
  readIdentity,
  readRecipient,
} from "./recipient.js";
import { fingerprint, readHeader, seal, sealOverhead, unseal } from "./seal.js";
import { authorizeHistoryExport, days, inventory, reads } from "./inventory.js";

export { dataStatus } from "./inventory.js";

const excludes = [
  "source files",
  "external artifact bytes",
  "local credentials",
  "native sessions",
  "executables",
  "user setup",
  "leases",
  "agent run authorization",
];
const transferBytes = 16000000;
type Bundle = ReturnType<typeof bundle>;

export function ownerOnly(path: string, dir: boolean) {
  const stat = statSync(path);
  check(
    (dir ? stat.isDirectory() : stat.isFile()) &&
      process.getuid &&
      stat.uid === process.getuid() &&
      !(stat.mode & 0o077),
    "Private owner-only storage required",
  );
}
export function location(
  root: string,
  home: string,
  id: string,
  snapshot: boolean,
) {
  check(
    typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(id),
    "Use --id with 1–48 lowercase letters, digits or hyphens",
  );
  check(
    isAbsolute(home) && !inside(root, home) && !inside(home, root),
    "Use dedicated private storage outside the project",
  );
  safe(parse(home).root, home);
  const file = safe(home, (snapshot ? "backups/" : "exports/") + id + ".yaml");
  for (const path of [home, dirname(file)])
    if (existsSync(path)) ownerOnly(path, true);
  return file;
}
const sealedName = (file: string) =>
  safe(dirname(file), basename(file, ".yaml") + ".sealed");

function readSealed(file: string) {
  check(
    statSync(file).size <= bundleBytes + sealOverhead,
    "Oversized sealed backup",
  );
  const data = readFileSync(file);
  return { data, digest: digest(data) };
}

function sealedSource(file: string) {
  const sealed = sealedName(file);
  if (!existsSync(sealed)) return;
  check(!existsSync(file), "Two backup files share this ID. Review both");
  ownerOnly(sealed, false);
  return sealed;
}

export const backupFile = (file: string) => sealedSource(file) ?? file;

const verificationPath = (id: string) =>
  "data/restore-verification/" + id + ".yaml";
// The recorded policy must allow everything that a restore does.
export function restorable(spec: Data, id: string) {
  const p = validatePolicy(spec.policies.governance);
  for (const action of [...reads, "handoff.export", "backup.restore"]) {
    const d = decideFromPolicy(p, spec.project, action, id);
    check(
      d.decision === "ALLOW" && spec.policyHash === d.policyHash,
      "Restore blocked by policy or profile drift",
    );
    // The live decision is made after restore. Its UUID has the same width.
    if (action === "backup.restore")
      checkRestoreIndex(spec.events, [
        "governance/decisions/" + d.id + ".yaml",
        verificationPath(d.id),
      ]);
  }
}

// Proves which file this is. The content stays unread and unverified.
function sealedProof(file: string, id: string) {
  const { data, digest } = readSealed(file);
  const { header } = readHeader(data);
  check(header.id === id, "Sealed backup carries a different ID");
  return {
    digest,
    bytes: data.length,
    createdAt: header.createdAt,
    recipient: header.recipient,
  };
}

export function receive(
  file: string,
  o: Data,
  snapshot: boolean,
  writing: boolean,
) {
  const sealed = snapshot ? sealedSource(file) : undefined;
  if (sealed) file = sealed;
  check(existsSync(file), "Unknown local bundle");
  check(
    sealed || o.identity === undefined,
    "This backup is not encrypted. Omit --identity",
  );
  ownerOnly(file, false);
  let value: Data, actual: string;
  let opened: { contentDigest: string; recipient: string } | undefined;
  if (sealed) {
    const identity = readIdentity(o.identity);
    const read = readSealed(file);
    const { header, content } = unseal(read.data, identity);
    value = compactBundle(content);
    actual = read.digest;
    check(
      header.id === o.id && header.createdAt === value.metadata?.createdAt,
      "Sealed backup header does not match its content",
    );
    opened = { contentDigest: digest(content), recipient: header.recipient };
  } else if (snapshot) {
    const read = loadBundle(file);
    value = read.value;
    actual = digest(read.data);
    check(
      read.compact || actual === digest(yaml(value)),
      "Noncanonical or changed bundle",
    );
  } else {
    value = load(file);
    actual = checksum(file);
    check(actual === digest(yaml(value)), "Noncanonical or changed bundle");
  }
  verify(value as Bundle, o.id, snapshot ? "Snapshot" : "Transfer", !!sealed);
  check(
    !writing || o.digest,
    "Supply --digest from the trusted creation receipt",
  );
  check(
    o.digest === undefined || o.digest === actual,
    "Pinned digest mismatch",
  );
  return {
    spec: value.spec,
    digest: actual,
    bytes: statSync(file).size,
    createdAt: value.metadata.createdAt,
    ...opened,
  };
}
function save(file: string, data: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  ownerOnly(dirname(file), true);
  const fd = openSync(file, "wx", 0o600);
  try {
    writeFileSync(fd, data, { flush: true });
  } catch (error) {
    // A full disk must not keep an unusable file under an immutable ID.
    unlinkSync(file);
    throw error;
  } finally {
    closeSync(fd);
  }
}

function capacity(folder: string, bytes: number) {
  if (!existsSync(folder)) return;
  const names = readdirSync(folder);
  check(names.length < 128, "Bundle directory full. Review local retention.");
  for (const name of names) {
    const member = statSync(safe(folder, name));
    check(member.isFile(), "Unknown storage layout");
    bytes += member.size;
  }
  check(
    bytes <= 128 * 1024 * 1024,
    "Bundle directory exceeds 128 MiB. Review local retention.",
  );
}

export function restore(root: string, o: Data, file: string, execute: boolean) {
  const start = performance.now();
  check(!readdirSync(root).length, "Restore requires a new empty target");
  const {
    spec,
    digest: pinHash,
    bytes,
    createdAt,
  } = receive(file, o, true, execute);
  const { policies: cfg, project, sequence, head } = spec;
  restorable(spec, o.id);
  const info = {
    project,
    id: o.id,
    digest: pinHash,
    sequence,
    head,
    bytes,
    createdAt,
    excludes,
  };
  if (!execute)
    return {
      ...info,
      status: "PREVIEW",
      required: "Empty target and trusted --digest",
      writes: [".squadron", "runbook"],
    };
  check(!readdirSync(root).length, "Destination changed. Replan.");
  const permit = beginImport(root, "backup", spec.events);
  mkdirSync(safe(root, "runbook"), { mode: 0o700 });
  // Install only known policy values. Unknown package files never reach the filesystem.
  for (const [key, path] of Object.entries(paths))
    save(safe(root, ".squadron/" + path), yaml(cfg[key]));
  pin(root);
  installExtension(root);
  const db = new Journal(root, true, false, undefined, permit);
  try {
    db.restore(spec.events);
    db.project();
    check(
      db.seq === sequence &&
        db.events.at(-1)?.spec.digest === head &&
        hash(policies(db)) === hash(cfg),
      "Restore reconciliation failed",
    );
    const d = enforce(db, "backup.restore", o.id);
    check(d.policyHash === spec.policyHash, "Policy changed during recovery");
    const recovered = {
      ...info,
      replayMs: Math.ceil(performance.now() - start),
      replayed: db.seq,
    };
    db.commit([
      audit(db, d),
      db.change(
        verificationPath(d.id),
        "Operation",
        "restore-" + d.id,
        {
          steps: [
            "Replayed and checked snapshot",
            "Reconcile workspace, evidence and stale approvals before resuming",
          ],
          ...recovered,
        },
        "SNAPSHOT_RESTORED",
      ),
    ]);
    return {
      ...recovered,
      status: "RESTORED",
      sequenceAfterReceipt: db.seq,
      custody: "QUARANTINED",
      next: "Restore source and verify artifacts separately. Writes stay refused until squadron recovery release is reviewed and confirmed.",
    };
  } finally {
    db.close();
  }
}

// Without the key only the file identity can be compared with its receipt.
function reviewUnopened(db: Journal, file: string, o: Data) {
  const proof = sealedProof(file, o.id);
  const receipt = db.records.get("data/backups/" + o.id + ".yaml");
  check(
    (o.digest === undefined || o.digest === proof.digest) &&
      (receipt ? receipt.spec.digest === proof.digest : o.digest),
    "Missing or mismatched creation receipt",
  );
  return {
    ...proof,
    id: o.id,
    status: "CONTENT_NOT_OPENED",
    signature: "UNVERIFIED",
    next: "Repeat with --identity FILE to verify the content.",
  };
}

export async function lifecycle(
  command: string,
  o: Data,
  root: string,
  home: string,
  config: string,
) {
  const execute = o.execute === true && !o.dry && !o["dry-run"];
  const isSnapshot = command.startsWith("backup ");
  const isReport = command === "data inventory" || command === "data retention";
  const limit = o.retentionDays ?? 30;
  const id = isReport ? "review" : o.id;
  check(isAbsolute(root) && root !== parse(root).root, "Use a scoped project");
  safe(parse(root).root, root);
  const sealing = command === "backup create" && o.encrypt === true;
  const file = isReport ? "" : location(root, home, id, isSnapshot);
  if (command === "backup restore") return restore(root, o, file, execute);
  const action = new Map([
    ["backup create", "backup.create"],
    ["backup verify", "data.read"],
    ["data inventory", "data.read"],
    ["data retention", "data.read"],
    ["export", "data.export"],
    ["import", "data.import"],
  ]).get(command);
  check(
    action,
    "Unsupported data operation. Deletion and external transfers are disabled",
  );
  const db = new Journal(root, false, !execute);
  let lease: ReturnType<Journal["lease"]> | undefined;
  try {
    function guard() {
      if (command === "backup create") {
        authorizeHistoryExport(db, id, sealing);
      } else {
        for (const name of reads) enforce(db, name, id);
        if (!isReport) enforce(db, "handoff.export", id);
      }
      if (isSnapshot) enforce(db, "backup.restore", id);
      if (execute && (isReport || command === "backup verify"))
        enforce(db, "report.write", id);
      return enforce(db, action!, id);
    }
    const d = guard();
    // Compare the whole projection before holding the writer. Its duration grows
    // with history and must not consume the lease.
    if (isReport) await caughtUp(db);
    else db.project();
    if (execute) lease = db.lease(randomUUID(), 30000);
    const cfg = retention(db);
    const recheck = () => {
      db.current();
      if (lease) db.heartbeat(lease);
      check(
        guard().policyHash === d.policyHash &&
          hash(retention(db)) === hash(cfg),
        "Policy changed. Replan.",
      );
    };
    const record = (group: string, details: Data, name = id) => {
      recheck();
      db.commit(
        [
          audit(db, d),
          db.change(
            "data/" + group + "/" + name + ".yaml",
            "Operation",
            "data-" + group + "-" + name,
            { steps: [command], ...details },
            "DATA_" + group.toUpperCase(),
          ),
        ],
        lease,
      );
    };
    check(
      !cfg.requireEncryption ||
        isReport ||
        sealing ||
        command === "backup verify",
      "Plaintext transfers are refused by requireEncryption",
    );
    if (isReport) {
      const report = inventory(db, limit);
      if (execute)
        record(
          command.endsWith("inventory") ? "inventory" : "retention",
          report,
          "current",
        );
      return { ...report, recorded: execute };
    }
    if (command === "backup verify" || command === "import") {
      const sealed = isSnapshot ? sealedSource(file) : undefined;
      if (sealed && o.identity === undefined) {
        const report = reviewUnopened(db, sealed, o);
        if (execute) record("verification", report);
        return { ...report, recorded: execute };
      }
      const { spec, ...proof } = receive(
        file,
        o,
        isSnapshot,
        execute && !isSnapshot,
      );
      if (isSnapshot) {
        check(
          spec.project === d.project &&
            db.events[spec.sequence - 1]?.spec.digest === spec.head,
          "Snapshot belongs to a different journal",
        );
        const receipt = db.records.get("data/backups/" + id + ".yaml");
        check(
          receipt?.spec.digest === proof.digest ||
            (!receipt && o.digest === proof.digest),
          "Missing or mismatched creation receipt",
        );
        check(
          hash(policies(db)) === hash(spec.policies) &&
            d.policyHash === spec.policyHash,
          "Policy drift requires review",
        );
        const report = {
          ...proof,
          id,
          sequence: spec.sequence,
          head: spec.head,
          eventsSinceSnapshot: db.seq - spec.sequence,
        };
        if (execute) record("verification", report);
        return {
          ...report,
          status: "VERIFIED",
          signature: "UNVERIFIED",
          recorded: execute,
        };
      }
      const prior = db.records.get("data/imports/" + id + ".yaml");
      check(
        !prior || prior.spec.digest === proof.digest,
        "Transfer ID conflict. Review and use a new ID",
      );
      if (execute && !prior) record("imports", { ...proof, selection: spec });
      return {
        id,
        ...proof,
        scope: spec.scope,
        pageCount: spec.pages.length,
        status: prior ? "UNCHANGED" : execute ? "IMPORTED" : "PREVIEW",
        classification: "PRIVATE",
        activation: false,
      };
    }
    const group = isSnapshot ? "backups" : "exports";
    check(
      !existsSync(file) &&
        !(isSnapshot && existsSync(sealedName(file))) &&
        !db.records.has("data/" + group + "/" + id + ".yaml"),
      "Use a fresh immutable bundle ID",
    );
    const reviewDays = days(cfg, isSnapshot ? "snapshots" : "exports", limit);
    const spec = isSnapshot
      ? {
          project: d.project,
          sequence: db.seq,
          head: db.events.at(-1)!.spec.digest,
          runtime: runtimePin(),
          policies: policies(db),
          policyHash: d.policyHash,
          events: db.events,
          reviewDays,
        }
      : {
          ...summary([...db.records.values()], o.scope ?? "summary"),
          reviewDays,
        };
    const kind = isSnapshot ? "Snapshot" : "Transfer";
    const value = bundle(id, kind, spec);
    verify(value, id, kind, sealing);
    if (lease) db.heartbeat(lease);
    const data = isSnapshot ? JSON.stringify(value) : yaml(value);
    check(
      Buffer.byteLength(data) <= (isSnapshot ? bundleBytes : transferBytes),
      isSnapshot
        ? "Snapshot exceeds 64 MiB. Archive and review history first"
        : "Bundle exceeds 16 MB. Use a smaller scoped export",
    );
    const recipient = sealing ? readRecipient(config) : undefined;
    const output = recipient
      ? seal(Buffer.from(data), recipient, value.metadata)
      : data;
    const bytes = Buffer.byteLength(output);
    capacity(dirname(file), bytes);
    const info = {
      id,
      kind,
      bytes,
      reviewDays,
      sequence: db.seq,
      head: db.events.at(-1)!.spec.digest,
      scope: isSnapshot ? "project metadata" : (o.scope ?? "summary"),
      classification: "PRIVATE",
      excludes,
      ...(recipient && {
        encryption: "X25519-HKDF-SHA256-AES-256-GCM",
        recipient: fingerprint(recipient),
        contentDigest: digest(data),
      }),
    };
    if (!execute) return { ...info, status: "PREVIEW" };
    recheck();
    check(
      !isSnapshot || hash(policies(db)) === hash(value.spec.policies),
      "Policy changed. Replan.",
    );
    save(recipient ? sealedName(file) : file, output);
    persistFolder(dirname(file));
    if (lease) db.heartbeat(lease);
    const proof = recipient
      ? sealedProof(sealedName(file), id)
      : receive(file, { id, digest: digest(data) }, isSnapshot, true);
    check(proof.digest === digest(output), "Stored backup changed");
    const result = {
      ...info,
      digest: proof.digest,
      createdAt: proof.createdAt,
    };
    record(group, result);
    return { ...result, status: "CREATED", sequenceAfterReceipt: db.seq };
  } finally {
    if (lease) db.release(lease);
    db.close();
  }
}
