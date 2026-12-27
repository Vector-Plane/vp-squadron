import { posix } from "node:path";
import semver from "semver";
import { digest, check } from "../policies/files.js";
import { safeLabel } from "../discovery/analyze.js";
import { boundaries } from "../discovery/lifecycle.js";
import { read } from "../discovery/index.js";
import { Detectors } from "./registry.js";
import type {
  Claim,
  Technology,
  Edge,
  Finding,
  Snapshot,
  Evidence,
} from "./types.js";
export type { Technology, Evidence, Edge, Finding, Detector } from "./types.js";
export { Detectors } from "./registry.js";

interface Previous {
  items?: Technology[];
  edges?: Edge[];
}
export interface Options {
  migration?: { legacy: string; target: string };
  registry?: Detectors;
}
type Fact = Claim & { component: string; name: string; file: Evidence };
const normalize = (ecosystem: string, name: string) =>
  ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name;
function version(input: unknown) {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const clean = String(input).trim();
  return /^[0-9a-zA-Z~!^=<>*+,.| -]{1,120}$/.test(clean) &&
    !/(?:token|passw|secret|credential|key|bearer)/i.test(clean)
    ? clean
    : null;
}
function fixed(value: unknown) {
  if (typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value))
    return value;
  const v = version(value);
  return v &&
    /^v?\d+(?:\.\d+){1,4}(?:[-+._a-zA-Z][\w.+-]*)?$/.test(v) &&
    !/(?:^|\.)x$/i.test(v)
    ? v
    : null;
}
function material(t: Technology) {
  // Different entries can share a lockfile. Its whole-file hash is provenance,
  // never a reason to invalidate an otherwise unchanged sibling dependency.
  return JSON.stringify({
    ...t,
    evidence: t.evidence.map((e) => [e.path, e.role]),
  });
}
function drift(items: Technology[], edges: Edge[], previous: Previous) {
  const old = new Map((previous.items ?? []).map((v) => [v.id, v]));
  const added: string[] = [],
    changed: string[] = [];
  for (const item of items) {
    const before = old.get(item.id);
    if (!before) added.push(item.id);
    else if (material(before) !== material(item)) changed.push(item.id);
    old.delete(item.id);
  }
  const removed = [...old.keys()];
  const affected = new Set<string>([...added, ...changed, ...removed]);
  const reverse = new Map<string, Set<string>>();
  const indexed = new Map<string, Edge>();
  for (const e of previous.edges ?? []) indexed.set(JSON.stringify(e), e);
  for (const edge of [...edges, ...(previous.edges ?? [])]) {
    const incoming = reverse.get(edge.to) ?? new Set<string>();
    incoming.add(edge.from);
    reverse.set(edge.to, incoming);
  }
  for (const e of edges)
    if (!indexed.delete(JSON.stringify(e))) affected.add(e.from);
  for (const e of indexed.values()) affected.add(e.from);
  for (const id of affected)
    for (const parent of reverse.get(id) ?? []) affected.add(parent);
  return {
    added,
    changed,
    removed,
    affected: [...affected],
    reused: items.filter((t) => !affected.has(t.id)).length,
  };
}

export function inspect(
  root: string,
  snapshot: Snapshot,
  previous: Previous = {},
  options: Options = {},
) {
  const registry = options.registry ?? new Detectors();
  const { files, excluded } = snapshot;
  const lifecycle = {
    ...boundaries(snapshot, options.migration),
    repository: snapshot.repository,
    revision: snapshot.revision,
  };
  const roots = new Set([".", ...lifecycle.products]);
  const facts: Fact[] = [],
    gaps: { path: string; reason: string }[] = [];
  const imports = new Map<string, Set<string>>();
  const scans: { path: string; detectors: string[] }[] = [];
  const addGap = (path: string, reason: string) => {
    if (gaps.some((g) => g.path === path && g.reason === reason)) return;
    check(gaps.length < 5000, "Too many detection gaps. Narrow scope.");
    gaps.push({ path, reason });
  };
  const hints = new Set<string>();
  for (const source of files) {
    const { path, sha256 } = source,
      directory = posix.dirname(path),
      file = posix.basename(path);
    let component = directory;
    while (component !== "." && !roots.has(component))
      component = posix.dirname(component);
    const imported = imports.get(component) ?? new Set<string>();
    for (const ref of source.imports) {
      if (!ref.startsWith(".") && !ref.startsWith("node:"))
        imported.add(
          ref
            .split("/")
            .slice(0, ref.startsWith("@") ? 2 : 1)
            .join("/"),
        );
    }
    imports.set(component, imported);
    const gap = (reason: string) => addGap(path, reason);
    function emit(claim: Claim) {
      if (
        typeof claim.name !== "string" ||
        !safeLabel(claim.name) ||
        claim.name.includes("..") ||
        !/^[@a-z0-9][a-z0-9@./:_-]*$/i.test(claim.name)
      ) {
        gap("unrecognized or restricted technology identity");
        return;
      }
      if (!/^[a-z0-9][a-z0-9_-]{0,50}$/.test(claim.ecosystem)) {
        gap("unsupported ecosystem key");
        return;
      }
      if (claim.component && !roots.has(claim.component)) {
        gap("lock references an unrecognized workspace");
        return;
      }
      if (
        claim.slot &&
        (!/^[\w.@/-]{1,500}$/.test(claim.slot) || claim.slot.includes(".."))
      ) {
        gap("unsupported lock slot");
        return;
      }
      if (claim.declared != null && !version(claim.declared))
        gap("nonliteral or restricted version constraint");
      if (claim.resolved != null && !fixed(claim.resolved))
        gap("unrecognized release notation");
      facts.push({
        ...claim,
        name: normalize(claim.ecosystem, claim.name),
        component: claim.component ?? component,
        file: {
          path,
          sha256,
          role: claim.lock
            ? "lock"
            : claim.kind === "language"
              ? "language-hint"
              : "declaration",
        },
      });
    }
    const hint = registry.hint(posix.extname(file).slice(1).toLowerCase());
    if (hint && !hints.has(component + "|" + hint.name)) {
      emit({ ...hint, kind: "language", scope: "toolchain", slot: "language" });
      hints.add(component + "|" + hint.name);
    }
    const detectors = registry.matching(path, file);
    if (!detectors.length) {
      if (
        /(?:\.lock|\.edn|\.gemspec|\.opam|\.cabal|\.pbxproj|mix\.exs|shard\.yml|stack\.yaml|build\.zig|dune-project)$/i.test(
          file,
        )
      )
        gap("manifest recognized without dependency parser");
      continue;
    }
    const bytes = read(root, path);
    check(
      digest(bytes) === sha256,
      "Manifest drift during stack scan. Rediscover before continuing.",
    );
    scans.push({ path, detectors: detectors.map((p) => p.id) });
    for (const p of detectors) {
      const start = facts.length;
      try {
        p.scan({
          path,
          file,
          component,
          directory,
          text: bytes.toString(),
          gap,
          emit,
        });
      } catch {
        facts.length = start;
        gap("detector " + p.id + " rejected malformed or unsupported input");
      }
    }
    check(facts.length <= 20000, "Stack budget exceeded. Narrow scope.");
  }
  // Preserve an explicit gap for each distinct unsupported text extension.
  const unknown = new Set<string>();
  for (const e of excluded)
    if (e.reason === "unsupported-format") {
      const ext = posix.extname(e.path).slice(1).toLowerCase();
      if (
        !/^[a-z][a-z0-9]{0,12}$/.test(ext) ||
        unknown.has(ext) ||
        /^(?:png|jpe?g|gif|svg|pdf|zip|bin|jar|txt|ico|woff2?|ttf|webp|mp4|mp3|csv|tgz)$/.test(
          ext,
        )
      )
        continue;
      unknown.add(ext);
      addGap(e.path, "unknown extension, no language inferred");
    }
  const buckets = new Map<string, Fact[]>();
  for (const fact of facts) {
    const key = [fact.component, fact.ecosystem, fact.name].join("|");
    const arr = buckets.get(key) ?? [];
    arr.push(fact);
    buckets.set(key, arr);
  }
  const items: Technology[] = [],
    edges: Edge[] = [],
    findings: Finding[] = [];
  const relations = new Map<string, Claim["requires"]>();
  const report = (
    type: string,
    item: Technology,
    source: string,
    recommendation: string,
    severity: Finding["severity"] = "medium",
  ) => {
    findings.push({
      type,
      component: item.component,
      technologyId: item.id,
      source,
      severity,
      probability: "UNKNOWN",
      confidence: "OBSERVED_METADATA",
      recommendation,
    });
  };
  const slots = new Map<string, Technology>();
  const lockPaths = new Set(
    lifecycle.lockfiles.map((path) => posix.dirname(path)),
  );
  for (const [key, group] of buckets) {
    const locks = group.filter((f) => f.lock);
    const declarations = group.filter((f) => !f.lock);
    const primary = locks.filter(
      (f) => !f.slot || f.slot === "node_modules/" + f.name,
    );
    const candidate = primary.length
      ? primary
      : locks.filter((f) => !f.slot?.startsWith("node_modules/"));
    const taken = new Set<Fact>();
    const add = (fact: Fact, lock?: Fact, extra?: Fact) => {
      const { component, ecosystem, name } = fact;
      const declared = version(fact.declared);
      const release = fixed(lock?.resolved ?? fact.resolved);
      const resolved =
        ecosystem === "npm" && !semver.valid(release) ? null : release;
      const observed = version(fact.observed);
      const scope = fact.scope ?? (fact.lock ? "transitive" : "unknown");
      let slot = fact.slot ?? (fact.lock ? "lock" : "direct");
      const identifier = () =>
        "tech-" + digest([key, scope, slot].join("|")).slice(0, 20);
      const earlier = slots.get(identifier());
      if (earlier) {
        if (
          earlier.declared === declared &&
          earlier.resolved === resolved &&
          earlier.observed === observed
        )
          return;
        slot +=
          "-variant-" +
          digest(
            [fact.file.path, declared, resolved, observed].join("|"),
          ).slice(0, 12);
        if (slots.has(identifier())) return;
        addGap(fact.file.path, "multiple constraints require review");
      }
      const id = identifier();
      const kind = fact.kind ?? "package";
      const evidence = [
        fact.file,
        ...(lock && lock.file !== fact.file ? [lock.file] : []),
        ...(extra && extra !== fact ? [extra.file] : []),
      ];
      const t: Technology = {
        id,
        component,
        ecosystem,
        name,
        scope,
        kind,
        identity: ecosystem + ":" + name,
        slot,
        declared,
        resolved,
        observed,
        evidence,
        resolution:
          resolved || fixed(observed)
            ? "EXACT"
            : declared
              ? "RANGE_ONLY"
              : "UNKNOWN",
        usage:
          ecosystem === "npm" &&
          scope !== "transitive" &&
          imports.get(component)?.has(name)
            ? "IMPORTED"
            : "UNVERIFIED",
      };
      slots.set(id, t);
      if (
        ecosystem === "npm" &&
        !lock &&
        kind === "package" &&
        lockPaths.has(component) &&
        ["runtime", "development"].includes(scope) &&
        semver.validRange(declared ?? "invalid")
      )
        report(
          "missing-lock",
          t,
          fact.file.path,
          "No matching package slot found. Review lockfile before use.",
        );
      items.push(t);
      if (lock) taken.add(lock);
      if (lock?.requires) relations.set(id, lock.requires);
    };
    for (const d of declarations) {
      // An explicit compiler dependency determines the role. A config file
      // alone cannot justify a second package under another scope.
      if (d.kind === "compiler" && declarations.some((other) => !other.kind))
        continue;
      if (
        d.kind === "language" &&
        declarations.some((other) => other.kind !== "language")
      )
        continue;
      if (
        !d.declared &&
        declarations.some(
          (other) => other.scope === d.scope && other.declared && !other.slot,
        ) &&
        !d.slot
      )
        continue;
      const versions = new Set(candidate.map((c) => fixed(c.resolved)));
      if (versions.size > 1)
        addGap(
          d.file.path,
          "ambiguous dependency versions require scoped reconciliation",
        );
      const lock =
        versions.size === 1 && d.scope !== "toolchain" && d.kind !== "language"
          ? candidate[0]
          : undefined;
      add(
        d,
        lock,
        declarations.find((c) => c.kind === "language" && c !== d),
      );
      if (lock) for (const match of candidate) taken.add(match);
    }
    for (const l of locks)
      if (!taken.has(l)) {
        const slot =
          l.slot ??
          (locks.length > 1
            ? "locked-" + digest(String(l.resolved)).slice(0, 12)
            : "lock");
        add({ ...l, slot }, l);
      }
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  const byName = new Map<string, Technology[]>();
  for (const t of items) {
    const key = [t.component, t.ecosystem, t.name].join("|");
    const options = byName.get(key) ?? [];
    options.push(t);
    byName.set(key, options);
  }
  const compare = (
    ecosystem: string,
    constraint: string | null,
    exact: string | null,
  ): Edge["status"] => {
    if (
      !constraint ||
      !exact ||
      ecosystem !== "npm" ||
      !semver.valid(exact) ||
      !semver.validRange(constraint)
    )
      return "UNKNOWN";
    return semver.satisfies(exact, constraint) ? "SATISFIES_RANGE" : "MISMATCH";
  };
  const previousItems = new Map(previous.items?.map((i) => [i.id, i]));
  for (const t of items) {
    const path = t.evidence[0].path;
    const locked = t.evidence.find((e) => e.role === "lock")?.path ?? path;
    for (const exact of new Set([t.resolved, t.observed])) {
      if (compare(t.ecosystem, t.declared, exact) === "MISMATCH")
        report(
          "constraint-mismatch",
          t,
          path,
          "Review locked version or observed local runtime against declared constraint",
          "high",
        );
    }
    if (t.ecosystem === "system" && t.declared && t.observed) {
      const values = t.declared.split(",");
      if (
        values.includes("!" + t.observed) ||
        (values.some((x) => !x.startsWith("!")) && !values.includes(t.observed))
      )
        report(
          "platform-mismatch",
          t,
          path,
          "Check optional platform selection on deployment target",
        );
    }
    const prev = previousItems.get(t.id);
    if (prev && prev.resolved !== t.resolved)
      report(
        "lock-change",
        t,
        locked,
        "Refresh documentation and revalidate reverse dependents",
      );
    if (
      t.kind === "ci-runtime" &&
      t.name === "node" &&
      compare("npm", t.declared, process.versions.node) === "MISMATCH"
    )
      report(
        "ci-mismatch",
        t,
        path,
        "Local process differs from declared CI Node range",
      );
    for (const req of relations.get(t.id) ?? []) {
      if (typeof req.name !== "string" || !safeLabel(req.name)) continue;
      const candidates =
        byName.get([t.component, t.ecosystem, req.name].join("|")) ?? [];
      const target = candidates.filter(
        (c) => c.slot !== "language" && !c.slot.startsWith("ci-"),
      );
      const prefix = t.slot.startsWith("node_modules/")
        ? t.slot
        : "node_modules/" + t.name;
      let base = prefix;
      let actual: Technology | undefined;
      while (!actual && base) {
        actual = target.find(
          (c) => c.slot === base + "/node_modules/" + req.name,
        );
        const index = base.lastIndexOf("/node_modules/");
        base = index < 0 ? "" : base.slice(0, index);
      }
      actual ??= target.find(
        (c) => c.slot === "direct" || c.slot === "node_modules/" + req.name,
      );
      if (!actual) {
        if (req.relation !== "optional")
          addGap(locked, "some dependency edges lack scoped targets");
        continue;
      }
      const constraint = version(req.constraint);
      const status = compare(
        t.ecosystem,
        constraint,
        actual.resolved ?? actual.observed,
      );
      const source = locked;
      edges.push({
        from: t.id,
        to: actual.id,
        relation: req.relation,
        constraint,
        status,
        source,
      });
      if (status === "MISMATCH")
        report(
          req.relation + "-mismatch",
          t,
          source,
          "Review constraint for " + actual.identity + " before adoption",
        );
    }
  }
  const exact = items.filter((t) => t.resolution === "EXACT").length;
  const coverage = {
    total: items.length,
    locked: items.filter((t) => t.resolved).length,
    toolchain: items.filter((t) => t.scope === "toolchain").length,
    byScope: Object.fromEntries(
      [...new Set(items.map((t) => t.scope))]
        .sort()
        .map((scope) => [scope, items.filter((t) => t.scope === scope).length]),
    ),
    exact,
    unresolved: items.length - exact,
    declared: items.filter((t) => t.declared).length,
    observed: items.filter((t) => t.observed).length,
    direct: items.filter((t) =>
      ["runtime", "development", "optional", "peer"].includes(t.scope),
    ).length,
    transitive: items.filter((t) => t.scope === "transitive").length,
    imported: items.filter((t) => t.usage === "IMPORTED").length,
    excluded: excluded.length,
    gaps,
    scans,
    unknownEdges: edges.filter((e) => e.status === "UNKNOWN").length,
  };
  const delta = drift(items, edges, previous);
  const fingerprint = digest(JSON.stringify([items, edges, gaps]));
  return {
    items,
    edges,
    findings,
    coverage,
    lifecycle,
    delta,
    fingerprint,
    platform: {
      node: process.versions.node,
      os: process.platform,
      arch: process.arch,
      scope: "local CLI process, deployment unknown",
    },
  };
}
