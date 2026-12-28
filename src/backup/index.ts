import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, parse, relative, sep } from "node:path";
import { type Data, load, loadJson, yaml } from "../domain/record.js";
import {
  audit,
  decideFromPolicy,
  enforce,
  validatePolicy,
} from "../governance/index.js";
import { installExtension } from "../intelligence/registry.js";
import { check, digest, safe } from "../policies/files.js";
import { pin } from "../runbook/index.js";
import { checksum, Journal } from "../storage/journal.js";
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
];
const transferBytes = 16000000;
// Matches the journal size that offline inspection and the portfolio accept.
const snapshotBytes = 64 * 1024 * 1024;
type Bundle = ReturnType<typeof bundle>;
const inside = (parent: string, path: string) => {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};

function ownerOnly(path: string, dir: boolean) {
  const stat = statSync(path);
  check(
    (dir ? stat.isDirectory() : stat.isFile()) &&
      process.getuid &&
      stat.uid === process.getuid() &&
      !(stat.mode & 0o077),
    "Private owner-only storage required",
  );
}
function location(root: string, home: string, id: string, snapshot: boolean) {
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
function receive(file: string, o: Data, snapshot: boolean, writing: boolean) {
  check(existsSync(file), "Unknown local bundle");
  ownerOnly(file, false);
  let value: Data, actual: string;
  if (snapshot) {
    check(statSync(file).size <= snapshotBytes, "Oversized snapshot");
    const data = readFileSync(file);
    actual = digest(data);
    // Snapshots created before the compact encoding remain readable.
    const compact = data[0] === 0x7b;
    value = compact ? loadJson(data.toString("utf8")) : load(file);
    check(
      actual === digest(compact ? JSON.stringify(value) : yaml(value)),
      "Noncanonical or changed bundle",
    );
  } else {
    value = load(file);
    actual = checksum(file);
    check(actual === digest(yaml(value)), "Noncanonical or changed bundle");
  }
  verify(value as Bundle, o.id, snapshot ? "Snapshot" : "Transfer");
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
  };
}
function save(file: string, data: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  ownerOnly(dirname(file), true);
  writeFileSync(file, data, { flag: "wx", mode: 0o600, flush: true });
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

function restore(root: string, o: Data, file: string, execute: boolean) {
  const start = performance.now();
  check(!readdirSync(root).length, "Restore requires a new empty target");
  const {
    spec,
    digest: pinHash,
    bytes,
    createdAt,
  } = receive(file, o, true, execute);
  const { policies: cfg, project, sequence, head } = spec;
  const p = validatePolicy(cfg.governance);
  for (const action of [...reads, "handoff.export", "backup.restore"]) {
    const d = decideFromPolicy(p, project, action, o.id);
    check(
      d.decision === "ALLOW" && spec.policyHash === d.policyHash,
      "Restore blocked by policy or profile drift",
    );
  }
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
  for (const name of [".squadron", "runbook"])
    mkdirSync(safe(root, name), { mode: 0o700 });
  // Install only known policy values. Unknown package files never reach the filesystem.
  for (const [key, path] of Object.entries(paths))
    save(safe(root, ".squadron/" + path), yaml(cfg[key]));
  pin(root);
  installExtension(root);
  const db = new Journal(root, true);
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
        "data/restore-verification/" + d.id + ".yaml",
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
      next: "Restore source and verify artifacts separately. Reconcile scope and review pending effects before resuming.",
    };
  } finally {
    db.close();
  }
}

export async function lifecycle(
  command: string,
  o: Data,
  root: string,
  home: string,
) {
  const execute = o.execute === true && !o.dry && !o["dry-run"];
  const isSnapshot = command.startsWith("backup ");
  const isReport = command === "data inventory" || command === "data retention";
  const limit = o.retentionDays ?? 30;
  const id = isReport ? "review" : o.id;
  check(isAbsolute(root) && root !== parse(root).root, "Use a scoped project");
  safe(parse(root).root, root);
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
      if (command === "backup create") authorizeHistoryExport(db, id);
      else {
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
    db.project();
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
      !cfg.requireEncryption || (isReport && !execute),
      "Storage encryption required by policy but unavailable",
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
    verify(value, id, kind);
    if (lease) db.heartbeat(lease);
    const data = isSnapshot ? JSON.stringify(value) : yaml(value);
    const bytes = Buffer.byteLength(data);
    check(
      bytes <= (isSnapshot ? snapshotBytes : transferBytes),
      isSnapshot
        ? "Snapshot exceeds 64 MiB. Archive and review history first"
        : "Bundle exceeds 16 MB. Use a smaller scoped export",
    );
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
    };
    if (!execute) return { ...info, status: "PREVIEW" };
    recheck();
    check(
      !isSnapshot || hash(policies(db)) === hash(value.spec.policies),
      "Policy changed. Replan.",
    );
    save(file, data);
    if (lease) db.heartbeat(lease);
    const proof = receive(file, { id, digest: digest(data) }, isSnapshot, true);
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
