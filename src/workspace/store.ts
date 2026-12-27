import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Ajv } from "ajv";
import type { Data, Entry } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import { schedule } from "../graph/index.js";
import { check, digest, pkg, safe } from "../policies/files.js";
import { Journal, layout, replay } from "../storage/journal.js";

export interface Member {
  id: string;
  project: string;
}
export interface Group {
  workspace: string;
  projects: Member[];
  links: { provider: string; consumer: string; proof: string }[];
}
export interface Binding {
  project: string;
  root: string;
  identity: string;
  genesis: string;
}
export interface Registry {
  version: 1;
  steps: string[];
  active: string | null;
  groups: Group[];
  bindings: Binding[];
}
export const registryPath = "workspace/registry.yaml";
const schema = new Ajv({ strict: true }).compile(
  JSON.parse(readFileSync(pkg + "schemas/workspace.schema.json", "utf8")),
);
export const hash = (data: unknown) => digest(JSON.stringify(data));
export function slug(value: unknown) {
  check(
    typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value),
    "Use a lowercase workspace, project or mission alias up to 32 characters",
  );
  return value;
}
export function contains(root: string, path: string) {
  const r = relative(root, path);
  return !isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep);
}
function canonical(path: string) {
  check(
    isAbsolute(path) && resolve(path) === path && parse(path).root !== path,
    "Invalid federation root",
  );
  return safe(parse(path).root, path);
}
function identity(root: string) {
  const s = statSync(canonical(root), { bigint: true });
  check(s.isDirectory(), "Invalid project root");
  return String(s.dev) + ":" + String(s.ino);
}
export function order(g: Group) {
  const ids = new Set(g.projects.map((p) => p.id));
  for (const e of g.links)
    check(ids.has(e.provider) && ids.has(e.consumer), "Orphan contract link");
  check(
    new Set(g.links.map(hash)).size === g.links.length,
    "Duplicate contract link",
  );
  return schedule({
    parallel: 1,
    tasks: g.projects.map((p) => ({
      id: p.id,
      action: "digest",
      acceptance:
        "Inspect project journal and verify recorded contract digests",
      writes: [],
      depends: [
        ...new Set(
          g.links.filter((l) => l.consumer === p.id).map((l) => l.provider),
        ),
      ],
    })),
  });
}
export function descriptor(x: Data): Group {
  check(
    x?.kind === "WorkspaceDescriptor" &&
      schema(x) &&
      hash(x.group) === x.digest,
    "Invalid or modified workspace descriptor",
  );
  order(x.group);
  check(
    x.group.projects.length > 0 &&
      new Set(x.group.projects.map((p: Member) => p.project)).size ===
        x.group.projects.length,
    "Missing or duplicated project",
  );
  return x.group;
}
export function validate(reg: Registry, home: string) {
  check(
    schema(reg) && reg.version === 1 && Array.isArray(reg.groups),
    "Invalid federation registry or capacity exceeded",
  );
  const members = reg.groups.flatMap((g) => g.projects);
  const unique = (v: string[]) => new Set(v).size === v.length;
  check(
    unique(reg.groups.map((g) => g.workspace)) &&
      unique(members.map((m) => m.project)) &&
      unique(reg.bindings.map((b) => b.project)) &&
      unique(reg.bindings.map((b) => b.identity)),
    "Duplicate workspace or project identity",
  );
  for (const g of reg.groups) order(g);
  for (const b of reg.bindings) {
    check(
      members.some((m) => m.project === b.project),
      "Orphan project binding",
    );
    check(
      isAbsolute(b.root) &&
        resolve(b.root) === b.root &&
        parse(b.root).root !== b.root,
      "Invalid binding path",
    );
    for (const path of [
      home,
      ...reg.bindings.filter((a) => a !== b).map((a) => a.root),
    ])
      check(
        !contains(b.root, path) && !contains(path, b.root),
        "Overlapping project or data roots",
      );
  }
  check(
    reg.active === null || reg.bindings.some((b) => b.project === reg.active),
    "Invalid active project",
  );
}

// Open existing journals without running DDL, acquiring project leases or repairing projections.
function snapshot(root: string) {
  const file = safe(canonical(root), ".squadron/state.sqlite");
  for (const suffix of ["-wal", "-shm", "-journal"])
    check(
      !existsSync(safe(root, file + suffix)),
      "Project journal needs reconciliation",
    );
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
    const events: Entry[] = db
      .prepare("SELECT body FROM events ORDER BY seq")
      .all()
      .map((r) => JSON.parse(String(r.body)));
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
export function project(root: string, expected?: Binding, exporting = false) {
  const key = identity(root);
  check(!expected || expected.identity === key, "Project root changed");
  const { records, seq, head, genesis } = snapshot(root);
  const manifest = records.get("manifest.yaml");
  check(
    manifest?.kind === "Manifest" &&
      /^project-[a-f0-9]{12}$/.test(manifest.spec.project),
    "Initialize the project first",
  );
  const binding: Binding = {
    root,
    identity: key,
    project: manifest.spec.project,
    genesis,
  };
  check(
    !expected ||
      (expected.project === binding.project && expected.genesis === genesis),
    "Project identity changed",
  );
  const source = { records, root };
  const decision = enforce(source, "workspace.read", "portfolio");
  enforce(source, "mission.inspect", "portfolio");
  enforce(source, "inventory", "portfolio");
  enforce(source, "harness.read", "portfolio");
  enforce(source, "conformance.read", "portfolio");
  if (exporting) enforce(source, "handoff.export", "workspace-descriptor");
  const list = [...records.values()];
  const contracts = list
    .filter((r) => r.kind === "Contract")
    .map((r) => ({
      id: r.metadata.id,
      proof: hash([
        r.metadata.id,
        r.spec.name,
        r.spec.version,
        r.spec.operations,
      ]),
    }));
  const inv = records.get("discovery/inventory.yaml")?.spec;
  const stack = records.get("discovery/technology-stack.yaml")?.spec.items;
  const harnesses = records.get("harnesses/index.yaml")?.spec.harnesses;
  const application = Array.isArray(harnesses)
    ? harnesses.find((h) => h?.id === "application")?.status
    : null;
  const attempts = list
    .filter((r) => r.kind === "Budget")
    .flatMap((r) => Object.values<Data>(r.spec.attempts));
  const info = {
    sequence: seq,
    head,
    policyHash: decision.policyHash,
    revision: /^[a-f0-9]{40,64}$/.test(inv?.revision)
      ? inv?.revision
      : "UNKNOWN",
    products: Array.isArray(inv?.products) ? inv.products.length : null,
    lifecycle: ["MONOREPO", "GREENFIELD", "BROWNFIELD", "MIGRATION"].includes(
      inv?.classification,
    )
      ? inv?.classification
      : "UNKNOWN",
    technologies: Array.isArray(stack) ? stack.length : null,
    budgetedAttempts: attempts.length,
    reservations: attempts.filter((a) => a?.status === "RESERVED").length,
    missions: list.filter((r) => r.kind === "Mission").length,
    checkpoints: list.filter((r) => r.kind === "Checkpoint").length,
    evidence: list.filter((r) => r.kind === "Evidence").length,
    applicationHarness: [
      "TEMPLATE_MATCH",
      "REVIEW_REQUIRED",
      "NOT_FOUND",
      "BLOCKED",
    ].includes(application)
      ? application
      : "UNKNOWN",
  };
  return { binding, info, contracts, decision: decision.id };
}
export function open(home: string) {
  const root = safe(canonical(home), "federation");
  const dir = statSync(root, { throwIfNoEntry: false });
  if (dir)
    check(
      dir.isDirectory() &&
        (process.platform === "win32" ||
          (!(dir.mode & 0o077) && dir.uid === process.getuid?.())),
      "Federation requires a private user directory",
    );
  const existing = existsSync(safe(root, ".squadron/state.sqlite"));
  check(
    existing || !existsSync(safe(root, "runbook/index.yaml")),
    "Federation journal missing. Recover the private data directory before continuing",
  );
  const snap = existing
    ? snapshot(root)
    : { records: new Map<string, Entry>(), seq: 0 };
  const reg: Registry = (snap.records.get(registryPath)?.spec as
    Registry | undefined) ?? {
    version: 1,
    steps: ["Register scoped project references"],
    active: null,
    groups: [],
    bindings: [],
  };
  check(
    !snap.seq || snap.records.get(registryPath)?.kind === "Operation",
    "Registry missing from federation journal",
  );
  validate(reg, home);
  return { root, reg, ...snap };
}
export function writer<T>(
  state: ReturnType<typeof open>,
  fn: (
    write: (path: string, id: string, spec: Data, event: string) => void,
  ) => T,
) {
  const { root, seq } = state;
  mkdirSync(canonical(root), { recursive: true, mode: 0o700 });
  layout(root);
  const db = new Journal(root, true);
  try {
    const lease = db.lease(randomUUID(), 30000);
    try {
      check(db.seq === seq, "Registry changed. Review again");
      if (seq) db.project(true);
      return fn((path, id, spec, event) =>
        db.commit([db.change(path, "Operation", id, spec, event)], lease),
      );
    } finally {
      db.release(lease);
    }
  } finally {
    db.db.close();
  }
}
