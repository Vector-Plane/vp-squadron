import { tracePlugin } from "../plugins/sdk.js";
import { digest } from "../policies/files.js";
import { type Entry, valid } from "../domain/record.js";
import { check } from "../policies/files.js";
import { schedule, type Graph } from "../graph/index.js";

export function trace(records: Entry[], strict = false) {
  const ids = new Map(records.map((r) => [valid(r).metadata.id, r]));
  check(ids.size === records.length, "Duplicate record IDs");
  const by = (kind: string) => records.filter((r) => r.kind === kind);
  const tasks = new Set(
    [...by("Plan"), ...by("DAG")].flatMap((r) =>
      r.spec.tasks.map((t: any) => t.id),
    ),
  );
  const scenarios = new Set(by("Catalog").flatMap((r) => r.spec.scenarios));
  const gaps: string[] = [];
  function ref(id: string, kind: string) {
    check(ids.get(id)?.kind === kind, "Missing " + kind + " reference " + id);
    return ids.get(id)!;
  }
  const stack = by("TechnologyStack")[0]?.spec;
  if (stack) {
    const sources = by("DocumentationSources")[0]?.spec.sources as
      any[] | undefined;
    const locks = by("DocumentationLock")[0]?.spec;
    check(
      sources &&
        locks?.fingerprint === stack.fingerprint &&
        locks.locks.length === stack.items.length &&
        sources.length === stack.items.length,
      "Incomplete technology locks",
    );
    const known = new Set();
    for (const [i, t] of stack.items.entries()) {
      const s = sources[i],
        l = locks.locks[i];
      check(
        !known.has(t.id) &&
          t.id === s.id &&
          t.id === l.technologyId &&
          l.sourceRef === s.id &&
          t.component === s.component &&
          s.component === l.component &&
          t.name === s.technology &&
          t.name === l.name &&
          t.ecosystem === s.ecosystem &&
          (t.resolved ?? t.observed ?? s.version) === s.version &&
          l.version === s.version &&
          s.status === l.status &&
          s.match === l.match &&
          l.contentHash === s.contentHash,
        "Duplicate or inconsistent technology reference",
      );
      known.add(t.id);
    }
    for (const index of by("DocumentationIndex"))
      for (const topic of index.spec.topics)
        check(
          known.has(topic.sourceRef),
          "Unknown documentation topic reference",
        );
    for (const graph of by("DependencyGraph"))
      for (const edge of graph.spec.edges)
        check(
          known.has(edge.from) && known.has(edge.to),
          "Unknown technology dependency",
        );
    for (const r of [
      ...by("DocumentationIndex"),
      ...by("DependencyGraph"),
      ...by("Compatibility"),
    ])
      check(r.spec.fingerprint === stack.fingerprint, "Stale stack reference");
  }
  for (const r of records)
    if (r.spec.consulted !== undefined) ref(r.spec.consulted, "Consultation");
  for (const r of [...by("ScaffoldCheckpoint"), ...by("ScaffoldManifest")])
    ref(r.spec.consultation, "Consultation");
  for (const r of by("Task"))
    if (r.spec.documentation?.id) ref(r.spec.documentation.id, "Consultation");
  const specs = by("Spec");
  if (strict)
    check(
      specs.length && by("Constitution").length,
      "Need constitution and SPEC",
    );
  for (const r of records) {
    const s = r.spec;
    if (r.kind === "PluginRecord") tracePlugin(s);
    if (r.kind === "ToolResult" || r.kind === "ToolReport")
      ref("decision-" + s.decision, "PolicyDecision");
    if (r.kind === "Release") ref(s.artifact, "Artifact");
    if (r.kind === "Budget") {
      ref(s.mission + "-mission", "Mission");
      const rows = Object.values<any>(s.attempts);
      check(
        s.charged === rows.length &&
          s.reserved === rows.filter((x) => x.status === "RESERVED").length &&
          s.charged <= s.attemptLimit &&
          s.reserved <= s.capacity,
        "Inconsistent budget reservations",
      );
    }
    if (r.kind === "MissionLock") {
      ref(s.mission + "-mission", "Mission");
      const { mission, skills, plugin, policyHash } = s;
      check(
        s.digest ===
          digest(
            JSON.stringify({
              mission,
              skills,
              plugin,
              policyHash,
              ...(s.requirements === undefined
                ? {}
                : { requirements: s.requirements }),
            }),
          ),
        "Changed resolution lock",
      );
    }
    if (r.kind === "RelationshipGraph") {
      const keys = new Set(s.nodes.map((n: any) => n.key));
      check(
        keys.size === s.nodes.length &&
          s.edges.every((e: any) => keys.has(e.from) && keys.has(e.to)),
        "Orphan relationship",
      );
    }
    if (r.kind === "DAG") schedule(s as Graph);
    if (r.kind === "Plan")
      schedule({
        tasks: s.tasks.map((t: any) => ({ ...t, writes: [] })),
        parallel: 6,
      });
    if (r.kind === "Spec") {
      const unique = new Set();
      for (const req of s.requirements) {
        check(!unique.has(req.id), "Duplicate requirement");
        unique.add(req.id);
        for (const t of req.tasks) check(tasks.has(t), "Missing task " + t);
        for (const v of req.scenarios)
          check(scenarios.has(v), "Missing scenario " + v);
        for (const e of req.evidence) {
          const proof = ref(e, "Evidence");
          check(
            Array.isArray(proof.spec.scenarioIds) &&
              req.scenarios.some((scenario: string) =>
                proof.spec.scenarioIds?.includes(scenario),
              ),
            "Evidence unrelated to requirement",
          );
        }
        if (
          !req.scenarios.every((scenario: string) =>
            req.evidence.some((e: string) => {
              const proof = ref(e, "Evidence").spec;
              return (
                proof.status === "VERIFIED" &&
                proof.scenarioIds?.includes(scenario) &&
                proof.project === by("Manifest")[0]?.spec.project &&
                proof.build &&
                proof.build === by("Discovery")[0]?.spec.fingerprint
              );
            }),
          )
        )
          gaps.push(req.id);
      }
    }
    if (r.kind === "ADR") {
      for (const v of s.specs) ref(v, "Spec");
      for (const e of s.evidence)
        check(
          ["Baseline", "Evidence"].includes(ids.get(e)?.kind ?? ""),
          "Missing ADR evidence",
        );
      if (s.supersedes)
        check(ref(s.supersedes, "ADR") !== r, "Cannot supersede self");
    }
    if (r.kind === "Change") check(ids.has(s.target), "Missing change target");
    if (r.kind === "Architecture")
      for (const e of s.edges)
        check(
          s.nodes.includes(e.fromId) && s.nodes.includes(e.toId),
          "Unknown architecture node",
        );
    if (r.kind === "Publication") for (const p of s.pages) ref(p, "Page");
    if (["Task", "Checkpoint", "Session"].includes(r.kind))
      ref(s.mission + "-mission", "Mission");
    if (["Gate", "Finding"].includes(r.kind))
      for (const e of s.evidence) ref(e, "Evidence");
    if (r.kind === "Gate" && s.status === "PASSED")
      check(
        s.evidence.length &&
          s.evidence.every(
            (e: string) => ref(e, "Evidence").spec.status === "VERIFIED",
          ),
        "Gate lacks verified evidence",
      );
    // No trusted signing authority is bundled. Never promote an imported self-declaration.
    if (["Spec", "ADR"].includes(r.kind))
      check(
        s.status === "PROPOSED",
        "Approval or supersession requires a qualified decision owner integration",
      );
  }
  if (strict) {
    check(!gaps.length, "Unverified requirements: " + gaps.join(", "));
    check(
      specs.every((r) => r.spec.status === "APPROVED"),
      "Missing trusted approval",
    );
  }
  return {
    records: records.length,
    specifications: specs.length,
    unverified: gaps,
    approval: "BLOCKED",
  };
}

// Structural coverage of the recorded journal. References and proposed
// decisions do not establish implementation, acceptance or permission.
export function reviewCoverage(records: Entry[]) {
  const { unverified, approval } = trace(records);
  const evidence = new Set(
    records.filter((r) => r.kind === "Evidence").map((r) => r.metadata.id),
  );
  const linked = new Set<string>();
  const decisions = {
    total: 0,
    withoutEvidence: 0,
    baselineOnly: 0,
    withReferences: 0,
  };
  for (const { kind, spec } of records) {
    if (kind !== "ADR") continue;
    decisions.total++;
    for (const id of spec.specs) linked.add(id);
    if (!spec.evidence.length) decisions.withoutEvidence++;
    else if (spec.evidence.some((id: string) => evidence.has(id)))
      decisions.withReferences++;
    else decisions.baselineOnly++;
  }
  const specifications = { total: 0, withoutDecision: 0 };
  const requirements = {
    total: 0,
    withoutEvidence: 0,
    withReferences: 0,
    unverified: unverified.length,
  };
  for (const { kind, metadata, spec } of records) {
    if (kind !== "Spec") continue;
    specifications.total++;
    if (!linked.has(metadata.id)) specifications.withoutDecision++;
    for (const requirement of spec.requirements) {
      requirements.total++;
      if (requirement.evidence.length) requirements.withReferences++;
      else requirements.withoutEvidence++;
    }
  }
  return { specifications, requirements, decisions, approval };
}
