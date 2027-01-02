import {
  collect,
  commit,
  projections,
  usable,
} from "../intelligence/registry.js";
import { check } from "../policies/files.js";
import {
  kinds,
  recordPassages,
  search,
  sourcePassages,
  type Kind,
} from "./search.js";
import { standing, workingFiles } from "./lessons.js";
import { missionSource, requireSource } from "../maestro/source.js";
import { withheld } from "../governance/index.js";
import { snapshot } from "../runbook/index.js";
import type { Journal } from "../storage/journal.js";
function inventory(db: Journal, incremental: boolean) {
  const binding = requireSource(db, {});
  const before = incremental ? db.records.get(snapshot)?.spec : undefined;
  const report = missionSource(
    db,
    {},
    before as ReturnType<typeof missionSource> | undefined,
    binding,
  );
  const registry = collect(db.root, db.records, report);
  requireSource(db, {}, binding);
  return { registry, binding };
}
export function recognize(db: Journal, incremental: boolean) {
  const { registry, binding } = inventory(db, incremental);
  const { fingerprint, revision, coverage, delta, gate } = registry.current;
  const batch = [
    ...projections(db.root, db.records, registry),
    db.change("knowledge/source.yaml", "Knowledge", "source-map", {
      scope: "project",
      source: snapshot,
      confidence: "observed",
      access: "project",
      retention: "until fingerprint change",
      fingerprint,
      revision,
      summary: JSON.stringify(coverage),
    }),
  ];
  commit(db, batch, undefined, () => requireSource(db, {}, binding));
  // The journal has already accepted the discovery. A later loss of access
  // withholds the revision without suggesting that the write failed.
  let shown = withheld;
  try {
    requireSource(db, {}, binding);
    shown = revision;
  } catch {
    // The original revision stays in the recorded inventory.
  }
  return {
    fingerprint,
    revision: shown,
    coverage,
    delta,
    gate,
    stack: registry.stack.coverage,
  };
}
export function find(db: Journal, query: string, kind?: string) {
  check(
    kind === undefined || kinds.includes(kind as Kind),
    "Use --kind with one of " + kinds.join(", "),
  );
  // A lesson shows what it is worth now, not the state it was recorded with.
  const files = workingFiles(db);
  const passages = recordPassages(db.records).map((p) =>
    p.kind === "Knowledge" ? { ...p, state: standing(db, p.origin, files) } : p,
  );
  // Recheck the installed references. A recorded verification may have expired.
  const live =
    kind === undefined || kind === "Documentation" ? inventory(db, true) : undefined;
  if (live) passages.push(...sourcePassages(live.registry.sources));
  const result = search(
    kind === undefined ? passages : passages.filter((p) => p.kind === kind),
    query,
  );
  if (live) requireSource(db, {}, live.binding);
  return result;
}
export function recall(db: Journal, scope: string) {
  const { registry: c, binding } = inventory(db, true);
  const { fingerprint } = c.current;
  const validHashes = new Map(
    c.sources.filter(usable).map((s) => [s.id, s.contentHash]),
  );
  const result = [...db.records.values()]
    .filter(
      (r) =>
        r.kind === "Knowledge" &&
        r.spec.category !== "lesson" &&
        r.spec.scope === scope &&
        r.spec.fingerprint === fingerprint,
    )
    .slice(-20)
    .map((r) =>
      r.metadata.id !== "technology-notes"
        ? r
        : {
            ...r,
            spec: {
              ...r.spec,
              notes: r.spec.notes.filter(
                (n: { sourceRef: string; hash: string; expiresAt: string }) =>
                  validHashes.get(n.sourceRef) === n.hash &&
                  Date.parse(n.expiresAt) > Date.now(),
              ),
            },
          },
    );
  requireSource(db, {}, binding);
  return result;
}
