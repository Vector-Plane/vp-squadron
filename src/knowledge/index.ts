import {
  collect,
  commit,
  projections,
  usable,
} from "../intelligence/registry.js";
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
