import semver from "semver";
import * as plugins from "../plugins/registry.js";
import * as skills from "../skills/registry.js";
import { check } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import { pinPath, type Catalog } from "./catalog.js";
import { handle, type PackageView } from "./sdk.js";

export function select(c: Catalog, query: string, exact = false) {
  const [key, version, extra] = query.split("@");
  check(
    key &&
      extra === undefined &&
      (!exact || !!version) &&
      (version === undefined || semver.valid(version) === version),
    "Expected kind:id or kind:id@exact-version",
  );
  const matches = c.rows.filter(
    (p) =>
      handle(p).split("@")[0] === key && (!version || p.version === version),
  );
  check(
    matches.length === 1,
    "Missing, unsupported or ambiguous package. Specify kind:id@version",
  );
  return matches[0];
}

export function resolve(
  db: Journal,
  c: Catalog,
  target: PackageView,
  channel: string,
) {
  check(!c.rejected, "Rejected or missing packages require reconciliation");
  const path = new Set<string>(),
    done = new Map<string, PackageView>();
  const missingOptional = new Set<string>();
  function visit(row: PackageView) {
    const name = row.kind + ":" + row.id,
      prior = done.get(name);
    check(!path.has(name), "Dependency cycle detected at " + name);
    check(path.size < 24 && done.size < 96, "Resolution limit exceeded");
    if (prior) {
      check(
        prior.digest === row.digest && prior.version === row.version,
        "Incompatible dependency versions at " + name,
      );
      return;
    }
    check(
      row.trust !== "METADATA_ONLY",
      "Metadata only. Use the canonical specialist or Foundry command",
    );
    check(
      !row.issues.length,
      handle(row) + " blocked: " + row.issues.join(", "),
    );
    check(
      row.channel === "stable" || row.channel === channel,
      "Channel requires explicit opt-in",
    );
    const pin = db.records.get(pinPath(row))?.spec;
    check(
      pin?.status !== "PINNED" || row.pinned,
      "Conflicting pin. Review the existing lock",
    );
    path.add(name);
    if (row.kind === "Pack")
      for (const ref of row.dependencies) visit(select(c, ref, true));
    if (row.kind === "Plugin") {
      const p = plugins.choose(c.pc, row.id, row.version);
      const deps = plugins.dependencies(c.pc, p);
      for (const id of deps.missingOptional) missingOptional.add(id);
      for (const d of deps.entries)
        if (d.id !== p.manifest.metadata.id)
          visit(select(c, "plugin:" + d.id + "@" + d.version, true));
    }
    if (row.kind === "Skill") {
      const deps = skills.dependencies(c.sc, [row.id]);
      for (const d of deps)
        if (d.id !== row.id)
          visit(select(c, "skill:" + d.id + "@" + d.version, true));
    }
    path.delete(name);
    done.set(name, row);
  }
  visit(target);
  const entries = [...done.values()];
  const skillIds = entries.filter((e) => e.kind === "Skill").map((e) => e.id);
  if (skillIds.length) skills.dependencies(c.sc, skillIds);
  for (const p of entries.filter((e) => e.kind === "Plugin")) {
    const { spec } = plugins.choose(c.pc, p.id, p.version).manifest;
    for (const conflict of spec.conflicts) {
      const other = done.get("Plugin:" + conflict.id);
      check(
        !other || !semver.satisfies(other.version, conflict.range),
        "Pack contains conflicting plugins",
      );
    }
  }
  const permissions = [
    ...new Set(entries.flatMap((e) => e.permissions)),
  ].sort();
  return {
    entries,
    permissions,
    // Installation never implies a scoped grant.
    requestedDelta: permissions,
    grantStatus: "UNVERIFIED",
    missingOptional: [...missingOptional].sort(),
    sizeBytes: entries.reduce((sum, e) => sum + e.size, 0),
    risk: entries.every((e) => e.trust === "PINNED")
      ? "REVIEW_REQUIRED"
      : "HIGH",
    grants: [],
  };
}
