import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import semver from "semver";
import { agents } from "../agents/index.js";
import { blueprints } from "../foundry/catalog.js";
import type { Data } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import * as plugins from "../plugins/registry.js";
import { check, digest, safe } from "../policies/files.js";
import * as skills from "../skills/registry.js";
import type { Journal } from "../storage/journal.js";
import { bounded, preview, receipts, roots, schema } from "./registry.js";
import { handle, type Pack, type PackageView } from "./sdk.js";

const validPack = schema<Pack>("pack");
export const pinPath = (p: Pick<PackageView, "id" | "kind">) =>
  "exchange/locks/" + digest(p.kind + ":" + p.id) + ".yaml";

function packs(db: Journal) {
  const dir = safe(db.root, ".squadron/exchange/packs");
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir).sort();
  check(names.length <= 32, "Pack catalog exceeds limit");
  return names.map((name) => {
    check(/^[a-z][a-z0-9-]{0,30}\.yaml$/.test(name), "Invalid pack filename");
    const { value, bytes } = bounded(safe(dir, name), 16384);
    check(
      validPack(value) &&
        value.id + ".yaml" === "local." + name &&
        semver.valid(value.version) === value.version,
      "Invalid local pack schema, version or filename",
    );
    return { ...value, digest: digest(bytes), size: bytes.length };
  });
}

function screen(path: string, names: string[]) {
  let size = 0;
  const issues = new Set<string>();
  for (const name of names) {
    const file = safe(path, name);
    const stat = statSync(file);
    check(stat.isFile() && stat.size <= 65536, "Unsafe asset or size");
    const text = readFileSync(file, "utf8");
    size += stat.size;
    if (
      /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]|ignore\s+(?:all\s+)?(?:prior|previous|system)\s+instructions|\beval\s*\(|<script|\b(?:curl|wget)\s+https?:\/\//i.test(
        text,
      )
    )
      issues.add(
        "Untrusted instructions or executable content require inspection",
      );
  }
  return { size, issues: [...issues] };
}

const base = {
  signature: "UNSIGNED",
  channel: "stable",
  pinned: false,
} as const;
export function catalog(db: Journal) {
  for (const action of [
    "inventory",
    "artifact.verify",
    "plugin.read",
    "skill.read",
  ])
    enforce(db, action, "exchange");
  const policy = skills.localPolicy(db);
  check(
    !policy.deny.has("*") && !policy.deny.has("skill.read"),
    "Skill read denied",
  );
  const configured = roots(),
    saved = receipts(db);
  const registries = configured.map((root) => {
    const prior = saved.find((s) => s.origin === root.origin);
    let status = "PENDING";
    try {
      const next = preview(db, root);
      if (
        prior &&
        prior.rootHash === next.rootHash &&
        prior.digest === next.digest &&
        prior.sequence === next.sequence &&
        plugins.hash(prior.targets) === plugins.hash(next.targets)
      )
        status = "CURRENT";
    } catch {
      status = "BLOCKED";
    }
    return {
      origin: root.origin,
      status,
      sequence: prior?.sequence ?? 0,
      expires: prior?.expires ?? null,
    };
  });
  for (const prior of saved)
    if (!configured.some((r) => r.origin === prior.origin))
      registries.push({
        origin: prior.origin,
        status: "REMOVED",
        sequence: prior.sequence,
        expires: prior.expires,
      });
  const rows: PackageView[] = [];
  function add(row: PackageView) {
    check(
      !rows.some((x) => handle(x) === handle(row)),
      "Package identity collision",
    );
    const namespace = row.id.split(".")[0];
    const owner =
      configured.find((r) => r.namespaces.includes(namespace)) ??
      saved.find((r) => r.namespaces.includes(namespace));
    if (owner && ["Plugin", "Skill"].includes(row.kind)) {
      const ledger = saved.find((r) => r.origin === owner.origin);
      const target = ledger?.targets.find((t) => handle(t) === handle(row));
      row.origin = owner.origin;
      row.signature = "NOT_VERIFIED";
      if (ledger?.revoked.includes(row.digest)) row.issues.push("REVOKED");
      if (
        registries.find((r) => r.origin === owner.origin)?.status !== "CURRENT"
      )
        row.issues.push("Missing or stale registry receipt");
      else if (
        !target ||
        target.digest !== row.digest ||
        target.size !== row.size
      )
        row.issues.push("Delegated target missing or integrity mismatch");
      else {
        row.signature = "VERIFIED_INDEX";
        row.channel = target.channel;
      }
    }
    if (row.issues.length)
      row.status = row.issues.includes("REVOKED") ? "REVOKED" : "BLOCKED";
    if (row.status === "REVOKED" && !row.issues.includes("REVOKED"))
      row.issues.push("REVOKED");
    const prior = db.records.get(pinPath(row))?.spec;
    row.pinned =
      !!prior &&
      prior.digest === row.digest &&
      prior.origin === row.origin &&
      prior.version === row.version &&
      prior.status === "PINNED";
    rows.push(row);
  }
  const pc = plugins.scan(db),
    listed = plugins.listing(db, pc);
  for (const p of pc.packages.values()) {
    const { metadata: m, spec: s } = p.manifest;
    const state = listed.plugins.find(
      (r) => r.id === m.id && r.version === m.version,
    )!;
    const scan = screen(p.path, plugins.names);
    add({
      ...base,
      kind: "Plugin",
      id: m.id,
      version: m.version,
      publisher: m.owner,
      origin: p.origin,
      digest: p.digest,
      license: m.license,
      size: scan.size,
      trust: state.trust,
      status: state.status,
      installed: p.installed,
      permissions: s.extensions.map((e) => e.capability),
      dependencies: s.dependencies.map((d) => "plugin:" + d.id + "@" + d.range),
      issues: [...state.issues, ...scan.issues],
    });
  }
  const sc = [...skills.inventory(db), ...skills.discoverExtras(db.root)];
  for (const p of sc) {
    const bundled = p.origin === "bundled";
    const scan = screen(p.path, ["skill.yaml", "SKILL.md"]);
    if (p.scripts)
      scan.issues.push("Additional assets require isolation and review");
    if (!bundled && /^(squadron|vectorplane)\./.test(p.id))
      scan.issues.push("Reserved namespace");
    if (policy.exclude.has(p.id)) scan.issues.push("Excluded by skill policy");
    if (skills.revoked(db, p.id, p.version) === "REVOKED")
      scan.issues.push("REVOKED");
    add({
      ...base,
      kind: "Skill",
      id: p.id,
      version: p.version,
      publisher: bundled ? "squadron" : p.id.split(".")[0],
      origin: p.origin,
      digest: p.digest,
      license: bundled ? p.metadata.license : "UNVERIFIED",
      size: scan.size,
      trust: bundled ? "PINNED" : "UNVERIFIED",
      status: p.state,
      installed: bundled,
      permissions: p.spec.capabilities.requestedPermissions.map(
        (d: Data) => d.resource + "." + d.action,
      ),
      dependencies: p.spec.dependencies.map(
        (d: Data) => "skill:" + d.id + "@" + d.range,
      ),
      issues: scan.issues,
    });
  }
  for (const p of packs(db))
    add({
      ...base,
      kind: "Pack",
      id: p.id,
      version: p.version,
      publisher: "local",
      origin: "local",
      digest: p.digest,
      size: p.size,
      license: p.license,
      trust: "UNVERIFIED",
      status: "DECLARATIVE",
      installed: false,
      permissions: [],
      dependencies: p.members,
      issues: [],
    });
  const metadata = {
    ...base,
    origin: "bundled",
    publisher: "squadron",
    size: 0,
    license: "UNVERIFIED",
    trust: "METADATA_ONLY",
    installed: false,
    permissions: [],
    dependencies: [],
    issues: [],
  };
  for (const b of blueprints())
    add({
      ...metadata,
      kind: "Blueprint",
      id: b.id,
      version: b.version,
      digest: plugins.hash(b),
      status: b.deprecated ? "DEPRECATED" : "METADATA_ONLY",
    });
  for (const a of agents())
    add({
      ...metadata,
      kind: "Specialist",
      id: a.id,
      version: "unversioned",
      digest: plugins.hash(a),
      status: "METADATA_ONLY",
    });
  const rejected =
    listed.rejected.length +
    listed.plugins.filter((r) => r.status === "MISSING").length;
  return { pc, sc, policy, rows, registries, rejected };
}
export type Catalog = ReturnType<typeof catalog>;

export function exchangeView(db: Journal) {
  const c = catalog(db);
  return {
    status:
      c.rejected ||
      c.registries.some((r) => r.status !== "CURRENT") ||
      c.rows.some((p) => p.issues.length)
        ? "DEGRADED"
        : "LOCAL",
    packages: c.rows,
    registries: c.registries,
    rejected: c.rejected,
    network: false,
  };
}
