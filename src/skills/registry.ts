import { Ajv } from "ajv";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename } from "node:path";
import { parseDocument } from "yaml";
import semver from "semver";
import { load, type Data } from "../domain/record.js";
import { safe, check, digest, pkg } from "../policies/files.js";
import { decide } from "../governance/index.js";
import type { ProjectView } from "../domain/journal.js";
import { gitAvailable, type GitRules } from "./git.js";
import { reviewedCatalog } from "./pin.js";

const ajv = new Ajv({ strict: true });
const schema = (name: string) =>
  ajv.compile(
    JSON.parse(
      readFileSync(safe(pkg, "schemas/" + name + ".schema.json"), "utf8"),
    ),
  );
const manifest = schema("skill"),
  policySchema = schema("skill-policy"),
  lockSchema = schema("skill-lock");
const raw = readFileSync(safe(pkg, "config/skills/catalog.json"));
check(
  digest(raw) === reviewedCatalog,
  "Skill catalog altered. Reconcile reviewed version.",
);
const bundled: { id: string; path: string; digest: string }[] = JSON.parse(
  raw.toString(),
);
check(
  bundled.length === new Set(bundled.map((x) => x.id)).size,
  "Duplicate bundled skill ID",
);
const key = (v: string) =>
  /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(v) && v.length <= 80;
export interface Package {
  id: string;
  version: string;
  digest: string;
  origin: "bundled" | "external";
  path: string;
  metadata: Data;
  spec: Data;
  state: string;
  scripts: boolean;
  bytes: number;
}
function readText(path: string) {
  const f = statSync(path);
  check(
    f.isFile() && f.size > 0 && f.size <= 65536,
    "Skill file type or size rejected",
  );
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    readFileSync(path),
  );
}
function inspectFiles(dir: string) {
  const files: string[] = [];
  function walk(prefix: string, depth: number) {
    check(depth < 5, "Package nesting limit");
    const children = readdirSync(safe(dir, prefix), { withFileTypes: true });
    check(children.length <= 64, "Package directory exceeds limit");
    for (const file of children) {
      check(
        files.length < 128 &&
          /^[a-zA-Z0-9][\w.-]{0,96}$/.test(file.name) &&
          !/(?:passwd|secret|private|credential|token|node_modules|\.key$|\.pem$)/i.test(
            file.name,
          ),
        "Restricted package path",
      );
      const p = prefix + file.name;
      safe(dir, p);
      if (file.isDirectory()) walk(p + "/", depth + 1);
      else files.push(p);
    }
  }
  walk("", 0);
  return files.sort();
}
export function readPackage(
  dir: string,
  record?: (typeof bundled)[number],
): Package {
  const origin = record ? "bundled" : "external";
  check(statSync(dir).isDirectory(), "Expected skill directory");
  const files = record ? ["SKILL.md", "skill.yaml"] : inspectFiles(dir);
  const instructions = readText(safe(dir, "SKILL.md"));
  const head = instructions.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/);
  check(head && head[2].trim(), "Missing frontmatter or skill instructions");
  const doc = parseDocument(head[1], {
    uniqueKeys: true,
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
  });
  check(
    !doc.warnings.length && !doc.errors.length,
    "Invalid skill frontmatter",
  );
  const fields = doc.toJS({ maxAliasCount: 0 });
  const path = safe(dir, "skill.yaml");
  readText(path);
  const body: Data = load(path);
  check(
    manifest(body),
    "Invalid skill manifest " + ajv.errorsText(manifest.errors),
  );
  const { metadata: m, spec: s } = body;
  check(
    m.name === basename(dir) &&
      m.id === m.namespace + "." + m.name &&
      key(m.id) &&
      !m.name.includes("--") &&
      !m.name.endsWith("-") &&
      m.name === fields?.name &&
      m.description === fields.description &&
      semver.valid(m.version) === m.version,
    "Skill ID, version, folder or frontmatter mismatch",
  );
  for (const dep of [
    ...s.dependencies,
    ...s.conflicts,
    ...s.applicability.technologies,
  ])
    check(
      dep.range.trim() && semver.validRange(dep.range),
      "Invalid dependency range",
    );
  for (const ref of s.resources.references)
    check(
      ref === "SQUADRON.md" || files.includes(ref),
      "Unknown skill resource",
    );
  const data = files
    .map((f) => f + "\0" + readText(safe(dir, f)) + "\0")
    .join("");
  const hash = digest(data);
  check(Buffer.byteLength(data) <= 524288, "Package exceeds 512 KiB");
  check(
    !record || (record.id === m.id && hash === record.digest),
    "Bundled skill digest mismatch",
  );
  return {
    id: m.id,
    version: m.version,
    digest: hash,
    origin,
    path: dir,
    metadata: m,
    spec: s,
    state: record ? m.status : "QUARANTINED",
    scripts: files.some((f) => !["SKILL.md", "skill.yaml"].includes(f)),
    bytes: Buffer.byteLength(instructions),
  };
}
export function external(root: string, path: string) {
  check(
    typeof path === "string" &&
      /^(?:\.squadron\/skills\/)?[a-zA-Z0-9][a-zA-Z0-9_.\/-]{0,179}$/.test(
        path,
      ) &&
      !path.includes("..") &&
      !/(?:secret|private|credential|token|node_modules|runbook)/i.test(path),
    "Use a reviewed relative skill directory",
  );
  return readPackage(safe(root, path));
}
export function discoverExtras(root: string) {
  const dir = safe(root, ".squadron/skills");
  const list: Package[] = [];
  if (!existsSync(dir)) return list;
  const folders = readdirSync(dir);
  check(folders.length <= 48, "Too many project skill folders");
  for (const name of folders) {
    const folder = safe(dir, name);
    check(statSync(folder).isDirectory(), "Project skill folder required");
    const names = existsSync(safe(folder, "skill.yaml"))
      ? [""]
      : readdirSync(folder);
    check(names.length <= 48, "Too many scoped skills");
    for (const child of names) {
      check(list.length < 64, "Project skill limit exceeded");
      list.push(
        external(root, ".squadron/skills/" + name + (child ? "/" + child : "")),
      );
    }
  }
  return list;
}
export function revoked(db: ProjectView, id: string, version: string) {
  return db.records.get(
    "skills/changes/state-" + digest(id + "@" + version) + ".yaml",
  )?.spec.status;
}
const parsed = new Map<string, Package>();
export function inventory(db: ProjectView) {
  const entries = bundled.map((b) => {
    const dir = safe(pkg, b.path);
    const cached = parsed.get(b.digest);
    if (cached) {
      check(
        digest(
          "SKILL.md\0" +
            readText(safe(dir, "SKILL.md")) +
            "\0skill.yaml\0" +
            readText(safe(dir, "skill.yaml")) +
            "\0",
        ) === b.digest,
        "Bundled skill changed",
      );
      return structuredClone(cached);
    }
    const entry = readPackage(dir, b);
    parsed.set(b.digest, structuredClone(entry));
    return entry;
  });
  for (const e of entries) e.state = revoked(db, e.id, e.version) ?? e.state;
  return entries;
}
export function view(p: Package) {
  return {
    id: p.id,
    version: p.version,
    digest: p.digest,
    origin: p.origin,
    status: p.state,
    mode: p.spec.capabilities.executionMode,
    grade: p.spec.applicability.minimumGrade,
    roles: p.spec.applicability.roles,
    intents: p.spec.applicability.intents,
    license: p.origin === "bundled" ? p.metadata.license : "UNVERIFIED",
    signature: "NOT_VERIFIED",
    scripts: p.scripts,
  };
}
export function dependencies(candidates: Package[], requested: string[]) {
  const selected = new Map<string, Package>(),
    visiting = new Set<string>(),
    ordered: Package[] = [];
  check(
    new Set(candidates.map((e) => e.id)).size === candidates.length,
    "Namespace collision. Select one version per ID",
  );
  function visit(id: string, range: string) {
    check(!visiting.has(id), "Skill dependency cycle");
    const entry = candidates.find((p) => p.id === id);
    check(
      entry &&
        semver.satisfies(entry.version, range, { includePrerelease: true }),
      "Missing or incompatible skill dependency",
    );
    if (selected.has(id)) return;
    visiting.add(id);
    for (const child of entry.spec.dependencies) visit(child.id, child.range);
    visiting.delete(id);
    selected.set(id, entry);
    ordered.push(entry);
  }
  for (const name of requested) visit(name, "*");
  for (const p of ordered)
    for (const dep of p.spec.conflicts) {
      const other = selected.get(dep.id);
      check(
        !other || !semver.satisfies(other.version, dep.range),
        "Conflicting skills",
      );
    }
  return ordered;
}
export function localPolicy(db: ProjectView, o: Data = {}) {
  const path = safe(db.root, ".squadron/policies/skills.yaml");
  const cfg: Data = load(
    existsSync(path) ? path : safe(pkg, "config/skills/defaults.yaml"),
  );
  check(
    policySchema(cfg),
    "Invalid skill policy. Grants, unknown fields and weakened limits are forbidden",
  );
  const git: GitRules = {
    maxSubject: cfg.git.maxSubject,
    signoff: cfg.git.requireSignoff,
    attributionConflict: cfg.git.requiredAttributionConflict,
    scopes: cfg.git.scopes.length ? cfg.git.scopes : null,
    types: cfg.git.types.length ? cfg.git.types : null,
  };
  const deny = new Set<string>(),
    exclude = new Set<string>(),
    mandatory = new Set<string>();
  let budget = 16384;
  const context: Data = {
    component: o.component,
    mission: o.mission,
    task: o.task,
    specialist: "discovery",
  };
  for (const rule of cfg.overlays) {
    if (
      rule.target !== "*" &&
      context[rule.scope] &&
      context[rule.scope] !== rule.target
    )
      continue;
    for (const k of rule.deny) deny.add(k);
    for (const k of rule.exclude) exclude.add(k);
    for (const k of rule.mandatory) mandatory.add(k);
    budget = Math.min(rule.contextBytes, budget);
  }
  const base = decide(db, "skill.read", "project");
  return {
    git,
    deny,
    exclude,
    mandatory,
    budget,
    hash: digest(JSON.stringify([base.policyHash, cfg])),
  };
}
export function resolve(
  db: ProjectView,
  intent: string,
  options: Data = {},
  entries = inventory(db),
): Data {
  const policy = localPolicy(db, options);
  const eligible = entries
    .filter((e) =>
      options.id
        ? e.id === options.id
        : e.spec.applicability.intents.includes(intent),
    )
    .sort((a, b) => a.bytes - b.bytes || a.id.localeCompare(b.id));
  check(eligible.length, "No matching skill. Specify --intent or --id.");
  const chosen = eligible[0];
  check(
    !options.version || chosen.version === options.version,
    "Pinned version unavailable",
  );
  const ordered = dependencies(entries, [...policy.mandatory, chosen.id]);
  const locks = ordered.map((p) => ({
    id: p.id,
    version: p.version,
    digest: p.digest,
    origin: p.origin,
    requires: p.spec.dependencies.map((x: Data) => x.id),
  }));
  const bundle = { version: 1, dependencies: locks, policyHash: policy.hash };
  check(lockSchema(bundle), "Invalid skill lock");
  const denied: string[] = [];
  const policies = new Set<string>();
  let size = 0;
  for (const p of ordered) {
    const { applicability: a, capabilities: c } = p.spec;
    for (const k of p.spec.policies) policies.add(k);
    if (p.state !== "ACTIVE" || p.origin !== "bundled" || p.scripts)
      denied.push("inactive-or-untrusted");
    if (
      a.minimumGrade !== "G0" ||
      !a.roles.includes("discovery") ||
      a.risk !== "low"
    )
      denied.push("qualified-specialist-required");
    if (policy.exclude.has(p.id) || a.excludes.includes(intent))
      denied.push("policy-conflict");
    for (const t of a.technologies)
      if (
        t.name !== "node" ||
        !semver.satisfies(process.versions.node, t.range)
      )
        denied.push("incompatible-technology");
    for (const action of new Set<string>([
      "skill.read",
      ...c.required,
      ...c.requestedPermissions.map((r: Data) => r.action),
    ])) {
      if (
        policy.deny.has(action) ||
        policy.deny.has("*") ||
        decide(db, action, "project").decision !== "ALLOW"
      )
        denied.push("denied-" + action);
      if (
        !["inventory", "skill.read", "git.read", "git.validate"].includes(
          action,
        ) ||
        (action.startsWith("git.") && !gitAvailable())
      )
        denied.push("unavailable-" + action);
    }
    size += p.bytes;
    if (p.bytes > p.spec.workflow.contextBytes || size > policy.budget)
      denied.push("context-limit");
  }
  const status = denied.length ? "BLOCKED" : "RESOLVED";
  const context = denied.length
    ? []
    : ordered.map((p) => {
        const raw = readText(safe(p.path, "SKILL.md"));
        check(
          digest(
            "SKILL.md\0" +
              raw +
              "\0skill.yaml\0" +
              readText(safe(p.path, "skill.yaml")) +
              "\0",
          ) === p.digest,
          "Changed skill instructions",
        );
        return { id: p.id, instructions: raw };
      });
  return {
    status,
    selected: chosen.id,
    origin: "bundled",
    locks,
    version: 1,
    digest: digest(JSON.stringify(bundle)),
    policyHash: policy.hash,
    policies: [...policies],
    runtime: process.versions.node,
    context,
    bytes: denied.length ? 0 : size,
    blocked: [...new Set(denied)],
    reason:
      "Exact reviewed package and dependency closure. No provider preference. Effectiveness unknown. Ties use smaller context and stable ID.",
    validators: ordered.flatMap((p) => p.spec.validation.validators),
  };
}
export function skillPin(
  db: ProjectView,
  intent: string,
  options: Data = {},
  entries?: Package[],
): Data {
  try {
    return resolve(db, intent, options, entries);
  } catch {
    return {
      status: "BLOCKED",
      digest: digest("unavailable"),
      locks: [],
      context: [],
      reason:
        "Invalid policy, package integrity or dependency. Inspect skills validate.",
    };
  }
}
