import { enforce } from "../governance/index.js";
import { installations, harnesses } from "../hosts/discovery.js";
import { authorizeHistoryExport } from "../backup/inventory.js";
import {
  collect,
  projections,
  installExtension,
  preflightExtension,
} from "../intelligence/registry.js";
import * as fs from "node:fs";
import { join } from "node:path";
import { atomic, check, safe, pkg, digest } from "../policies/files.js";
import {
  bundleBytes,
  entry,
  valid,
  load,
  yaml,
  type Entry,
} from "../domain/record.js";
import {
  files,
  layout,
  Journal,
  replayImported,
  type Change,
} from "../storage/journal.js";
import { hideFromGit } from "../storage/private-folder.js";
import { admitWriter, beginImport } from "../storage/quarantine.js";
import { trace } from "../specs/index.js";
import { discover } from "../discovery/index.js";
import { versionControl } from "../config/version-control.js";
export const snapshot = "discovery/inventory.yaml";
export function pin(root: string) {
  layout(root);
  for (const [src, dst] of [
    ["SQUADRON.md", ".squadron/SQUADRON.md"],
    ["schemas/record.schema.json", "runbook/schemas/record.schema.json"],
  ]) {
    const file = safe(root, dst);
    if (!fs.existsSync(file))
      fs.copyFileSync(join(pkg, src), file, fs.constants.COPYFILE_EXCL);
  }
}
export function init(
  root: string,
  dry: boolean,
  reviewed?: { fingerprint: string; revision: string },
) {
  const b = safe(root, "runbook");
  check(
    !fs.existsSync(safe(root, ".squadron")),
    "Existing .squadron preserved. Use runbook validate or restore",
  );
  check(
    !fs.existsSync(b),
    "Existing runbook preserved. Use restore for a journal",
  );
  const project = "project-" + digest(root).slice(0, 12);
  const changes: Change[] = [];
  const add = (path: string, kind: string, id: string, spec: object) =>
    changes.push({ path: path + ".yaml", record: entry(kind, id, spec) });
  add("manifest", "Manifest", "manifest", {
    project,
    scope: "local-only",
    protocol: "3.0.0",
  });
  add("governance/constitution", "Constitution", "constitution", {
    principles: ["independent evidence"],
    constraints: ["preserve existing instructions"],
    security: "offline by default",
    testing: "sibling HTTP only",
  });
  add("governance/policies", "Policy", "policies", {
    residency: "local",
    external: false,
  });
  add("runtime/providers", "Provider", "providers", {
    adapter: "node",
    status: "LOCAL_ONLY",
  });
  add("runtime/capabilities", "Capability", "capabilities", {
    status: "UNKNOWN",
  });
  add("operations/recovery", "Operation", "recovery", {
    steps: [
      "Stop scheduling",
      "Validate journal and fingerprint",
      "Resolve unknown effects",
      "Resume safe work",
    ],
  });
  add("quality/coverage", "Coverage", "coverage", {
    covered: [],
    gaps: ["independent verification"],
  });
  add("runtime/hosts", "HostRecord", "host-inventory", {
    category: "inventory",
    status: "RECORDED",
    installations: installations(root),
  });
  add("harnesses/index", "HostRecord", "harness-inventory", {
    category: "harnesses",
    status: "RECORDED",
    harnesses: harnesses(root),
  });
  const observation = discover(root);
  const { revision, fingerprint } = observation;
  check(
    !reviewed ||
      (reviewed.revision === revision && reviewed.fingerprint === fingerprint),
    "Inventory changed. Preview again.",
  );
  const initial = collect(root, new Map(), observation);
  changes.push(...projections(root, new Map(), initial));
  trace(changes.map((c) => c.record));
  check(
    changes.every(
      (c) => Buffer.byteLength(yaml({ spec: { record: c.record } })) < 15990000,
    ),
    "Inventory too large. Narrow project first",
  );
  let protection;
  if (!dry) {
    admitWriter(root);
    fs.mkdirSync(safe(root, ".squadron"), { mode: 0o700 });
    hideFromGit(root, true);
    pin(root);
    installExtension(root);
    const db = new Journal(root, true);
    try {
      check(!db.seq, "Already initialized");
      db.commit(changes);
      db.project();
      protection = versionControl(db);
    } finally {
      db.close();
    }
  }
  return {
    dry,
    fingerprint,
    revision,
    project,
    technology: initial.stack.coverage,
    classification: observation.classification,
    coverage: observation.coverage,
    gate: observation.gate,
    paths: changes.map((c) => c.path),
    ...(protection && { versionControl: protection }),
  };
}
export function reconcile(root: string, imported?: Entry) {
  const book = safe(root, "runbook");
  const events: Entry[] = imported
    ? imported.spec.events
    : files(safe(book, "events")).map((p) =>
        valid(load(safe(book, "events/" + p))),
      );
  const records = replayImported(events, "restore");
  check(records.get("manifest.yaml")?.kind === "Manifest", "Missing manifest");
  trace([...records.values()]);
  if (imported) {
    check(
      !fs.existsSync(book) && !fs.existsSync(safe(root, ".squadron")),
      "Use clean destination",
    );
    check(
      imported.kind === "Handoff" &&
        imported.spec.digest === digest(JSON.stringify(events)) &&
        imported.spec.sequence === events.length,
      "Invalid bundle integrity",
    );
  }
  // Reject incompatible extension files before any local state exists.
  preflightExtension(root);
  const permit = beginImport(root, imported ? "handoff" : "runbook", events);
  pin(root);
  // Install before the events commit, so a recorded import is never partial.
  installExtension(root);
  const db = new Journal(root, true, false, undefined, permit);
  try {
    check(!db.seq, "Import already recorded. Review squadron recovery release");
    db.restore(events);
    return {
      sequence: events.length,
      custody: "QUARANTINED",
      versionControl: versionControl(db),
      next: "Validate and check the workspace. Writes stay refused until squadron recovery release is reviewed and confirmed.",
    };
  } finally {
    db.close();
  }
}
export function bundle(db: Journal, name: string) {
  authorizeHistoryExport(db, name);
  const file = safe(db.root, ".squadron/" + name + ".yaml");
  check(!fs.existsSync(file), "Choose a fresh export ID");
  const record = entry("Handoff", name, {
    events: db.events,
    sequence: db.seq,
    digest: digest(JSON.stringify(db.events)),
    next: "verify journal and repository revision before resume",
  });
  const data = JSON.stringify(record);
  check(
    Buffer.byteLength(data) <= bundleBytes,
    "Handoff exceeds 64 MiB. Archive and review history first",
  );
  authorizeHistoryExport(db, name);
  atomic(file, data);
  return { file, sequence: db.seq, digest: record.spec.digest };
}
export function append(db: Journal, record: Entry) {
  const allowed = [
    "Spec",
    "ADR",
    "Change",
    "Catalog",
    "Architecture",
    "Contract",
    "Knowledge",
    "Finding",
    "Page",
    "Publication",
    "Operation",
    "Plan",
    "Milestone",
    "Coverage",
    "Constitution",
    "Baseline",
  ];
  check(
    allowed.includes(record.kind),
    "Use the dedicated command for this kind",
  );
  const old = [...db.records.entries()].find(
    ([, r]) => r.metadata.id === record.metadata.id,
  );
  check(
    !old ||
      !["ADR", "Spec", "Change", "Finding", "Milestone"].includes(record.kind),
    "Create a new ID with a Change record or supersedes link",
  );
  enforce(db, "report.write", "runbook-records");
  const path = "records/" + record.metadata.id + ".yaml";
  check(
    !old || old[0] === path,
    "Use the owning service to change managed records",
  );
  const records = new Map(db.records);
  records.set(path, record);
  trace([...records.values()]);
  db.commit([{ path, record }]);
  return { path, sequence: db.seq };
}
