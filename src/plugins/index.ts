import { randomUUID } from "node:crypto";
import { type Journal, type Change } from "../storage/journal.js";
import { type Data, load } from "../domain/record.js";
import { check, id } from "../policies/files.js";
import { audit, decide, allowedInput } from "../governance/index.js";
import {
  EventWindow,
  tracePlugin,
  sdkVersion,
  type Contribution,
  type PluginContext,
  type PluginEvent,
} from "./sdk.js";
import { bind, inputHash } from "./runtime.js";
import {
  activePath,
  canonical,
  choose,
  dependencies,
  hash,
  listing,
  lock,
  names,
  pluginInventory,
  pluginPin,
  registered,
  revokedPath,
  scan,
  type Catalog,
} from "./registry.js";
import { candidate, copyPlan, integrate, scaffold } from "./packages.js";

export { pluginInventory, pluginPin };
type Package = ReturnType<typeof choose>;
type Decision = ReturnType<typeof decide> & { resource: string };
type Lease = ReturnType<Journal["lease"]>;
export function record(
  db: Journal,
  path: string,
  category: string,
  status: string,
  data: Data,
  action: string,
) {
  tracePlugin({ ...data, category, status });
  return db.change(
    path,
    "PluginRecord",
    "plugin-" + hash(path),
    { ...data, category, status },
    action,
  );
}
function project(db: Journal, changes: Change[], lease: Lease) {
  db.commit(changes, lease);
}
function registry(db: Journal, inventory: Data) {
  return record(
    db,
    "plugins/registry.yaml",
    "registry",
    inventory.rejected.length ? "PARTIAL" : "RECORDED",
    inventory,
    "PLUGIN_DISCOVERED",
  );
}
function contract(db: Journal, c: Catalog, p: Package) {
  const m = p.manifest.metadata;
  const planned = lock(db, c, p);
  const activation = db.records.get(activePath(m.id))?.spec;
  check(
    activation?.status === "ACTIVE" &&
      activation.version === m.version &&
      activation.lockHash === hash(planned),
    "Inactive, changed or revoked plugin. Review locks and activate first",
  );
  check(
    bind(db, p.manifest, activation.instance, activation.lockHash).health()
      .available,
    "Plugin unavailable",
  );
  return activation;
}
function guard(db: Journal, decision: Decision, lease: Lease) {
  db.heartbeat(lease);
  db.current();
  const now = decide(db, decision.action, decision.resource);
  check(
    now.decision === "ALLOW" &&
      decision.decision === "ALLOW" &&
      now.policyHash === decision.policyHash &&
      now.resourceHash === decision.resourceHash,
    "Policy changed before execution",
  );
}
function invoke(
  db: Journal,
  p: Package,
  extension: Contribution,
  input: unknown,
  o: Data,
  decision: Decision,
  lease: Lease,
  conformance: boolean,
) {
  const { id: plugin, version } = p.manifest.metadata;
  const mission = id(o.mission ?? "standalone"),
    task = id(o.task ?? "plugin-query");
  const run = id(o["run-id"] ?? randomUUID());
  const attempt = randomUUID(),
    instance = randomUUID(),
    correlation = decision.id;
  const existing = contract(db, scan(db), p);
  const lockHash = existing.lockHash;
  const request = hash([
    plugin,
    version,
    extension.capability,
    conformance,
    mission,
    task,
    inputHash(db, extension),
    lockHash,
  ]);
  const runHash = hash([decision.project, plugin, run]);
  const receipt = "plugins/invocations/" + runHash + ".yaml";
  const prior = db.records.get(receipt)?.spec;
  if (prior) {
    check(
      prior.request === request,
      "Invocation scope or source changed. Use a fresh run ID",
    );
    if (prior.status === "COMPLETED") {
      check(hash(prior.output) === prior.outputHash, "Invalid prior output");
      return { status: "COMPLETED", replayed: true, run, output: prior.output };
    }
    check(
      prior.status === "PENDING" &&
        prior.attempts < 3 &&
        prior.stateHash === hash(prior.checkpoint),
      "Cannot blindly retry a failed or corrupt invocation",
    );
  }
  const runtime = bind(db, p.manifest, instance, lockHash);
  if (prior) runtime.restore(prior.checkpoint);
  const stream = new EventWindow();
  const events: PluginEvent[] = [];
  stream.subscribe((e) => events.push(e));
  const data = {
    plugin,
    version,
    packageDigest: p.digest,
    activation: existing.instance,
    instance,
    run,
    mission,
    task,
    attempt,
    correlation,
    attempts: (prior?.attempts ?? 0) + 1,
    capability: extension.capability,
    lockHash,
    request,
    fence: lease.fence,
    decision: decision.id,
  };
  const pending = runtime.checkpoint();
  stream.publish({
    id: attempt + "/1",
    topic: "started",
    correlation,
    depth: 0,
  });
  const path = "plugins/instances/" + instance + ".yaml";
  const lifecycle = record(
    db,
    path,
    "instance",
    "RUNNING",
    { ...data, events, transitions: ["STARTING", "RUNNING"] },
    "PLUGIN_STARTED",
  );
  const journal = [
    audit(db, decision),
    lifecycle,
    record(
      db,
      receipt,
      "invocation",
      "PENDING",
      { ...data, events, checkpoint: pending, stateHash: hash(pending) },
      prior ? "PLUGIN_RECOVERY_STARTED" : "PLUGIN_INVOCATION_STARTED",
    ),
  ];
  if (prior)
    journal.push(
      record(
        db,
        "plugins/instances/" + id(prior.instance) + ".yaml",
        "instance",
        "FAILED",
        {
          ...data,
          instance: prior.instance,
          successor: instance,
          reason: "Interrupted read, fence replaced",
        },
        "PLUGIN_INSTANCE_FENCED",
      ),
    );
  project(db, journal, lease);
  const start = performance.now();
  try {
    guard(db, decision, lease);
    const live = scan(db);
    const current = choose(live, plugin, version);
    check(
      contract(db, live, current).lockHash === lockHash,
      "Version changed before invocation",
    );
    guard(db, decision, lease);
    // Package timeout covers the bounded operator. Metadata and policy verification
    // have their own file/count limits and share the outer writer lease.
    const ctx: PluginContext = {
      plugin,
      version,
      instance,
      mission,
      task,
      attempt,
      correlation,
      signal: AbortSignal.timeout(p.manifest.spec.budgets.timeoutMs),
      deadline: performance.now() + p.manifest.spec.budgets.timeoutMs,
      config: Object.freeze({ ...p.manifest.spec.config }),
    };
    const output = runtime.invoke(
      ctx,
      extension,
      input as Record<string, never>,
    );
    const outputHash = hash(output);
    const elapsedMs = performance.now() - start;
    const event: PluginEvent = {
      id: attempt + "/2",
      topic: "observed",
      correlation,
      depth: 0,
    };
    stream.publish(event);
    const duplicate = stream.publish(event);
    const overflow = stream.publish({ ...event, id: "depth", depth: 3 });
    const checkpoint = runtime.checkpoint();
    runtime.drain();
    stream.publish({
      id: attempt + "/3",
      topic: "stopped",
      correlation,
      depth: 0,
    });
    const observed = {
      ...data,
      operator: extension.operator,
      output,
      outputHash,
      elapsedMs,
      events,
      checkpoint,
      stateHash: hash(checkpoint),
    };
    const final = [
      record(
        db,
        path,
        "instance",
        "STOPPED",
        {
          ...data,
          events,
          transitions: ["DRAINING", "CHECKPOINTING", "STOPPING", "STOPPED"],
        },
        "PLUGIN_DRAINED",
      ),
      record(
        db,
        receipt,
        "invocation",
        "COMPLETED",
        observed,
        "PLUGIN_INVOCATION_COMPLETED",
      ),
    ];
    if (conformance)
      final.push(
        record(
          db,
          "plugins/conformance/" + runHash + ".yaml",
          "conformance",
          "OBSERVED",
          {
            ...observed,
            core: "3.0.0",
            sdk: sdkVersion,
            duplicate,
            overflow,
            pendingVerification: true,
            independentVerdict: "BLOCKED",
          },
          "PLUGIN_CONFORMANCE_OBSERVED",
        ),
      );
    project(db, final, lease);
    return {
      status: conformance ? "OBSERVED" : "COMPLETED",
      ...observed,
      duplicate,
      overflow,
    };
  } catch {
    runtime.drain();
    if (db.records.get(receipt)?.spec.status === "PENDING") {
      project(
        db,
        [
          record(db, path, "instance", "FAILED", data, "PLUGIN_FAILED"),
          record(
            db,
            activePath(plugin),
            "activation",
            "DEGRADED",
            {
              ...existing,
              health: "UNAVAILABLE",
              decision: decision.id,
              fence: lease.fence,
            },
            "PLUGIN_HEALTH_DEGRADED",
          ),
          record(
            db,
            receipt,
            "invocation",
            "FAILED",
            { ...data, elapsedMs: performance.now() - start },
            "PLUGIN_INVOCATION_FAILED",
          ),
        ],
        lease,
      );
    }
    return {
      status: "BLOCKED",
      reason:
        "Read operation failed, expired or lost its lock. Inspect the private checkpoint before another attempt.",
      run,
    };
  }
}

function activate(
  db: Journal,
  c: Catalog,
  p: Package,
  lease: Lease,
  d: Decision,
) {
  const m = p.manifest.metadata;
  const current = db.records.get(activePath(m.id))?.spec;
  const planned = lock(db, c, p);
  const lockHash = hash(planned);
  if (current?.status === "ACTIVE") {
    check(
      current.lockHash === lockHash,
      "Old instance pinned. Drain it before switching versions",
    );
    contract(db, c, p);
    return {
      status: "ACTIVE",
      instance: current.instance,
      replayed: true,
      lockHash,
    };
  }
  for (const other of registered(db)) {
    const q = choose(c, other.plugin, other.version);
    contract(db, c, q);
    for (const dep of planned.entries) {
      check(
        !other.lock.entries.some(
          (x: Data) => x.id === dep.id && x.digest !== dep.digest,
        ),
        "Another instance pins an incompatible version",
      );
    }
    check(
      !q.manifest.spec.extensions.some((x) =>
        p.manifest.spec.extensions.some((e) => e.capability === x.capability),
      ),
      "Duplicate active capability",
    );
    check(
      !q.manifest.spec.conflicts.some((x) => x.id === m.id) &&
        !p.manifest.spec.conflicts.some((x) => x.id === other.plugin),
      "Conflicting active plugin",
    );
  }
  check(
    ![...db.records.values()].some(
      (r) =>
        r.kind === "Mission" &&
        !["FINISHED", "CANCELLED", "BLOCKED"].includes(r.spec.state),
    ),
    "Finish open missions before changing plugin locks",
  );
  const instance = randomUUID();
  const health = bind(db, p.manifest, instance, lockHash).health();
  check(health.available, "Plugin health unavailable. Activation refused");
  const data = {
    instance,
    plugin: m.id,
    version: m.version,
    lockHash,
    lock: planned,
    decision: d.id,
    health: "READY",
    lifetime: "logical binding across CLI processes",
    fence: lease.fence,
  };
  guard(db, d, lease);
  const next = scan(db);
  check(
    hash(lock(db, next, choose(next, m.id, m.version))) === lockHash,
    "Stale activation",
  );
  project(
    db,
    [
      audit(db, d),
      record(
        db,
        "plugins/locks/" + lockHash + ".yaml",
        "lock",
        "RESOLVED",
        { lock: planned, lockHash },
        "PLUGIN_LOCKED",
      ),
      record(
        db,
        activePath(m.id),
        "activation",
        "ACTIVE",
        data,
        "PLUGIN_ACTIVATED",
      ),
    ],
    lease,
  );
  return { status: "ACTIVE", ...data };
}

function retire(
  db: Journal,
  plugin: string,
  version: string | undefined,
  revoke: boolean,
  lease: Lease,
  d: Decision,
) {
  const a = db.records.get(activePath(plugin))?.spec;
  version = version ?? a?.version;
  check(
    version && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?$/.test(version),
    "Provide the affected version",
  );
  const suspended = registered(db).filter(
    (x) =>
      (x.plugin === plugin && x.version === version) ||
      (revoke &&
        x.lock.entries.some(
          (e: Data) => e.id === plugin && e.version === version,
        )),
  );
  if (!revoke) {
    check(suspended.length, "Version is not active");
    check(
      ![...db.records.values()].some(
        (r) =>
          r.kind === "Mission" &&
          !["FINISHED", "CANCELLED", "BLOCKED"].includes(r.spec.state),
      ),
      "A mission is open. Finish or reconcile before changing bindings",
    );
  }
  guard(db, d, lease);
  const changes = [audit(db, d)];
  for (const r of suspended)
    changes.push(
      record(
        db,
        activePath(r.plugin),
        "activation",
        revoke ? "REVOKED" : "DISABLED",
        {
          ...r,
          decision: d.id,
          health: "UNAVAILABLE",
          fence: lease.fence,
          transitions: ["DRAINING", "STOPPED"],
        },
        "PLUGIN_DISABLED",
      ),
    );
  if (revoke)
    changes.push(
      record(
        db,
        revokedPath(plugin, version),
        "revocation",
        "REVOKED",
        { plugin, version, decision: d.id },
        "PLUGIN_REVOKED",
      ),
    );
  project(db, changes, lease);
  return {
    status: revoke ? "REVOKED" : "DISABLED",
    plugin,
    version,
    affected: suspended.map((s) => s.plugin),
  };
}

const writes: Record<string, string> = {
  activate: "activate",
  deactivate: "deactivate",
  revoke: "revoke",
  lock: "lock",
  scaffold: "scaffold",
  install: "quarantine",
  import: "quarantine",
  invoke: "invoke",
  conformance: "invoke",
  export: "export",
  approve: "approve",
  discover: "state",
};
export async function pluginsCommand(
  db: Journal,
  command: string,
  o: Data,
): Promise<Data> {
  const op = command.replace(/^plugins /, "");
  const plugin = o.id ?? "squadron.inventory";
  check(canonical.test(plugin) && plugin.length <= 64, "Invalid plugin ID");
  const execute = !!o.execute && !o.dry;
  const action = "plugin." + (writes[op] ?? "read");
  const decision = decide(db, action, plugin);
  let d = { ...decision, resource: plugin };
  if (d.decision !== "ALLOW")
    return {
      status: "BLOCKED",
      decision: d,
      reason: "Policy denies action or requires review outside the CLI",
    };
  if (
    decide(db, "plugin.read", plugin).decision !== "ALLOW" &&
    op !== "revoke" &&
    op !== "deactivate"
  )
    return { status: "BLOCKED", reason: "Plugin read denied" };
  if (op === "deactivate" || op === "revoke") {
    check(o.id, "Explicit plugin ID required");
    if (!execute) return { status: "DRY_RUN", plugin, action };
    const lease = db.lease(randomUUID(), 30000);
    try {
      return retire(db, plugin, o.version, op === "revoke", lease, d);
    } finally {
      db.release(lease);
    }
  }
  const c = scan(db);
  if (op === "list" || op === "status") return listing(db, c);
  if (op === "audit")
    return db.events
      .filter((e) => e.spec.record.kind === "PluginRecord")
      .slice(-50)
      .map((e) => {
        const { spec } = e.spec.record;
        // A lock names its plugin inside the lock itself.
        const id = spec.plugin ?? spec.lock?.plugin;
        return {
          sequence: e.spec.sequence,
          at: e.metadata.createdAt,
          action: e.spec.action,
          plugin: id,
          version:
            spec.version ??
            spec.lock?.entries?.find((x: { id: string }) => x.id === id)
              ?.version,
          status: spec.status,
          correlation: spec.correlation ?? e.spec.correlation,
        };
      });
  if (op === "capabilities") {
    const bindings = registered(db);
    const capabilities = bindings.flatMap((x) => {
      try {
        const p = choose(c, x.plugin, x.version);
        contract(db, c, p);
        return p.manifest.spec.extensions.map((e) => ({
          plugin: x.plugin,
          version: x.version,
          instance: x.instance,
          capability: e.capability,
          health: "READY",
          contract: e.contractVersion,
        }));
      } catch {
        return [];
      }
    });
    return {
      capabilities,
      unavailable: bindings
        .filter((x) => !capabilities.some((y) => x.plugin === y.plugin))
        .map((x) => x.plugin),
    };
  }
  if (op === "discover") {
    const result = listing(db, c);
    if (!o.dry) {
      const old = db.records.get("plugins/registry.yaml")?.spec;
      if (
        !old ||
        hash([old.plugins, old.rejected]) !==
          hash([result.plugins, result.rejected])
      ) {
        const lease = db.lease(randomUUID(), 30000);
        try {
          guard(db, d, lease);
          project(db, [audit(db, d), registry(db, result)], lease);
        } finally {
          db.release(lease);
        }
      }
    }
    return {
      ...result,
      status:
        result.rejected.length ||
        result.plugins.some((x) => ["BLOCKED", "MISSING"].includes(x.status))
          ? "BLOCKED"
          : "DISCOVERED",
    };
  }
  if (op === "scaffold") {
    check(
      o.id && (!o.type || o.type === "documentation.lookup"),
      "Supply --id namespace.name and type documentation.lookup",
    );
    const plan = scaffold(db, plugin);
    if (!execute)
      return { status: "DRY_RUN", source: plan.source, files: names };
    const lease = db.lease(randomUUID(), 30000);
    try {
      guard(db, d, lease);
      project(
        db,
        [
          audit(db, d),
          record(
            db,
            "plugins/staging/" + d.id + ".yaml",
            "scaffold",
            "PENDING",
            { plugin, decision: d.id },
            "PLUGIN_SCAFFOLD_PLANNED",
          ),
        ],
        lease,
      );
      const digest = integrate(db, plan, undefined, () => guard(db, d, lease));
      project(
        db,
        [
          record(
            db,
            "plugins/staging/" + d.id + ".yaml",
            "scaffold",
            "QUARANTINED",
            { plugin, digest, decision: d.id },
            "PLUGIN_SCAFFOLDED",
          ),
        ],
        lease,
      );
      return {
        status: "QUARANTINED",
        source: plan.source,
        digest,
        files: names,
      };
    } finally {
      db.release(lease);
    }
  }
  let p: Package;
  if (o.source) {
    check(
      ["validate", "plan-install", "install", "import"].includes(op),
      "Unexpected package source",
    );
    p = candidate(db, o.source);
    check(
      (!o.id || plugin === p.manifest.metadata.id) &&
        (!o.version || o.version === p.manifest.metadata.version),
      "Source identity mismatch",
    );
    const match = choose(
      c,
      p.manifest.metadata.id,
      p.manifest.metadata.version,
    );
    check(match.digest === p.digest, "Source collision");
    p = match;
  } else
    p = choose(
      c,
      plugin,
      o.version ?? db.records.get(activePath(plugin))?.spec.version,
    );
  const m = p.manifest.metadata;
  if (o.expectedDigest)
    check(
      p.digest === o.expectedDigest,
      "Plugin digest changed since approval",
    );
  if (m.id !== plugin) d = { ...decide(db, action, m.id), resource: m.id };
  if (op === "inspect")
    return {
      metadata: m,
      spec: p.manifest.spec,
      digest: p.digest,
      issues: p.issues,
    };
  const resolved = dependencies(c, p);
  if (op === "validate" || op === "plan-install")
    return {
      status: "VALID",
      ...resolved,
      metadata: m,
      digest: p.digest,
      trust: p.trusted ? "PINNED" : "QUARANTINED",
    };
  if (["plan-update", "update", "rollback"].includes(op)) {
    const previous = db.records.get(activePath(plugin))?.spec;
    return {
      status: "DRY_RUN",
      selected: m.version,
      current: previous?.version ?? null,
      digest: p.digest,
      compatible: resolved.eligible,
      drain: previous?.status === "ACTIVE",
      migration:
        "No cross-version state migration. Keep old records and explicitly deactivate before activating a reviewed candidate.",
      ...resolved,
    };
  }
  if (["install", "import", "export"].includes(op)) {
    const exporting = op === "export";
    check(
      exporting ? p.trusted && p.installed : !p.installed && !!o.source,
      "Use a new local package source for staging, or an installed pinned package for export",
    );
    const plan = copyPlan(db, p, exporting);
    if (!execute)
      return {
        status: "DRY_RUN",
        source: plan.source,
        digest: p.digest,
        files: names,
        permission: "Local restricted copy only",
      };
    const lease = db.lease(randomUUID(), 30000);
    try {
      guard(db, d, lease);
      const data = {
        plugin: m.id,
        version: m.version,
        digest: p.digest,
        decision: d.id,
      };
      const path = "plugins/staging/" + d.id + ".yaml";
      project(
        db,
        [
          audit(db, d),
          record(
            db,
            path,
            "package",
            "PENDING",
            data,
            "PLUGIN_STAGE_REQUESTED",
          ),
        ],
        lease,
      );
      integrate(db, plan, p.digest, () => guard(db, d, lease));
      const status = exporting
        ? "EXPORTED"
        : p.trusted
          ? "INACTIVE"
          : "QUARANTINED";
      project(
        db,
        [record(db, path, "package", status, data, "PLUGIN_STAGED")],
        lease,
      );
      return { status, source: plan.source, digest: p.digest };
    } finally {
      db.release(lease);
    }
  }
  if (op === "health" || op === "verify") {
    const a = contract(db, c, p);
    return {
      status: "READY",
      plugin,
      version: m.version,
      instance: a.instance,
      lockHash: a.lockHash,
      mode: "declarative-v1",
      signature: "UNSIGNED",
    };
  }
  if (op === "lock" || op === "activate") {
    check(
      decide(db, "plugin.lock", plugin).decision === "ALLOW",
      "Plugin lock denied",
    );
    const result = lock(db, c, p);
    if (!execute)
      return { status: "DRY_RUN", lock: result, lockHash: hash(result) };
    check(o.id, "Explicit plugin ID required");
    const lease = db.lease(randomUUID(), 30000);
    try {
      guard(db, d, lease);
      if (op === "activate") return activate(db, c, p, lease, d);
      const lockHash = hash(result);
      project(
        db,
        [
          audit(db, d),
          record(
            db,
            "plugins/locks/" + lockHash + ".yaml",
            "lock",
            "RESOLVED",
            { lock: result, lockHash },
            "PLUGIN_LOCKED",
          ),
        ],
        lease,
      );
      return { status: "RESOLVED", lock: result, lockHash };
    } finally {
      db.release(lease);
    }
  }
  if (op === "invoke" || op === "conformance") {
    const ext = p.manifest.spec.extensions.find(
      (x) =>
        x.capability ===
        (o.capability ??
          p.manifest.spec.extensions[
            op === "conformance" && p.manifest.spec.extensions.length > 1
              ? 1
              : 0
          ]?.capability),
    );
    check(ext, "Capability unavailable");
    check(!o.file || /\.ya?ml$/.test(o.file), "Use a YAML input file");
    const input = o.file ? load(allowedInput(db, o.file)) : {};
    check(
      input &&
        Object.getPrototypeOf(input) === Object.prototype &&
        Object.keys(input).length === 0,
      "Only an empty mapping is accepted",
    );
    contract(db, c, p);
    if (!execute)
      return {
        status: "DRY_RUN",
        plugin,
        capability: ext.capability,
        effect: "READ",
      };
    const lease = db.lease(randomUUID(), 30000);
    try {
      return invoke(db, p, ext, input, o, d, lease, op === "conformance");
    } finally {
      db.release(lease);
    }
  }
  throw Error("Unknown plugin command");
}
