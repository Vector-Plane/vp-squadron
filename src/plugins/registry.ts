import { existsSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import semver from "semver";
import { condensed } from "../policies/condense.js";
import { knownFormat } from "../policies/disclosure.js";
import { check, digest, pkg, safe } from "../policies/files.js";
import { load, type Data } from "../domain/record.js";
import type { ProjectView } from "../domain/journal.js";
import {
  definePlugin,
  validates,
  apiVersion,
  sdkVersion,
  type Origin,
  type PluginManifest,
} from "./sdk.js";
import { bind } from "./runtime.js";
import { decide } from "../governance/index.js";
import { skillPin } from "../skills/registry.js";

export const names = [
  "CHANGELOG.md",
  "README.md",
  "operators.yaml",
  "plugin.yaml",
];
const reviewed = safe(pkg, "config/plugins/trust.yaml");
const folderName = /^[a-z0-9][a-z0-9.-]{0,98}$/;
export const canonical =
  /^[a-z][a-z0-9-]{0,31}(?:\.[a-z][a-z0-9-]{0,31}){1,3}$/;
type Pin = {
  id: string;
  version: string;
  digest: string;
  owner: string;
  origin: Origin;
  license: string;
};
type Package = {
  manifest: PluginManifest;
  digest: string;
  path: string;
  origin: Origin;
  installed: boolean;
  trusted: boolean;
  issues: string[];
};
export const hash = (v: unknown) => digest(JSON.stringify(v));
export function trust() {
  const pins = load(reviewed);
  check(validates.trust(pins), "Invalid reviewed plugin trust registry");
  const entries = (pins as { pins: Pin[] }).pins;
  check(
    new Set(entries.map((p) => p.id + "@" + p.version)).size === entries.length,
    "Conflicting plugin trust pins",
  );
  return entries;
}
export function key(p: Package) {
  return p.manifest.metadata.id + "@" + p.manifest.metadata.version;
}
export function activePath(id: string) {
  return "plugins/activations/" + id.replaceAll(".", "_") + ".yaml";
}
export function revokedPath(id: string, version: string) {
  return "plugins/revocations/" + hash([id, version]) + ".yaml";
}
export function projectPath(db: ProjectView, source: string) {
  check(
    /^\.squadron\/plugins\/(private|community|local)\/[a-z0-9][a-z0-9.-]{0,98}$/.test(
      source,
    ),
    "Use a package directory in the configured local, community or private root",
  );
  return safe(db.root, source);
}
const reduced = (raw: Buffer) =>
  Buffer.from(
    condensed(new TextDecoder("utf-8", { fatal: true }).decode(raw)).text,
  );
function files(dir: string) {
  const children = readdirSync(dir);
  check(
    children.length === names.length &&
      names.every((f) => children.includes(f)),
    "Quarantined package. Missing assets or unexpected code",
  );
  return names.map((name) => {
    const path = safe(dir, name);
    const st = lstatSync(path);
    check(
      st.isFile() && st.size > 0 && st.size <= 65536,
      "Asset too large or missing",
    );
    const raw = readFileSync(path);
    // The search reads a reduced text. The digest is that of the file.
    const bytes = name.endsWith(".md") ? reduced(raw) : raw;
    if (name.endsWith(".md")) {
      const doc = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      check(
        !/\0|-----BEGIN .*PRIVATE KEY|(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S|bearer\s+\S+|:\/\/[^ /]+:[^ /]+@|(?:AKIA|ghp_|sk-)[A-Za-z0-9_-]{16,}/i.test(
          doc,
        ),
        "Suspicious package text",
      );
    }
    return [name, digest(raw)];
  });
}
export function inspect(
  path: string,
  origin: Origin,
  installed: boolean,
  pins = trust(),
): Package {
  const first = files(path);
  // An installed package stays readable under the rule that admitted it.
  if (!installed)
    for (const name of names.filter((n) => n.endsWith(".md")))
      check(
        !knownFormat.test(readFileSync(safe(path, name), "utf8")),
        "Suspicious package text",
      );
  const manifest = definePlugin(load(safe(path, "plugin.yaml")));
  const { metadata: m, spec: s } = manifest;
  const ops = load(safe(path, s.entrypoint));
  check(
    validates.operators(ops) &&
      first[2][1] === s.operatorHash &&
      hash((ops as Data).extensions) === hash(s.extensions),
    "Operator integrity error",
  );
  const digest = hash(first);
  check(digest === hash(files(path)), "Package changed during inspection");
  const issues: string[] = [];
  const add = (reason: string) => issues.push(reason);
  const c = s.compatibility;
  if (
    !semver.satisfies("3.0.0", c.squadron) ||
    !semver.satisfies(sdkVersion, c.sdk) ||
    !semver.satisfies(process.versions.node, c.node)
  )
    add("Unsupported runtime, core or SDK");
  if (
    !c.os.some((x) => x === "*" || x === process.platform) ||
    !c.arch.some((x) => x === "*" || x === process.arch)
  )
    add("Unsupported OS or architecture");
  if (c.requires.some((x) => x !== "inventory")) add("Unavailable capability");
  if (
    m.source !== origin ||
    m.owner !== m.id.split(".")[0] ||
    (origin !== "official" && m.owner === "squadron")
  )
    add("Namespace or origin mismatch");
  const pin = pins.find((x) => x.id === m.id && x.version === m.version);
  const trusted =
    !!pin &&
    pin.digest === digest &&
    pin.origin === origin &&
    pin.owner === m.owner &&
    pin.license === m.license;
  if (pin && !trusted) add("Pinned package integrity or ownership conflict");
  return { manifest, digest, path, origin, installed, trusted, issues };
}
export function scan(db: ProjectView) {
  const pins = trust();
  const packages = new Map<string, Package>();
  const rejected: { origin: Origin; reference: string; reason: string }[] = [];
  const roots: [Origin, string, boolean][] = [
    ["official", safe(pkg, "plugins/official"), true],
    ...(["local", "private", "community"] as const).map(
      (origin) =>
        [origin, safe(db.root, ".squadron/plugins/" + origin), false] as [
          Origin,
          string,
          boolean,
        ],
    ),
    ...(["local", "private", "community"] as const).map(
      (origin) =>
        [origin, safe(db.root, ".squadron/plugins/store/" + origin), true] as [
          Origin,
          string,
          boolean,
        ],
    ),
  ];
  let count = 0;
  for (const [origin, dir, installed] of roots) {
    if (!existsSync(dir)) continue;
    const children = readdirSync(dir).sort();
    count += children.length;
    check(count <= 64, "Plugin discovery limit exceeded");
    for (const child of children) {
      try {
        check(folderName.test(child), "Invalid package directory");
        const p = inspect(safe(dir, child), origin, installed, pins);
        if (installed && origin !== "official" && child !== p.digest)
          p.issues.push("Unexpected store digest");
        if (
          db.records.has(
            revokedPath(p.manifest.metadata.id, p.manifest.metadata.version),
          )
        )
          p.issues.push("REVOKED");
        const identity = key(p);
        const prior = packages.get(identity);
        if (!prior) {
          packages.set(identity, p);
          continue;
        }
        // Conflicts belong to the identity for the entire scan. A later copy
        // may supply the installed path but cannot clear an earlier finding.
        const issues = new Set([...prior.issues, ...p.issues]);
        const sameDigest = prior.digest === p.digest;
        const sameOrigin = prior.origin === p.origin;
        if (!sameDigest) issues.add("Same version has conflicting digests");
        if (!sameOrigin) issues.add("Conflicting origin");
        const selected =
          sameDigest && sameOrigin && p.installed && !prior.installed
            ? p
            : prior;
        selected.issues = [...issues];
        packages.set(identity, selected);
      } catch {
        rejected.push({
          origin,
          reference: hash([origin, child]),
          reason:
            "Quarantined invalid package, unsafe link, unknown asset or permission",
        });
      }
    }
  }
  return { packages, rejected, pins };
}
export type Catalog = ReturnType<typeof scan>;
export function choose(c: Catalog, id: string, version?: string) {
  const matches = [...c.packages.values()].filter(
    (p) =>
      p.manifest.metadata.id === id &&
      (!version || p.manifest.metadata.version === version),
  );
  check(
    matches.length === 1,
    matches.length
      ? "Select one explicit version"
      : "Missing plugin or version",
  );
  return matches[0];
}
export function dependencies(c: Catalog, p: Package) {
  const resolving = new Set<string>(),
    selected = new Map<string, Package>(),
    capabilities = new Set<string>();
  const entries: Data[] = [],
    missingOptional: string[] = [];
  function visit(current: Package) {
    const { metadata: m, spec: s } = current.manifest;
    check(!resolving.has(m.id), "Plugin dependency cycle");
    if (selected.has(m.id)) {
      check(selected.get(m.id) === current, "Incompatible dependency versions");
      return;
    }
    check(!current.issues.length, current.issues.join(", "));
    resolving.add(m.id);
    const deps: string[] = [];
    for (const dep of [...s.dependencies, ...s.optionalDependencies]) {
      const candidates = [...c.packages.values()].filter(
        (x) =>
          x.manifest.metadata.id === dep.id &&
          semver.satisfies(x.manifest.metadata.version, dep.range),
      );
      if (!candidates.length && s.optionalDependencies.includes(dep)) {
        missingOptional.push(dep.id);
        continue;
      }
      check(
        candidates.length === 1,
        "Missing, incompatible or ambiguous plugin dependency",
      );
      visit(candidates[0]);
      deps.push(dep.id);
    }
    for (const x of s.extensions) {
      check(!capabilities.has(x.capability), "Duplicate plugin capability");
      capabilities.add(x.capability);
    }
    resolving.delete(m.id);
    selected.set(m.id, current);
    entries.push({
      id: m.id,
      version: m.version,
      digest: current.digest,
      origin: current.origin,
      configHash: hash(s.config),
      dependencies: [...new Set(deps)],
      capabilities: s.extensions.map((e) => e.capability),
      trust: current.trusted ? "PINNED" : "UNVERIFIED",
    });
  }
  visit(p);
  for (const q of selected.values())
    for (const conflict of q.manifest.spec.conflicts) {
      const peer = selected.get(conflict.id);
      check(
        !peer ||
          !semver.satisfies(peer.manifest.metadata.version, conflict.range),
        "Conflicting plugin dependencies",
      );
    }
  return {
    entries,
    missingOptional,
    eligible: [...selected.values()].every((p) => p.trusted && p.installed),
  };
}
export function lock(db: ProjectView, c: Catalog, p: Package) {
  const { entries, eligible } = dependencies(c, p);
  check(
    eligible,
    "Install and pin reviewed package and dependencies before activation",
  );
  const id = p.manifest.metadata.id;
  check(
    ["skill.read", "skill.lock", "inventory"].every(
      (a) => decide(db, a, id).decision === "ALLOW",
    ),
    "Inventory skill or lock denied",
  );
  const skill = skillPin(db, "inventory");
  check(
    skill.status === "RESOLVED" &&
      skill.locks.some((x: Data) => x.id === "squadron.discovery.inventory"),
    "Inventory skill unavailable",
  );
  const policy = decide(db, "plugin.invoke", id);
  check(policy.decision === "ALLOW", "Plugin invocation denied");
  const result = {
    apiVersion,
    kind: "PluginLock",
    plugin: id,
    sdk: sdkVersion,
    runtime: process.versions.node,
    policyHash: hash([
      policy.policyHash,
      c.pins.filter((pin) =>
        entries.some((e) => e.id === pin.id && e.version === pin.version),
      ),
    ]),
    skillHash: skill.digest,
    entries,
  };
  check(validates.lock(result), "Invalid plugin lock");
  return result;
}
export function registered(db: ProjectView) {
  return [...db.records.values()]
    .filter(
      (r) =>
        r.kind === "PluginRecord" &&
        r.spec.category === "activation" &&
        r.spec.status === "ACTIVE",
    )
    .map((x) => x.spec);
}
export function pluginPin(db: ProjectView) {
  const c = scan(db),
    locks: Data[] = [],
    blocked: string[] = [];
  for (const r of registered(db)) {
    try {
      const p = choose(c, r.plugin, r.version);
      const proposed = lock(db, c, p);
      check(
        hash(proposed) === r.lockHash &&
          bind(db, p.manifest, r.instance, r.lockHash).health().available,
        "Stale plugin lock",
      );
      locks.push(proposed);
    } catch {
      blocked.push(r.plugin);
    }
  }
  return {
    status: blocked.length ? "BLOCKED" : "RESOLVED",
    digest: hash(locks),
    locks,
    blocked,
  };
}
export function listing(db: ProjectView, c: Catalog) {
  const active = registered(db);
  const plugins: Data[] = [];
  for (const p of c.packages.values()) {
    const { metadata: m, spec: s } = p.manifest;
    const binding = active.find(
      (r) => r.plugin === m.id && r.version === m.version,
    );
    let status = p.trusted && p.installed ? "INACTIVE" : "QUARANTINED";
    const prior = db.records.get(activePath(m.id))?.spec;
    if (prior?.version === m.version && prior?.status === "DEGRADED")
      status = "DEGRADED";
    let resolved;
    const issues = [...p.issues];
    try {
      resolved = dependencies(c, p);
      if (
        binding &&
        hash(lock(db, c, p)) === binding.lockHash &&
        bind(db, p.manifest, binding.instance, binding.lockHash).health()
          .available
      )
        status = "ACTIVE";
      else if (binding) issues.push("Stale lock");
    } catch (e) {
      if (!p.issues.length)
        issues.push(e instanceof Error ? e.message : "Resolution failed");
    }
    if (issues.length)
      status = issues.includes("REVOKED") ? "REVOKED" : "BLOCKED";
    plugins.push({
      id: m.id,
      version: m.version,
      origin: p.origin,
      digest: p.digest,
      status,
      owner: m.owner,
      license: m.license,
      installed: p.installed,
      trust: p.trusted ? "PINNED" : "UNVERIFIED",
      signature: "UNSIGNED",
      claims: s.extensions.map((x) => x.capability),
      issues: [...new Set(issues)],
      missingOptional: resolved?.missingOptional ?? [],
    });
  }
  const old = db.records.get("plugins/registry.yaml")?.spec.plugins ?? [];
  for (const stale of [
    ...old,
    ...active.map((a) => ({ id: a.plugin, version: a.version })),
  ]) {
    if (!plugins.some((p) => p.id === stale.id && p.version === stale.version))
      plugins.push({ id: stale.id, version: stale.version, status: "MISSING" });
  }
  return { plugins, rejected: c.rejected };
}
export function pluginInventory(db: ProjectView) {
  return listing(db, scan(db));
}
