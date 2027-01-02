import { readFileSync } from "node:fs";
import { valid as semver } from "semver";
import type { Data } from "../domain/record.js";
import { id, digest, check } from "../policies/files.js";
import { allowedInput, enforce, audit } from "../governance/index.js";
import { missionSource, requireSource } from "../maestro/source.js";
import type { Journal } from "../storage/journal.js";
import { collect, commit, projections } from "../intelligence/registry.js";
export function trust(db: Journal, command: string, o: Data) {
  const approval = enforce(
    db,
    command.startsWith("release") ? "release.propose" : "artifact.verify",
    "project",
  );
  const binding = requireSource(db, {}, approval);
  const authorize = () => requireSource(db, {}, binding);
  const prior = db.records.get("discovery/inventory.yaml")?.spec;
  const snapshot = missionSource(
    db,
    {},
    prior as ReturnType<typeof missionSource> | undefined,
    binding,
  );
  const c = collect(db.root, db.records, snapshot);
  authorize();
  const response = (result: Data, recorded: boolean) => {
    try {
      authorize();
      return result;
    } catch (error) {
      if (!recorded) throw error;
      return { status: "RECORDED", sequence: db.seq, withheld: true };
    }
  };
  const revision = c.current.revision,
    fingerprint = c.current.fingerprint;
  if (command.startsWith("trust ")) {
    const components = c.stack.items.map((item) => ({
      type: item.kind === "runtime" ? "application" : "library",
      "bom-ref": item.id,
      name: item.name,
      ...(item.resolved || item.observed
        ? { version: item.resolved ?? item.observed }
        : {}),
      properties: [
        { name: "squadron:ecosystem", value: item.ecosystem },
        { name: "squadron:scope", value: item.scope },
        { name: "squadron:component", value: item.component },
      ],
    }));
    const references = new Map<string, Set<string>>();
    for (const e of c.stack.edges) {
      if (!references.has(e.from)) references.set(e.from, new Set());
      references.get(e.from)!.add(e.to);
    }
    const inventory = {
      status: "INCOMPLETE",
      fingerprint,
      revision,
      components,
      declaredLicenses: c.sources.map((s) => ({
        id: s.id,
        license: s.license ?? null,
      })),
      dependencies: [...references].map(([ref, targets]) => ({
        ref,
        dependsOn: [...targets],
      })),
      unknownVersions: c.stack.coverage.unresolved,
      unknownLicense: c.sources.filter((s) => !s.license).length,
      advisories: "NOT_EXECUTED",
      sourceRefs: c.stack.items.map((i) => ({
        id: i.id,
        evidence: i.evidence,
      })),
      authority:
        "No signature verification. Inventory contains inferred technologies.",
      locks: [...db.records.values()]
        .filter((r) => ["MissionLock", "ScaffoldManifest"].includes(r.kind))
        .map((r) => ({ id: r.metadata.id, digest: r.spec.digest })),
    };
    if (o.execute)
      commit(db, [
        ...projections(db.root, db.records, c),
        audit(db, approval),
        db.change(
          "supply-chain/inventory.yaml",
          "SupplyInventory",
          "supply-inventory",
          inventory,
        ),
      ], undefined, authorize);
    const result = command === "trust sbom"
      ? {
          bomFormat: "CycloneDX",
          specVersion: "1.6",
          version: 1,
          components,
          dependencies: inventory.dependencies,
          compositions: [{ aggregate: "incomplete" }],
        }
      : inventory;
    return response(result, !!o.execute);
  }
  const key = id(o.id ?? "candidate"),
    path = "supply-chain/artifacts/" + key + ".yaml";
  const old = db.records.get(path)?.spec;
  const source = o.path ?? old?.path;
  check(
    source && (!old || source === old.path),
    "Specify --path inside the project or use the original registered path",
  );
  enforce(db, "workspace.read", source);
  const file = allowedInput(db, source);
  const bytes = readFileSync(file),
    sha256 = digest(bytes);
  if (command === "provenance record") {
    const record = {
      status: "RECORDED",
      path: source,
      sha256,
      bytes: bytes.length,
      revision,
      fingerprint,
      producer: "local-operator",
      buildInvocation: "UNKNOWN",
      configurationDigest: digest(JSON.stringify(c.stack.fingerprint)),
      runtime: process.version,
      platform: process.platform,
      architecture: process.arch,
      signature: "NOT_VERIFIED",
      approval: "BLOCKED",
      inputRefs: c.current.files
        .filter((f) => f.path.endsWith("lock.json"))
        .map((f) => f.sha256),
    };
    check(!old, "Immutable artifact ID already used. Select a new ID.");
    if (o.execute)
      commit(db, [
        ...projections(db.root, db.records, c),
        audit(db, approval),
        db.change(path, "Artifact", "artifact-" + key, record),
      ], undefined, authorize);
    return response({ ...record, status: o.execute ? "RECORDED" : "PREVIEW" }, !!o.execute);
  }
  check(old, "Record the original artifact before verification");
  const integrity = old.sha256 === sha256 ? "MATCH" : "MISMATCH";
  const fresh =
    old.fingerprint === fingerprint &&
    old.revision === revision &&
    old.configurationDigest === digest(JSON.stringify(c.stack.fingerprint));
  if (command === "provenance verify") {
    authorize();
    return {
      integrity,
      fresh,
      sha256,
      status: integrity === "MATCH" ? "VERIFIED" : "VIOLATED",
      scope: "SHA-256 bytes only. Producer and build identity unverified.",
    };
  }
  const proposal = "releases/proposals/" + key + ".yaml";
  const last = db.records.get(proposal)?.spec;
  if (command === "release readiness")
    check(last, "No release proposal for this artifact");
  const version =
    command === "release propose" ? semver(o.version ?? "") : last?.version;
  check(version, "Supply --version with a valid release version");
  const reasons = [
    "Missing qualified independent acceptance",
    "Unsigned producer and unverified deployment authorization",
  ];
  if (!fresh) reasons.push("Source or dependency snapshot changed");
  if (integrity !== "MATCH") reasons.push("Artifact was modified");
  if (last && last.policyHash !== approval.policyHash)
    reasons.push("Policy changed since proposal");
  const refs = [...db.records.values()]
    .filter((r) =>
      [
        "Spec",
        "ADR",
        "Intent",
        "Gate",
        "Change",
        "Evidence",
        "Finding",
        "Impact",
        "Compatibility",
      ].includes(r.kind),
    )
    .map((r) => ({
      id: r.metadata.id,
      kind: r.kind,
      version: r.metadata.version,
    }));
  const result = {
    status: integrity === "MATCH" ? "BLOCKED" : "REJECTED",
    stage: "PROPOSED",
    version,
    artifact: "artifact-" + key,
    sha256: old.sha256,
    observedHash: sha256,
    integrity,
    fresh,
    revision,
    fingerprint,
    policyHash: approval.policyHash,
    environment: "local",
    reasons,
    refs,
    delta: {
      changed: c.current.delta.changed,
      removed: c.current.delta.removed,
    },
    breakingChanges: "UNKNOWN",
    migration: "Review compatibility and restore feasibility with owner",
    rollback: [
      "Identify last approved artifact and data compatibility",
      "Define telemetry limits and abort triggers",
      "Obtain explicit authorization before rollback",
    ],
    deployment: "NOT_EXECUTED",
  };
  const recorded = command === "release propose" && o.execute;
  if (recorded)
    commit(db, [
      audit(db, approval),
      db.change(proposal, "Release", "release-" + key, result),
    ], undefined, authorize);
  return response(result, !!recorded);
}
