import { discover } from "../discovery/index.js";
import type { MissionJournal } from "../domain/journal.js";
import {
  decide,
  sharePolicy,
  SourceDenied,
  type Scope,
} from "../governance/index.js";
import { collect } from "../intelligence/registry.js";

export { SourceDenied };

type Binding = Pick<ReturnType<typeof decide>, "project" | "policyHash">;

// Do not borrow a query's cached decision across a subprocess or a write.
// Both checks at a single boundary see the same policy.
export function requireSource(
  db: MissionJournal,
  scope: Scope,
  expected?: Binding,
  decision?: Binding,
) {
  db.current();
  const view = { root: db.root, records: db.records };
  try {
    return sharePolicy(view, () => {
      const inventory = decide(view, "inventory", scope.mission ?? "project", scope);
      const git = decide(view, "git.read", "repository", scope);
      if (
        inventory.decision !== "ALLOW" ||
        git.decision !== "ALLOW" ||
        (decision &&
          (git.project !== decision.project ||
            git.policyHash !== decision.policyHash)) ||
        (expected &&
          (git.project !== expected.project ||
            git.policyHash !== expected.policyHash))
      )
        throw new SourceDenied(
          "Source comparison requires current inventory and git.read permissions",
        );
      return { project: git.project, policyHash: git.policyHash };
    });
  } catch (error) {
    if (error instanceof SourceDenied) throw error;
    throw new SourceDenied("Source comparison policy unavailable");
  }
}

export function missionSource(
  db: MissionJournal,
  scope: Scope,
  prior?: ReturnType<typeof discover>,
  binding = requireSource(db, scope),
) {
  const authorize = () => requireSource(db, scope, binding);
  const source = discover(db.root, prior, { beforeGit: authorize });
  authorize();
  return source;
}

export function missionRegistry(
  db: MissionJournal,
  mission: string,
  expected?: Binding,
) {
  const prior = db.records.get("discovery/inventory.yaml")?.spec;
  const scope = { mission };
  const binding = requireSource(db, scope, expected);
  const source = missionSource(
    db,
    scope,
    prior as ReturnType<typeof discover> | undefined,
    binding,
  );
  const registry = collect(db.root, db.records, source);
  requireSource(db, scope, binding);
  return registry;
}
