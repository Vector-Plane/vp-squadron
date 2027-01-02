import { continuityView } from "../domain/continuity.js";
import { currentSettings, homes, version } from "../config/local.js";
import { portfolio } from "../workspace/index.js";
import { dataStatus, mayExportHistory } from "../backup/inventory.js";
import { storage } from "../config/doctor.js";
import type { Journal } from "../storage/journal.js";
import { schedule, type Graph } from "../graph/index.js";
import { check } from "../policies/files.js";
import type { Data, Entry } from "../domain/record.js";
import { agents } from "../agents/index.js";
import { installations, harnesses } from "../hosts/discovery.js";
import { decide, enforce, sharePolicy, withheld } from "../governance/index.js";
import { resumePermitted } from "../maestro/decision.js";
import { reviewCoverage } from "../specs/index.js";
import { gates } from "../quality/index.js";
import { failures } from "../recovery/inspect.js";
import { TaskReader, taskRecords } from "./task-facts.js";

// No generic record serialization. Project data is untrusted even for a local operator.
const label = (s: unknown) =>
  typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(s)
    ? s
    : "UNKNOWN";
const enumValue = (s: unknown) =>
  typeof s === "string" && /^[A-Z][A-Z_]{0,55}$/.test(s) ? s : "UNKNOWN";
const n = (s: unknown) =>
  typeof s === "number" && Number.isSafeInteger(s) && s >= 0 ? s : null;
const date = (s: unknown) =>
  typeof s === "string" && Number.isFinite(Date.parse(s))
    ? new Date(s).toISOString()
    : null;
const hash = (s: unknown) =>
  typeof s === "string" && /^[0-9a-f]{64}$/.test(s) ? s.slice(0, 12) : null;
// The event tail spans resource categories. Partial filtering cannot safely
// distinguish all correlations, so withhold the aggregate on a narrower deny.
export function mayInspect(db: Journal) {
  if (
    db.events.some(
      (e) =>
        e.metadata.classification === "RESTRICTED" ||
        e.spec.record.metadata.classification === "RESTRICTED",
    )
  )
    return false;
  return [
    "center.read",
    "data.read",
    "workspace.read",
    "inventory",
    "mission.inspect",
    "host.read",
    "harness.read",
    "skill.read",
    "plugin.read",
    "docs.read",
    "conformance.read",
  ].every(
    (action) => decide(db, action, "control-center").decision === "ALLOW",
  );
}
// Only a caller that shows the facts of each task passes their reader.
type WriterObservation = { writer: ReturnType<Journal["writerStatus"]> };

function missionProjection(
  db: Journal,
  records: Entry[],
  reader?: TaskReader,
  observed?: WriterObservation,
) {
  const read = (name: string): Data =>
    db.records.get(name + ".yaml")?.spec ?? {};
  // Match only the current Maestro writer. Never expose its fence to clients.
  // An observed absence belongs to the same cut as the mission records.
  const writer = observed ? observed.writer : db.writerStatus();
  // Reads the whole history, so only callers that show it pay for it.
  let view: ReturnType<typeof continuityView> | undefined;
  return records
    .filter((r) => r.kind === "Mission")
    .map((r) => {
      const name = r.metadata.id.slice(0, -8);
      const base = "missions/" + name + "/";
      const dag = read(base + "dag");
      const loop = read(base + "loop");
      const budget = read("operations/budgets/" + name);
      const session = read(base + "sessions/" + r.spec.session);
      const executing =
        r.spec.state === "RUNNING" &&
        writer &&
        writer.owner === r.spec.session &&
        session.state === "ACTIVE" &&
        session.session === r.spec.session &&
        session.mission === name &&
        budget.mission === name &&
        db.records.get("operations/budgets/" + name + ".yaml")?.kind ===
          "Budget" &&
        [
          writer.expires,
          budget.started,
          budget.wallLimitMs,
          budget.recoveryReserveMs,
          loop.deadlineMs,
        ].every((v) => n(v) !== null);
      const planned = (dag.tasks as Graph["tasks"]) ?? [];
      const entries = taskRecords(db.records, name, planned);
      const tasks = planned.map((t) => {
        const task: Data = entries.get(t.id)?.spec ?? {};
        const attempt = budget.attempts?.[task.attemptId];
        const active =
          executing &&
          attempt?.status === "RESERVED" &&
          attempt.session === task.session &&
          attempt.task === t.id &&
          task.session === r.spec.session &&
          ["IN_PROGRESS", "REMEDIATING"].includes(task.state) &&
          n(attempt.started) !== null &&
          n(task.started) !== null;
        const until = active
          ? Math.min(
              writer.expires,
              budget.started +
                budget.wallLimitMs -
                budget.recoveryReserveMs +
                (n(budget.pausedMs) ?? 0),
              task.started +
                (n(task.deadlineMs) ?? loop.deadlineMs) +
                (n(budget.pausedMs) ?? 0) -
                (n(task.pausedBeforeMs) ?? 0),
              t.action === "wait"
                ? (n(attempt.resumed) ?? attempt.started) + (t.ms ?? NaN)
                : Infinity,
            )
          : 0;
        return {
          id: label(t.id),
          activeUntil: until > Date.now() ? until : null,
          owner: label(task.owner),
          role: label(task.role),
          effort: enumValue(task.effort),
          session: label(task.session),
          action: label(t.action),
          state: enumValue(task.state),
          depends: t.depends.map(label),
          attempt: n(task.attempt),
          documentation: enumValue(task.documentation?.status),
          resources: t.writes.length,
        };
      });
      const facts = reader?.read(
        {
          mission: name,
          graph: { ...(dag as Graph), tasks: planned },
          budget,
          session: r.spec.session,
          executing: !!executing && writer.expires > Date.now(),
          active: new Set(
            planned.flatMap((t, i) => (tasks[i].activeUntil ? [t.id] : [])),
          ),
        },
        entries,
      );
      return {
        id: label(name),
        get continuity() {
          return (view ??= continuityView(db))(name);
        },
        state: enumValue(r.spec.state),
        at: date(r.metadata.createdAt),
        tasks: tasks.map((task, i) => Object.assign(task, facts?.(planned[i]))),
        waves: dag.waves?.length ?? 0,
        parallel: n(dag.parallel),
        maxAttempts: n(loop.maxAttempts),
        deadlineMs: n(loop.deadlineMs),
        session: label(r.spec.session),
      };
    })
    .reverse();
}

// True at the sequence it names, while other processes keep recording.
function observation<T extends object>(
  db: Journal,
  project: (records: Entry[]) => T,
) {
  const policy = enforce(db, "mission.inspect", "journal").policyHash;
  check(mayInspect(db), "Aggregate access restricted by policy");
  const result = project([...db.records.values()]);
  check(
    mayInspect(db) &&
      enforce(db, "mission.inspect", "journal").policyHash === policy,
    "Stale policy",
  );
  return {
    schema: "squadron/v3",
    status: "OBSERVED",
    scope: "local",
    readOnly: true,
    sequence: db.seq,
    ...result,
  };
}

export function observeReview(db: Journal) {
  return observation(db, (records) => ({
    ...reviewCoverage(records),
    observedAt: new Date().toISOString(),
  }));
}

// Return only counts. A current lease is evidence for a task, never for the
// number of live processes or agents in the operator's host.
export function observeStatus(db: Journal) {
  return observation(db, (records) => {
    const missions = missionProjection(db, records);
    const observed = Date.now();
    const tasks = {
      total: 0,
      completed: 0,
      blocked: 0,
      inProgress: 0,
      active: 0,
    };
    const waves = { total: 0, completed: 0, active: 0 };
    for (const mission of missions) {
      const base = "missions/" + mission.id + "/";
      const dag = db.records.get(base + "dag.yaml");
      check(
        db.records.get(base + "mission.yaml")?.kind === "Mission" &&
          dag?.kind === "DAG",
        "Missing mission plan",
      );
      const byTask = new Map(mission.tasks.map((t) => [t.id, t]));
      // Independent work can finish out of order. A checkpoint index isn't
      // a count, and older checkpoints don't carry one.
      for (const wave of schedule(dag.spec as Graph).waves) {
        let complete = true,
          active = false;
        for (const id of wave) {
          const task = byTask.get(id);
          const record = db.records.get(base + "tasks/" + id + ".yaml");
          check(
            task &&
              record?.kind === "Task" &&
              record.spec.mission === mission.id &&
              record.spec.task === id,
            "Inconsistent task",
          );
          tasks.total++;
          if (task.state === "COMPLETED") tasks.completed++;
          else complete = false;
          if (task.state === "BLOCKED") tasks.blocked++;
          if (task.state === "IN_PROGRESS") tasks.inProgress++;
          if (task.activeUntil && task.activeUntil > observed) {
            tasks.active++;
            active = true;
          }
        }
        waves.total++;
        if (complete) waves.completed++;
        if (active) waves.active++;
      }
    }
    check(
      tasks.total === records.filter((r) => r.kind === "Task").length,
      "Unmapped tasks",
    );
    const last = db.events.findLast((e) =>
      ["Mission", "Task", "Checkpoint"].includes(e.spec.record.kind),
    );
    return {
      observedAt: new Date(observed).toISOString(),
      lastMissionEventAt: date(last?.metadata.createdAt),
      missions: { total: missions.length },
      waves,
      tasks,
      agents: "UNKNOWN",
    };
  });
}

export function snapshot(db: Journal, after: number = 0) {
  if (!mayInspect(db)) throw Error("Aggregate access restricted by policy");

  // The event prefix is append-only. An append across this read requires
  // a fresh request. Keep disk and Git inspection outside the writer check.
  db.current();
  const observed = { writer: db.writerStatus() };
  db.current();
  const records = [...db.records.values()];
  const by = (type: string) => records.filter((r) => r.kind === type);
  const read = (name: string): Data =>
    db.records.get(name + ".yaml")?.spec ?? {};
  const manifest = read("manifest");
  // The commit comes from Git, and a backup covers every reading, Git included.
  const git = decide(db, "git.read", "repository").decision === "ALLOW";
  const c = currentSettings(),
    store = git ? dataStatus(db) : null,
    registry = portfolio(homes().data, db.root);
  const member = registry.projects.find(
    (p) => p.current && p.project === manifest.project,
  );
  const rollup = member
    ? registry.projects
        .filter((p) => p.workspace === member.workspace)
        .map((p) => ({
          id: label(p.id),
          current: p.current,
          active: p.active,
          status: enumValue(p.status),
        }))
    : [];
  const disk = storage(db.root);

  const coverage = read("discovery/inventory");
  const stats = read("documentation/index").statistics ?? {};
  const stack = read("discovery/technology-stack").coverage ?? {};
  const allowed = (action: string) =>
    decide(db, action, "control-center").decision === "ALLOW";
  const ledger = failures(db.events);
  const projected = missionProjection(
    db,
    records,
    new TaskReader(db, label),
    observed,
  );
  // The operator can inspect several missions with different resume grants.
  const view = { root: db.root, records: db.records };
  const missions = sharePolicy(view, () =>
    projected.map((mission) => ({
      ...mission,
      resumeAllowed: resumePermitted(view, mission.id),
      failure: ledger.current(mission.id),
    })),
  );
  const extensions = records.filter((r) =>
    ["SkillRecord", "PluginRecord"].includes(r.kind),
  );
  const { gates: quality, status } = gates(records, db.events);
  const apps = allowed("harness.read") ? harnesses(db.root) : [];
  const hostData = allowed("host.read") ? installations(db.root) : [];
  const show = (k: string) =>
    by(k).map((r) => ({
      id: label(r.metadata.id),
      at: r.metadata.createdAt,
      version: r.metadata.version,
      status: enumValue(r.spec.status ?? r.spec.state),
    }));
  const page = db.events.slice(Math.max(after, db.seq - 50));
  return {
    version: 1,
    sequence: db.seq,
    at: new Date().toISOString(),
    retainedFrom: Math.max(db.seq - 49, 1),
    truncated: db.seq - after > 50,
    project: {
      id: label(manifest.project),
      protocol: label(manifest.protocol),
      classification: enumValue(coverage.classification),
      revision: git
        ? (hash(coverage.revision) ?? label(coverage.revision))
        : withheld,
      source: hash(coverage.fingerprint),
      files: n(coverage.coverage?.eligible),
      excluded: n(coverage.coverage?.excluded),
      records: records.length,
    },
    federation: {
      workspace: member ? label(member.workspace) : "UNREGISTERED",
      members: rollup,
    },
    setup: {
      version,
      setup: c ? "READY" : "NOT_INITIALIZED",
      profile: c?.profile ?? "Repository defaults",
      integration: c?.integration ?? "manual",
      documentation: c?.documentation ?? "offline by default",
      retentionDays: c?.retentionDays ?? 30,
      freeMiB: Math.floor(disk.freeBytes / 1048576),
      writable: disk.writable ? "YES" : "NO",
      backupReceipts: store?.snapshotsRecorded ?? withheld,
      lastBackup: store
        ? (date(store.lastSnapshotAt) ?? "No receipt")
        : withheld,
      encryption: store?.encryption ?? withheld,
      lastRestore: store
        ? (date(
            [...db.records].findLast(([p]) => p.startsWith("data/restore"))?.[1]
              .metadata.createdAt,
          ) ?? "No receipt")
        : withheld,
    },
    platform: {
      node: process.versions.node,
      os: process.platform,
      cpu: process.arch,
      invoker: "UNKNOWN",
    },
    runtimes: hostData,
    harnesses: apps,
    missions,
    agents: agents().map((a) => ({
      id: a.id,
      role: a.role,
      minimum: a.minimum,
      domain: a.domain,
      tools: a.tools,
    })),
    sessions: by("Session")
      .map((r) => ({
        id: label(r.spec.session),
        mission: label(r.spec.mission),
        state: enumValue(r.spec.state),
        at: date(r.metadata.createdAt),
      }))
      .reverse()
      .slice(0, 100),
    checkpoints: by("Checkpoint")
      .slice(-100)
      .reverse()
      .map((r) => ({
        id: label(r.metadata.id),
        mission: label(r.spec.mission),
        sequence: n(r.spec.sequence),
        completed: r.spec.completed?.length,
        pending: r.spec.pending?.length,
        at: date(r.metadata.createdAt),
      })),
    knowledge: {
      total: n(stack.total),
      direct: n(stack.direct),
      transitive: n(stack.transitive),
      exact: n(stack.exact),
      verified: n(stats.verified),
      unresolved: n(stats.unresolved),
      stale: n(stats.stale),
      consultations: by("Consultation").length,
    },
    extensions: extensions
      .slice(-100)
      .map((r) => ({
        id: label(r.metadata.id),
        engine: r.kind === "SkillRecord" ? "Skill" : "Plugin",
        category: label(r.spec.category),
        status: enumValue(r.spec.status),
        version: r.metadata.version,
      }))
      .reverse(),
    sources: (read("documentation/sources/catalog").sources ?? [])
      .filter((s: Data) => s.publisher)
      .map((s: Data) => ({
        id: label(s.technology),
        version: label(s.version),
        match: enumValue(s.match),
        status: enumValue(s.status),
        method: enumValue(s.method),
        at: date(s.retrievedAt),
        expires: date(s.expiresAt),
      }))
      .slice(0, 100),
    acceptance: status,
    quality: quality.map((g) => ({ name: g.name, status: g.status })),
    evidence: by("Evidence")
      .slice(-100)
      .map((r) => ({
        id: label(r.metadata.id),
        status: enumValue(r.spec.status),
        digest: hash(r.spec.digest),
        observations: n(r.spec.observations),
        at: date(r.metadata.createdAt),
      }))
      .reverse(),
    decisions: by("PolicyDecision")
      .slice(-50)
      .map((r) => ({
        id: label(r.metadata.id),
        action: label(r.spec.action),
        decision: enumValue(r.spec.decision),
        at: r.metadata.createdAt,
      }))
      .reverse(),
    approvals: show("Approval"),
    releases: show("Release"),
    specs: show("Spec"),
    adrs: show("ADR"),
    builds: show("Build"),
    permissions: {
      plan: git && allowed("inventory") && allowed("mission.plan"),
      run: git && allowed("inventory") && allowed("mission.run"),
      resume: git && allowed("inventory") && allowed("docs.read") && allowed("mission.resume"),
      pause: allowed("mission.pause"),
      refresh: allowed("host.read") && allowed("harness.read"),
      handoff: mayExportHistory(db, "control-center"),
      acknowledge: allowed("report.write"),
    },
    events: page.map((e) => ({
      sequence: e.spec.sequence,
      action: enumValue(e.spec.action),
      kind: label(e.spec.record.kind),
      at: e.metadata.createdAt,
      correlation: label(e.spec.correlation),
    })),
  };
}

export async function extensionSnapshot(db: Journal) {
  enforce(db, "center.read", "extensions");
  let skills = null,
    plugins = null,
    rejected = null;
  try {
    if (decide(db, "skill.read", "catalog").decision === "ALLOW") {
      const { inventory, view } = await import("../skills/registry.js");
      enforce(db, "skill.read", "catalog");
      skills = inventory(db)
        .map(view)
        .map((s) => ({
          id: label(s.id),
          version: label(s.version),
          grade: label(s.grade),
          mode: label(s.mode),
          status: enumValue(s.status),
          digest: hash(s.digest),
        }));
    }
  } catch {
    /* Display unavailable, never trust incomplete metadata */
  }
  try {
    if (decide(db, "plugin.read", "catalog").decision === "ALLOW") {
      const { pluginInventory } = await import("../plugins/registry.js");
      enforce(db, "plugin.read", "catalog");
      const list = pluginInventory(db);
      rejected = list.rejected.length;
      plugins = list.plugins.map((s) => ({
        id: label(s.id),
        version: label(s.version),
        status: enumValue(s.status),
        trust: enumValue(s.trust),
        digest: hash(s.digest),
        claims: n(s.claims?.length),
      }));
    }
  } catch {
    /* Permission, metadata or source failure */
  }
  return { skills, plugins, rejected };
}

export function replay(db: Journal, after: number) {
  if (!mayInspect(db)) throw Error("Aggregate access restricted by policy");
  const events = db.events.slice(after, after + 100).map((e) => ({
    sequence: n(e.spec.sequence),
    action: enumValue(e.spec.action),
    kind: label(e.spec.record.kind),
    at: date(e.metadata.createdAt),
    correlation: label(e.spec.correlation),
  }));
  return {
    sequence: db.seq,
    after,
    events,
    more: after + events.length < db.seq,
    gap: events.some((e, i) => e.sequence !== after + i + 1),
  };
}

// Mission progress and the events after a cursor, from one short-lived read.
// A caller that falls far behind gets only the newest events.
// Events are immutable, so the result stays true at its own sequence while a
// mission keeps writing. The next read picks up what came after.
export function observeProgress(
  db: Journal,
  after: number | null,
  limit: number,
  observed?: WriterObservation,
) {
  return observation(db, (records) => {
    const projected = missionProjection(db, records, undefined, observed);
    const missions = projected.map((mission) => {
      const dag = db.records.get("missions/" + mission.id + "/dag.yaml");
      if (dag?.kind !== "DAG") return { ...mission, waves: null };
      // Positions in the task list. Raw task IDs never leave the projection.
      const graph = dag.spec as Graph;
      const at = new Map(graph.tasks.map((t, i) => [t.id, i]));
      return {
        ...mission,
        waves: schedule(graph).waves.map((w) => w.map((id) => at.get(id)!)),
      };
    });
    // A cursor from another history restarts at the newest events.
    const known = after !== null && after <= db.seq ? after : 0;
    const start = Math.max(known, db.seq - limit);
    const events: ReturnType<typeof replay>["events"] = [];
    while (start + events.length < db.seq)
      events.push(...replay(db, start + events.length).events);
    return {
      observedAt: new Date().toISOString(),
      // This read trusts the journal. It does not compare the runbook files.
      runbook: "NOT_CHECKED",
      missions,
      events,
    };
  });
}
