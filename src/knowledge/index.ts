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
import { discover } from "../discovery/index.js";
import { snapshot } from "../runbook/index.js";
import type { Journal } from "../storage/journal.js";
export function recognize(db: Journal, incremental: boolean) {
  const before = db.records.get(snapshot)?.spec;
  const report = discover(
    db.root,
    incremental ? (before as ReturnType<typeof discover>) : undefined,
  );
  const { fingerprint, revision, coverage, delta, gate } = report;
  const registry = collect(db.root, db.records, report);
  commit(db, [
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
  ]);
  return {
    fingerprint,
    revision,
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
  if (kind === undefined || kind === "Documentation")
    passages.push(...sourcePassages(collect(db.root, db.records).sources));
  return search(
    kind === undefined ? passages : passages.filter((p) => p.kind === kind),
    query,
  );
}
export function recall(db: Journal, scope: string) {
  const c = collect(db.root, db.records);
  const { fingerprint } = c.current;
  const validHashes = new Map(
    c.sources.filter(usable).map((s) => [s.id, s.contentHash]),
  );
  return [...db.records.values()]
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
}
