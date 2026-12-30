import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import semver from "semver";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import { pluginsCommand } from "../plugins/index.js";
import { choose, hash, registered } from "../plugins/registry.js";
import { check } from "../policies/files.js";
import { skillsCommand } from "../skills/index.js";
import type { Journal } from "../storage/journal.js";
import { catalog, pinPath, exchangeView } from "./catalog.js";
import { catalogPath, preview, roots } from "./registry.js";
import { resolve, select } from "./resolve.js";
import { apiVersion, handle } from "./sdk.js";
export { exchangeView };
export * from "./sdk.js";

const blocked = (reason: string) => ({
  status: "BLOCKED",
  reason,
  network: false,
});

function plan(
  db: Journal,
  op: string,
  action: string,
  resource: string,
  body: Data,
) {
  const d = enforce(db, action, resource);
  const data = {
    op,
    action,
    resource,
    network: false,
    sequence: db.seq,
    head: db.events.at(-1)?.spec.digest,
    policyHash: d.policyHash,
    project: d.project,
    ...body,
  };
  return { status: "DRY_RUN", ...data, planId: hash(data) };
}

function consent(db: Journal, o: Data, p: ReturnType<typeof plan>) {
  db.current();
  check(
    o.confirm === p.planId,
    "Missing or changed plan. Review the dry run and supply --confirm PLAN_ID",
  );
  const d = enforce(db, p.action, p.resource);
  check(p.policyHash === d.policyHash, "Policy changed. Replan");
  return d;
}

function save(
  db: Journal,
  o: Data,
  prepare: () => ReturnType<typeof plan>,
  path: string,
  action: string,
  body: Data,
) {
  const lock = db.lease(randomUUID(), 30000);
  try {
    const p = prepare(),
      d = consent(db, o, p);
    const record = {
      steps: [p.op],
      ...body,
      planId: p.planId,
      policyHash: p.policyHash,
      decision: d.id,
    };
    db.commit(
      [
        audit(db, d),
        db.change(
          path,
          "Operation",
          "exchange-" + hash(path).slice(0, 32),
          record,
          action,
        ),
      ],
      lock,
    );
    return {
      status: "RECORDED",
      action,
      planId: p.planId,
      sequence: db.seq,
      network: false,
    };
  } finally {
    db.release(lock);
  }
}

function refresh(db: Journal, o: Data, execute: boolean) {
  const read = () => {
    const root = roots().find((r) => r.origin === o.origin);
    check(
      root,
      "Select --origin from your operator-approved trust configuration",
    );
    return preview(db, root);
  };
  const body = read();
  const prepare = () =>
    plan(db, "registry refresh", "plugin.state", body.origin, {
      snapshot: read(),
    });
  const p = prepare();
  check(
    hash(body) === hash((p as Data).snapshot),
    "Registry changed during planning",
  );
  if (!execute) return p;
  consent(db, o, p);
  const previous = db.records.get(catalogPath(body.origin))?.spec;
  if (previous?.digest === body.digest && previous.rootHash === body.rootHash)
    return { ...p, status: "UNCHANGED" };
  return save(
    db,
    o,
    prepare,
    catalogPath(body.origin),
    "EXCHANGE_INDEX_ACCEPTED",
    body,
  );
}

export async function exchange(
  db: Journal,
  command: string,
  o: Data,
): Promise<Data> {
  const op = command.replace(/^exchange /, "");
  const execute = !!o.execute;
  const query = String(o.query || o.id || "");
  check(
    !execute || !(o.plan || o.dry || o["dry-run"]),
    "Conflicting execute and dry-run flags",
  );
  for (const action of ["inventory", "artifact.verify"])
    enforce(db, action, "exchange");
  if (op === "registry refresh") return refresh(db, o, execute);
  if (op === "registry add" || op === "registry remove") {
    if (execute)
      return blocked("Trust anchor changes require separate operator review");
    return {
      status: "DRY_RUN",
      network: false,
      action: op,
      guide:
        "Review the origin, namespace and signing keys with the local owner. This preview does not change trust.",
      effect:
        "Manual private trust file change. Existing revocations remain in force.",
    };
  }
  if (op === "publish") {
    if (execute)
      return blocked(
        "Publishing requires a separate reviewed registry submission. No publisher or network configured.",
      );
    const p = select(catalog(db), query);
    return {
      status: "DRY_RUN",
      network: false,
      eligible: false,
      package: p,
      required: [
        "License and namespace review",
        "SBOM and provenance",
        "Independent conformance report",
        "Reviewed registry PR and signed targets",
      ],
    };
  }
  if (op === "init" && ["skill", "pack"].includes(o.kind)) {
    if (execute) return blocked("Review and adapt the local template manually");
    return {
      status: "DRY_RUN",
      network: false,
      kind: o.kind,
      template:
        o.kind === "skill"
          ? "templates/skill/impact-notes"
          : "templates/exchange/inventory.yaml",
      activation: "NONE",
    };
  }
  if (op === "init") {
    if (o.kind !== "plugin" || !o.id)
      return blocked(
        "Supply --kind plugin --id namespace.name. Other templates are manual.",
      );
    const p = plan(db, op, "plugin.scaffold", o.id, {
      effect: "Create a quarantined declarative plugin",
    });
    if (!execute)
      return {
        ...p,
        preview: await pluginsCommand(db, "plugins scaffold", {
          id: o.id,
          dry: true,
        }),
      };
    consent(db, o, p);
    return pluginsCommand(db, "plugins scaffold", { id: o.id, execute: true });
  }
  if (
    [
      "search",
      "list",
      "info",
      "registry list",
      "doctor",
      "audit",
      "outdated",
    ].includes(op)
  ) {
    check(!execute, "Read-only Exchange command");
    const view = exchangeView(db);
    if (op === "registry list")
      return {
        status: view.status,
        network: false,
        registries: view.registries,
      };
    if (op === "doctor")
      return {
        status: view.status,
        network: false,
        registries: view.registries,
        rejected: view.rejected,
        issues: view.packages.filter((p) => p.issues.length),
        signatureScope: "Detached local index only",
        unsupported: [
          "Remote download",
          "External execution",
          "Automatic updates",
          "Publication",
        ],
      };
    if (op === "audit") {
      const events = db.events
        .filter((e) => /^(exchange|skills|plugins)\//.test(e.spec.path))
        .slice(-100);
      return {
        status: view.status,
        network: false,
        events: events.map((e) => ({
          at: e.metadata.createdAt,
          sequence: e.spec.sequence,
          action: e.spec.action,
          correlation: e.spec.correlation,
        })),
      };
    }
    const term = query.trim().toLowerCase();
    const packages = view.packages.filter((p) => {
      if (
        (o.kind && String(o.kind).toLowerCase() !== p.kind.toLowerCase()) ||
        (o.origin && o.origin !== p.origin) ||
        (o.channel && o.channel !== p.channel)
      )
        return false;
      if (op === "info")
        return term === handle(p) || term === handle(p).split("@")[0];
      if (op === "outdated")
        return (
          p.installed &&
          view.packages.some(
            (q) =>
              p.kind === q.kind &&
              q.id === p.id &&
              q.origin === p.origin &&
              q.channel === p.channel &&
              !q.issues.length &&
              semver.gt(q.version, p.version),
          )
        );
      if (op === "list") return p.installed || p.pinned;
      return [handle(p), p.publisher, p.license, ...p.permissions].some((s) =>
        s.toLowerCase().includes(term),
      );
    });
    if (op === "info")
      check(packages.length, "Package unavailable in this local catalog");
    return { ...view, packages };
  }
  const c = catalog(db);
  const channel = String(o.channel ?? "stable");
  check(
    ["stable", "experimental", "beta"].includes(channel),
    "Unsupported channel",
  );
  if (op === "validate" || op === "pack export") {
    check(!execute, "Read-only Exchange command");
    if (op === "pack export") {
      enforce(db, "data.export", "exchange");
      const members = c.rows
        .filter(
          (p) =>
            p.pinned &&
            p.installed &&
            p.trust === "PINNED" &&
            !p.issues.length &&
            ["official", "bundled"].includes(p.origin),
        )
        .map(handle)
        .sort();
      if (!members.length || members.length > 32)
        return blocked(
          "Pin 1 to 32 bundled skills or official plugins first with exchange pin HANDLE",
        );
      return {
        status: "DRY_RUN",
        network: false,
        manifest: {
          apiVersion,
          kind: "Pack",
          id: "local.selection",
          version: "1.0.0",
          license: "UNLICENSED",
          members,
        },
      };
    }
    const selected = query
      ? [select(c, query)]
      : c.rows.filter((x) => x.trust !== "METADATA_ONLY");
    check(
      !c.rejected && !c.registries.some((r) => r.status !== "CURRENT"),
      "Rejected package or stale registry",
    );
    for (const item of selected) resolve(db, c, item, channel);
    return {
      status: "VALID",
      network: false,
      checked: selected.length,
      verification: "Schema, local integrity and dependency resolution only",
    };
  }
  const target = select(c, query);
  check(!o.origin || o.origin === target.origin, "Registry origin mismatch");
  const delegated = {
    id: target.id,
    version: target.version,
    expectedDigest: target.digest,
    execute: true,
  };
  if (op === "disable" || op === "uninstall") {
    check(
      target.kind === "Plugin",
      "Use the canonical owner lifecycle to retire this kind",
    );
    const dependents = c.rows
      .filter((p) =>
        p.dependencies.some((r) => r.split("@")[0] === "plugin:" + target.id),
      )
      .map(handle);
    const p = plan(db, op, "plugin.deactivate", query, {
      target,
      dependents,
      retention:
        "Keep user data and versioned files. Physical removal unavailable.",
    });
    if (!execute) return p;
    consent(db, o, p);
    if (op === "uninstall")
      return blocked(
        "No verified deletion path. Use disable and preserve evidence.",
      );
    return pluginsCommand(db, "plugins deactivate", delegated);
  }
  const actions: Record<string, string> = {
    install:
      target.kind === "Pack"
        ? "plugin.lock"
        : target.kind === "Skill"
          ? "skill.quarantine"
          : "plugin.quarantine",
    enable: "plugin.activate",
    pin: target.kind === "Skill" ? "skill.lock" : "plugin.lock",
    update: "plugin.lock",
    rollback: "plugin.lock",
    package: "artifact.verify",
  };
  check(Object.hasOwn(actions, op), "Unknown Exchange operation");
  function prepare() {
    const current = catalog(db);
    const next = select(current, query);
    check(
      next.digest === target.digest && next.origin === target.origin,
      "Selection changed during review",
    );
    const resolution = resolve(db, current, next, channel);
    const affected = registered(db)
      .filter((a) =>
        a.lock.entries.some((x: Data) =>
          resolution.entries.some((e) => e.kind === "Plugin" && e.id === x.id),
        ),
      )
      .map((a) => a.plugin);
    const openMissions = [...db.records.values()].filter(
      (r) =>
        r.kind === "Mission" &&
        !["FINISHED", "CANCELLED"].includes(r.spec.state),
    ).length;
    if (
      (execute && ["pin", "enable", "update", "rollback"].includes(op)) ||
      (execute && target.kind === "Pack")
    )
      check(
        openMissions === 0,
        "Open missions may pin these versions. Defer until reconciliation",
      );
    return plan(db, op, actions[op], query, {
      ...resolution,
      affected,
      openMissions,
      channel,
      skillPolicy: current.policy.hash,
      registries: current.registries,
      activation: op === "enable" ? "PINNED_PLUGIN_ONLY" : "NONE",
      rollback: "Keep old versions. Cross-version migration requires review.",
    });
  }
  const p = prepare();
  if (!execute) return p;
  consent(db, o, p);
  if (["update", "rollback", "package"].includes(op))
    return blocked(
      "Plan only. No automatic rebuild, downgrade, archive or state migration",
    );
  if (op === "pin" || (target.kind === "Pack" && op === "install")) {
    const graph = resolve(db, c, target, channel);
    check(
      graph.entries.every(
        (e) => e.kind === "Pack" || (e.installed && e.trust === "PINNED"),
      ),
      "Stage and review every member first",
    );
    check(
      query === handle(target) || target.kind === "Pack",
      "Pin requires kind:id@exact-version",
    );
    if (graph.entries.some((e) => e.kind === "Skill"))
      enforce(db, "skill.lock", "exchange");
    return save(db, o, prepare, pinPath(target), "EXCHANGE_SELECTION_PINNED", {
      status: "PINNED",
      id: target.id,
      kind: target.kind,
      digest: target.digest,
      origin: target.origin,
      version: target.version,
      entries: graph.entries,
      grants: [],
    });
  }
  if (op === "enable") {
    check(
      target.kind === "Plugin" &&
        target.trust === "PINNED" &&
        target.installed &&
        target.origin === "official",
      "Independent plugin review and local trust pin required",
    );
    return pluginsCommand(db, "plugins activate", delegated);
  }
  if (op === "install" && !target.installed) {
    if (target.kind === "Plugin") {
      const plugin = choose(c.pc, target.id, target.version);
      return pluginsCommand(db, "plugins install", {
        ...delegated,
        source: relative(db.root, plugin.path).replaceAll("\\", "/"),
      });
    }
    if (target.kind === "Skill") {
      const skill = c.sc.find((s) => s.digest === target.digest)!;
      return skillsCommand(db, "skills install", {
        ...delegated,
        file: relative(db.root, skill.path).replaceAll("\\", "/"),
      });
    }
  }
  return blocked(
    "No applicable install effect. Check local state and permissions",
  );
}
