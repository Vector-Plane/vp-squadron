import { discover } from "../discovery/index.js";
import type { MissionJournal } from "../domain/journal.js";
import { enforce } from "../governance/index.js";
import { Maestro } from "../maestro/index.js";
import { check, digest } from "../policies/files.js";

const hash = (value: unknown) => digest(JSON.stringify(value));
const sha256 = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
const revision = (value: unknown) =>
  typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
    ? value
    : null;

// A local view over the validated journal. No export, signing or delivery authority.
export function missionPassport(db: MissionJournal, mission: string) {
  const scope = { mission };
  const { policyHash } = enforce(db, "mission.inspect", mission, scope);
  const requireAccess = (action: string, resource: string) =>
    check(
      enforce(db, action, resource, scope).policyHash === policyHash,
      "Passport policy changed",
    );
  requireAccess("conformance.read", "journal");
  requireAccess("inventory", mission);
  requireAccess("git.read", "repository");
  const coordinator = new Maestro(db, mission);
  if (!db.records.has(coordinator.base + "mission.yaml"))
    return { status: "BLOCKED", reason: "MISSION_NOT_FOUND" };
  const events = db.events.filter((e) =>
    e.spec.path.startsWith(coordinator.base),
  );
  const intent = db.records.get("requirements/" + mission + ".yaml");
  const locks = db.records.get(coordinator.base + "locks.yaml");
  if (
    intent?.metadata.classification === "RESTRICTED" ||
    events.some((e) => e.spec.record.metadata.classification === "RESTRICTED")
  )
    return { status: "BLOCKED", reason: "RESTRICTED_MISSION" };
  const expected = sha256(locks?.spec.requirements);
  const actual = intent ? hash(intent.spec) : null;
  const requirements = {
    expected,
    actual,
    comparison:
      expected === null && actual === null
        ? "UNVERIFIED"
        : expected === actual
          ? "MATCH"
          : "STALE",
  };
  const planned = coordinator.get("mission");
  const dag = coordinator.get("dag");
  check(
    db.records.get(coordinator.base + "mission.yaml")?.kind === "Mission" &&
      db.records.get(coordinator.base + "dag.yaml")?.kind === "DAG" &&
      (!intent ||
        (intent.kind === "Intent" && intent.spec.mission === mission)) &&
      (!locks ||
        (locks.kind === "MissionLock" && locks.spec.mission === mission)),
    "Invalid mission binding",
  );
  const tasks = coordinator.status().tasks.map((t, i) => {
    check(
      t.mission === mission &&
        t.task === dag.tasks[i].id &&
        db.records.get(coordinator.base + "tasks/" + t.task + ".yaml")?.kind ===
          "Task",
      "Task scope mismatch",
    );
    return {
      task: t.task,
      state: t.state,
      attempt:
        Number.isSafeInteger(t.attempt) && t.attempt >= 0 ? t.attempt : null,
      criterionDigest: hash(dag.tasks[i].acceptance),
      observationDigest:
        t.actual === undefined ? null : hash([t.expected, t.actual]),
    };
  });
  const beforeGit = () => {
    db.current();
    requireAccess("inventory", mission);
    requireAccess("git.read", "repository");
  };
  const current = discover(db.root, undefined, {
    skipNestedProjects: true,
    beforeGit,
  });
  const target = {
    revision: revision(planned.revision),
    fingerprint: sha256(planned.fingerprint),
  };
  const observed = {
    revision: revision(current.revision),
    fingerprint: current.fingerprint,
  };
  const stale =
    (target.fingerprint && target.fingerprint !== observed.fingerprint) ||
    (target.revision &&
      observed.revision &&
      target.revision !== observed.revision);
  const nested = current.excluded.some((e) => e.reason === "nested-project");
  const comparison = nested
    ? "UNVERIFIED"
    : stale
      ? "STALE"
      : !target.revision || !observed.revision || !target.fingerprint
        ? "UNVERIFIED"
        : "MATCH";
  const checkpoints = events.filter(
    (e) =>
      e.spec.record.kind === "Checkpoint" &&
      e.spec.path.startsWith(coordinator.base + "checkpoints/"),
  );
  const latest = checkpoints.at(-1)?.spec;
  if (latest)
    check(latest.record.spec.mission === mission, "Checkpoint scope mismatch");
  const passport = {
    schemaVersion: 1,
    mission,
    classification: "PRIVATE",
    policyHash,
    requirements,
    plannedPolicyHash: sha256(locks?.spec.policyHash),
    subject: { target, observed, comparison, planDigest: hash(dag) } as const,
    inventory: {
      engine: current.engine,
      coverage: current.coverage,
      edges: current.architecture.edges.length,
      confidence: current.architecture.confidence,
      criticalPaths: current.architecture.criticalPaths.length,
      limits: [
        "ELIGIBLE_FILES_ONLY",
        "NO_RUNTIME_TRACE",
        "NON_ATOMIC_WORKTREE_SCAN",
        ...(nested ? ["NESTED_SCOPE_EXCLUDED"] : []),
      ],
    },
    state: planned.state,
    tasks,
    journal: {
      sequence: db.seq,
      head: db.events.at(-1)?.spec.digest,
      missionEvents: events.length,
      checkpoints: checkpoints.length,
      latestCheckpoint: latest
        ? {
            sequence: latest.sequence,
            eventDigest: latest.digest,
            precedingHead: sha256(latest.record.spec.head),
            lockDigest: sha256(latest.record.spec.lockDigest),
          }
        : null,
    },
    // Local task comparisons and project-wide harness verdicts lack independently
    // attested bindings to this exact mission, scope and inventoried content.
    gates: [
      {
        id: "intent-binding",
        result: requirements.comparison === "STALE" ? "FAIL" : "UNVERIFIED",
        reason: requirements.comparison,
      },
      {
        id: "policy-binding",
        result: !locks
          ? "UNVERIFIED"
          : locks.spec.policyHash === policyHash
            ? "PASS"
            : "FAIL",
        reason: !locks
          ? "MISSING"
          : locks.spec.policyHash === policyHash
            ? "MATCH"
            : "STALE",
      },
      {
        id: "planned-subject",
        result:
          comparison === "STALE"
            ? "FAIL"
            : comparison === "MATCH"
              ? "PASS"
              : "UNVERIFIED",
        reason: comparison,
      },
      {
        id: "independent-evidence",
        result: "BLOCKED",
        reason: "NO_VERIFIED_MISSION_BINDING",
      },
      {
        id: "independent-review",
        result: "UNVERIFIED",
        reason: "REVIEW_NOT_ATTESTED",
      },
    ],
    delivery: "NOT_AUTHORIZED",
    externalEffects: "UNKNOWN",
  };
  beforeGit();
  return {
    status: "OBSERVED",
    readOnly: true,
    assurance: "BLOCKED",
    passport,
    digest: hash(passport),
  };
}
