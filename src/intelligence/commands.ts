import { project } from "./public.js";
import { enforce } from "../governance/index.js";
import { existsSync } from "node:fs";
import { blueprints } from "../foundry/index.js";
import { check, atomic, id, safe } from "../policies/files.js";
import { yaml, type Data } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";
import type { Technology } from "../stack/index.js";
import {
  paths,
  select,
  collect,
  settings,
  commit,
  metrics,
  projections,
  consultation,
  packChange,
  refresh,
  type Options,
} from "./registry.js";
import { generate } from "./generation.js";
import { missionSource, requireSource, SourceDenied } from "../maestro/source.js";

export function blueprint(command: string, key: string, version?: string) {
  const catalog = blueprints();
  if (command === "blueprint list") return catalog;
  if (command === "blueprint validate")
    return { status: "VALID", entries: catalog.length };
  check(command === "blueprint inspect", "Unknown blueprint command");
  const found = catalog.find(
    (b) => b.id === key && (!version || b.version === version),
  );
  check(found, "Unknown blueprint ID or version");
  return found;
}

// Feedback on a recorded lookup. It changes no source status and no gate.
export function rate(db: Journal, key: string, useful: boolean, dry: boolean) {
  const path = "documentation/consultations/" + id(key) + ".yaml";
  const record = db.records.get(path);
  check(record?.kind === "Consultation", "Unknown consultation ID");
  const result = { id: key, useful, topic: record.spec.topic };
  if (dry) return { status: "DRY_RUN", ...result };
  if (record.spec.useful !== useful)
    db.commit([
      db.change(
        path,
        "Consultation",
        key,
        { ...record.spec, useful, ratedAt: new Date().toISOString() },
        "CONSULTATION_RATED",
      ),
    ]);
  return { status: "RECORDED", ...result };
}

type Seen = Pick<
  Technology,
  "id" | "name" | "component" | "declared" | "resolved" | "observed"
>;
// The delta holds IDs. An operator needs the name and both versions.
function namedChanges(
  before: Seen[],
  now: Seen[],
  delta: { added: string[]; changed: string[]; removed: string[] },
) {
  const old = new Map(before.map((t) => [t.id, t]));
  const current = new Map(now.map((t) => [t.id, t]));
  const release = (t?: Seen) =>
    t ? (t.resolved ?? t.observed ?? t.declared ?? "UNKNOWN") : null;
  return [...delta.added, ...delta.changed, ...delta.removed].map((id) => {
    const seen = (current.get(id) ?? old.get(id))!;
    return {
      technologyId: id,
      technology: seen.name,
      component: seen.component,
      from: release(old.get(id)),
      to: release(current.get(id)),
    };
  });
}

export async function intelligence(
  db: Journal,
  command: string,
  o: Options,
  input?: Data,
) {
  const binding = requireSource(db, {});
  const initial = db.seq;
  const guarded = <T>(read: () => T) => {
    try {
      return read();
    } catch (error) {
      if (db.seq !== initial && error instanceof SourceDenied)
        throw new SourceDenied(
          "Source access changed after a journal write. Review the recorded operation before continuing.",
        );
      throw error;
    }
  };
  const authorize = () => guarded(() => requireSource(db, {}, binding));
  const scan = () => {
    const prior = db.records.get(paths.inventory)?.spec;
    return guarded(() =>
      missionSource(
        db,
        {},
        prior as ReturnType<typeof missionSource> | undefined,
        binding,
      ),
    );
  };
  const c = collect(db.root, db.records, scan(), o);
  authorize();
  const stack = c.stack;
  if (command === "docs project") {
    const execute = !!o.execute && !o.dry;
    const authorizeProjection = () => {
      authorize();
      const view = { root: db.root, records: db.records };
      const read = enforce(view, "docs.read", "documentation");
      const publish = execute
        ? enforce(view, "docs.project", "public-summaries")
        : read;
      for (const decision of [read, publish])
        check(
          decision.project === binding.project &&
            decision.policyHash === binding.policyHash,
          "Documentation projection policy changed",
        );
    };
    return project(db, c, input, execute, authorizeProjection);
  }
  if (
    ["foundry plan", "foundry scaffold", "foundry reconcile"].includes(command)
  ) {
    return generate(db, c, command, input, o, { authorize, scan });
  }
  const items = select(c, o),
    ids = new Set(items.map((t) => t.id));
  const selected = () => c.sources.filter((s) => ids.has(s.id));
  if (o.online) {
    check(
      !o.dry && ["docs refresh", "docs resolve"].includes(command),
      "Online mode is restricted to explicit docs resolve or refresh",
    );
    await refresh(db, c, o, authorize);
    authorize();
  }
  const sources = selected();
  const statistics = metrics(sources, items);
  const batch = projections(db.root, db.records, c);
  const consultations = [...db.records.values()].filter(
    (r) => r.kind === "Consultation",
  );
  const stats = {
    ...statistics,
    consultations: consultations.length,
    useful: consultations.filter((r) => r.spec.useful === true).length,
    notUseful: consultations.filter((r) => r.spec.useful === false).length,
    cacheHits: consultations
      .flatMap((r) => r.spec.items)
      .filter((row) => row.cacheHit).length,
  };
  const filter = (findings: Data[]) =>
    findings.filter(
      (f) =>
        (!o.component || o.component === f.component) &&
        (!o.technology || ids.has(f.technologyId)),
    );
  const projected = (path: string) =>
    batch.find((b) => b.path === path)?.record.spec ??
    db.records.get(path)?.spec;
  let result: unknown;
  switch (command) {
    case "foundry discover":
      result = {
        ...stack.lifecycle,
        classification: stack.lifecycle.classification,
        gate: c.current.gate,
        inventory: c.current.coverage,
        technology: stats,
        managed: db.records.has(paths.manifest),
        reference:
          stack.lifecycle.classification === "GREENFIELD"
            ? "Supply intent and constraints"
            : "Compare conventions before authorizing any edit",
        gaps: filter(stack.findings),
      };
      break;
    case "stack inspect":
    case "stack resolve":
      result = {
        ...stack,
        items,
        matched: items.length,
        edges: stack.edges.filter((e) => ids.has(e.from) || ids.has(e.to)),
        findings: filter(stack.findings),
      };
      break;
    case "stack drift":
      result = {
        fingerprint: stack.fingerprint,
        delta: stack.delta,
        changes: namedChanges(
          c.previous?.items ?? [],
          stack.items,
          stack.delta,
        ).filter(
          (t) =>
            (!o.component || o.component === t.component) &&
            (!o.technology || o.technology === t.technology),
        ),
        findings: filter(projected(paths.drift)!.findings),
      };
      break;
    case "docs status":
      result = {
        ...stats,
        refresh: db.records.get(paths.refresh)?.spec ?? null,
      };
      break;
    case "docs discover":
    case "docs resolve":
    case "docs refresh":
      result = {
        ...stats,
        sources,
        mode: o.online ? "allowlisted-https" : "offline",
      };
      break;
    case "docs query":
    case "docs export": {
      const pack = consultation(
        o.task ?? (o.mission ?? "manual") + "/documentation",
        o.topic ?? "architecture and api",
        sources,
        items,
        settings(db.root).maxPackItems,
      );
      if (!items.length) pack.status = "BLOCKED";
      else if (o.topic && !pack.lexicalHit && pack.status === "VERIFIED")
        pack.status = "PARTIALLY_VERIFIED";
      const consulted = packChange(db, pack);
      batch.push(consulted);
      if (command === "docs export" && o.execute && !o.dry) {
        const path = safe(
          db.root,
          ".squadron/docs-" + id(o.task ?? String(db.seq)) + ".yaml",
        );
        check(!existsSync(path), "Choose a new task ID");
        commit(db, batch, undefined, authorize);
        authorize();
        atomic(path, yaml(pack));
        return { path, status: pack.status };
      }
      // The ID accepts feedback only once the pack is recorded.
      result = o.dry ? pack : { id: consulted.record.metadata.id, ...pack };
      break;
    }
    default:
      throw Error("Unknown registry command");
  }
  authorize();
  if (!o.dry && !["stack inspect", "docs status"].includes(command))
    commit(db, batch, undefined, authorize);
  return result;
}
