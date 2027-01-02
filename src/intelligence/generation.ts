import { skillPin } from "../skills/registry.js";
import { enforce, audit } from "../governance/index.js";
import { randomUUID } from "node:crypto";
import { plan, apply } from "../foundry/index.js";
import { type Data, load } from "../domain/record.js";
import type { Technology } from "../stack/index.js";
import { offlineSource } from "../resolver/index.js";
import { check, safe } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import {
  paths,
  commit,
  projections,
  consultation,
  packChange,
  collect,
  usable,
  type Collection,
  type Options,
} from "./registry.js";

function design(db: Journal, p: Data, consulted: string) {
  const suffix = p.digest.slice(0, 14);
  const { intent, users, features, acceptance, constraints } = p.inputs;
  const specId = "product-" + suffix;
  const goals = acceptance.map((accept: string, i: number) => ({
    id: "AC-" + (i + 1),
    type: "functional",
    acceptance: accept,
    tasks: ["implement-" + suffix],
    scenarios: ["journey-" + suffix + "-" + (i + 1)],
    evidence: [],
  }));
  const set = [
    db.change(
      "architecture/blueprints.yaml",
      "BlueprintSelection",
      "selected-blueprint",
      {
        blueprint: p.blueprint,
        version: p.version,
        architecture: p.architecture,
        commands: p.commands,
        consulted,
      },
    ),
    db.change("governance/product.yaml", "Constitution", "product-guidance", {
      principles: [
        "respect module boundaries",
        "minimal dependencies",
        "plan external acceptance before implementation",
      ],
      constraints: [
        ...constraints,
        "No infrastructure or automatic deployment",
      ],
      security:
        "Validate boundaries. Externalize secrets and review every authorization rule.",
      testing: "Separate sibling observer and independent verification",
      guidance: p.constitution,
    }),
    db.change(
      "missions/product-" + suffix + "/plan.yaml",
      "Plan",
      "plan-" + suffix,
      { tasks: [{ id: "implement-" + suffix, depends: [], scope: intent }] },
    ),
    db.change(
      "quality/product-" + suffix + ".yaml",
      "Catalog",
      "cases-" + suffix,
      { scenarios: goals.map((g: Data) => g.scenarios[0]) },
    ),
    db.change("specifications/" + specId + ".yaml", "Spec", specId, {
      purpose: intent,
      stakeholders: users,
      stories: features,
      scope: p.blueprint,
      nonScope:
        "Feature delivery and production operations require separate authorization",
      contracts: [p.blueprint + "@" + p.version],
      workflows: features,
      risks: constraints,
      failures: ["unavailable platform", "baseline diverged"],
      status: "PROPOSED",
      requirements: goals,
      consulted,
    }),
    db.change(
      "architecture/decisions/" + specId + ".yaml",
      "ADR",
      "adr-" + suffix,
      {
        context: intent,
        drivers: ["minimal complexity", ...constraints],
        alternatives: p.architecture.options.map((o: unknown) =>
          JSON.stringify(o),
        ),
        decision: String(p.architecture.chosen),
        rationale:
          "Selected by the requested workload, pinned tooling and constraints",
        consequences: [
          "build and validate in isolation",
          "reconcile changes with the original generated baseline",
        ],
        status: "PROPOSED",
        review: "Independent architecture review pending",
        specs: [specId],
        evidence: [],
        consulted,
      },
    ),
  ];
  return set.filter(
    (c) =>
      !db.records.has(c.path) ||
      ["BlueprintSelection", "Constitution"].includes(c.record.kind),
  );
}

export async function generate(
  db: Journal,
  c: Collection,
  command: string,
  input: Data | undefined,
  o: Options,
  source: { authorize: () => void; scan: () => Collection["current"] },
) {
  const manifest = db.records.get(paths.manifest)?.spec;
  const checkpoint = db.records.get(paths.checkpoint)?.spec;
  const last = db.records.get(paths.plan)?.spec;
  const pending = checkpoint?.phase === "APPLYING" ? last : undefined;
  const data = input ?? pending?.inputs ?? last?.inputs ?? manifest?.inputs;
  check(data, "Specify --file with an approved intent YAML relative to target");
  if (command === "foundry reconcile")
    check(manifest || pending, "Nothing managed. Use foundry plan first");
  const p: Data = await plan(
    db.root,
    c.stack.lifecycle,
    data,
    manifest as any,
    pending as any,
  );
  source.authorize();
  if (pending)
    check(
      pending.digest === checkpoint?.digest &&
        JSON.stringify(pending.inputs) === JSON.stringify(p.inputs),
      "Unfinished generation. Reconcile with original inputs",
    );
  const target: Technology[] = Object.entries(p.versions ?? {}).map(
    ([name, version]) => ({
      id: "intended-" + name,
      component: ".",
      ecosystem: ["flutter", "dart"].includes(name) ? "pub" : "npm",
      name,
      observed: p.runtime.observed[name] ?? null,
      resolved: null,
      declared: String(version),
      scope: "toolchain",
      usage: "UNVERIFIED",
      resolution: "EXACT",
      slot: name,
      identity: name,
      kind: "toolchain",
      evidence: [
        { path: paths.plan, sha256: p.digest, role: "requested toolchain" },
      ],
    }),
  );
  const sources = target.map((t) => offlineSource(db.root, t));
  const pack = consultation(
    "foundry/" + p.blueprint,
    "scaffold architecture and runtime",
    sources,
    target,
  );
  const ready =
    sources.length > 0 &&
    sources.every(
      (s) =>
        usable(s) &&
        s.match === "EXACT" &&
        s.version === p.versions[s.technology],
    );
  const skill = skillPin(db, "foundry");
  const result = {
    skillLock: { digest: skill.digest, status: skill.status },
    ...p,
    documentation: pack,
    materialVersionVerified: ready,
    review: "PROPOSED",
  };
  if (o.dry) return result;
  if (command === "foundry plan" && !pending) {
    const consult = packChange(db, pack);
    const batch = [
      ...projections(db.root, db.records, c),
      consult,
      db.change(
        paths.plan,
        "ScaffoldPlan",
        "scaffold-plan",
        {
          ...p,
          skillDigest: skill.digest,
          consulted: consult.record.metadata.id,
          sources,
        },
        "SCAFFOLD_PLANNED",
      ),
    ];
    if (p.status !== "BLOCKED")
      batch.push(...design(db, p, consult.record.metadata.id));
    commit(db, batch, undefined, source.authorize);
    return result;
  }
  if (
    !o.execute ||
    p.status === "BLOCKED" ||
    (p.status === "UNCHANGED" && !pending)
  )
    return result;
  check(
    command !== "foundry plan",
    "Use foundry reconcile to recover an unfinished operation",
  );
  check(
    ready,
    "Required toolchain documentation unavailable. Resolve version evidence before applying.",
  );
  check(
    last &&
      last.status === "PLANNED" &&
      JSON.stringify(last.inputs) === JSON.stringify(p.inputs) &&
      last.blueprint === p.blueprint &&
      last.version === p.version,
    "Run foundry plan with these inputs and review proposed changes",
  );
  if (!pending)
    check(
      last.digest === p.digest &&
        JSON.stringify(last.files) === JSON.stringify(p.files),
      "Plan changed. Review a new plan",
    );
  else
    check(
      JSON.stringify(last.files) === JSON.stringify(checkpoint!.expected) &&
        p.files.length === last.files.length &&
        p.files.every((f: Data, i: number) => {
          const prior = last.files[i];
          if (
            prior.path !== f.path ||
            prior.baseline !== f.baseline ||
            prior.proposed !== f.proposed
          )
            return false;
          return (
            (prior.action === f.action && prior.current === f.current) ||
            (f.current === f.proposed &&
              ((prior.action === "CREATE" && f.action === "RECOVERED") ||
                (prior.action === "UPDATE" && f.action === "UNCHANGED")))
          );
        }),
      "Template changed during interrupted application",
    );
  const guard = enforce(db, "foundry.apply", p.blueprint);
  check(
    skill.status === "RESOLVED" && last.skillDigest === skill.digest,
    "Missing or changed Foundry skill. Review a new plan.",
  );
  const policy = load(safe(db.root, ".squadron/config/foundry-policy.yaml"));
  check(
    policy.version === 1 &&
      policy.requireExecute === true &&
      policy.allowShellHooks === false &&
      policy.allowReplacementOfUserChanges === false &&
      policy.maxAttempts === 3,
    "Unsupported Foundry policy",
  );
  const attempts = pending ? checkpoint!.attempts + 1 : 1;
  check(
    attempts <= policy.maxAttempts,
    "Generation attempts exhausted. Escalate for manual inspection.",
  );
  const lease = db.lease(randomUUID(), 30000);
  try {
    const executed = packChange(db, pack);
    const checkpointFor = (phase: string) =>
      db.change(
        paths.checkpoint,
        "ScaffoldCheckpoint",
        "scaffold-checkpoint",
        {
          digest: last.digest,
          skillDigest: skill.digest,
          blueprint: p.blueprint,
          consultation: executed.record.metadata.id,
          phase,
          attempts,
          fence: lease.fence,
          expected: pending ? checkpoint!.expected : last.files,
        },
        "SCAFFOLD_" + phase,
      );
    commit(
      db,
      [audit(db, guard), executed, checkpointFor("APPLYING")],
      lease,
      source.authorize,
    );
    source.authorize();
    const applied = await apply(db.root, p as any, manifest as any, () => {
      db.heartbeat(lease, 30000);
      source.authorize();
      check(
        enforce(db, "foundry.apply", p.blueprint).policyHash ===
          guard.policyHash,
        "Policy changed",
      );
    });
    const managed = db.change(
      paths.manifest,
      "ScaffoldManifest",
      "scaffold-manifest",
      { ...applied, consultation: executed.record.metadata.id },
      "SCAFFOLD_INTEGRATED",
    );
    const next = new Map(db.records).set(managed.path, managed.record);
    const after = collect(db.root, next, source.scan());
    commit(
      db,
      [managed, ...projections(db.root, next, after), checkpointFor("APPLIED")],
      lease,
      source.authorize,
    );
    return { ...applied, review: "BLOCKED", verification: "NOT_EXECUTED" };
  } finally {
    db.release(lease);
  }
}
