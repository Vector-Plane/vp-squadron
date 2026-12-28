import type {
  ValidationFacts,
  ValidationPlannerPort,
  ValidationProposal,
} from "../plugins/assurance.js";
import type { missionPassport } from "./passport.js";
import { check, digest } from "../policies/files.js";

// Pure local strategy. External providers remain disconnected. Only the host
// may choose the baseline, judge evidence or authorize an actual campaign.
class InventoryPlanner implements ValidationPlannerPort {
  readonly descriptor = {
    protocol: 1,
    producer: "squadron.local.inventory",
    version: "0.1.0",
    capability: "assurance.validation.plan",
    entitlement: "NOT_REQUIRED",
  } as const;

  plan(facts: ValidationFacts): ValidationProposal {
    const checks = [
      { category: "baseline-regression", reason: "REQUIRED_BASELINE" },
      { category: "independent-review", reason: "REQUIRED_SEPARATION" },
      { category: "independent-verification", reason: "REQUIRED_EVIDENCE" },
    ];
    if (facts.subject !== "MATCH")
      checks.push({ category: "reconcile-subject", reason: facts.subject });
    if (facts.contractCount)
      checks.push({
        category: "contract-compatibility",
        reason: "CONTRACTS_IN_INVENTORY",
      });
    if (facts.criticalPaths)
      checks.push({
        category: "authorization-boundaries",
        reason: "ROUTES_OR_SENSITIVE_SIGNALS",
      });
    if (facts.unsupportedFiles || facts.excludedFiles)
      checks.push({ category: "coverage-review", reason: "PARTIAL_INVENTORY" });
    if (facts.incompleteTasks)
      checks.push({
        category: "task-reconciliation",
        reason: "UNFINISHED_TASKS",
      });
    if (facts.checkpoints)
      checks.push({
        category: "checkpoint-recovery",
        reason: "RECORDED_CHECKPOINTS",
      });
    return { passportDigest: facts.passportDigest, checks };
  }
}

export function validationPlan(view: ReturnType<typeof missionPassport>) {
  if (!view.passport) return view;
  const { passport: p, digest: passportDigest } = view;
  const planner = new InventoryPlanner();
  const facts: ValidationFacts = {
    protocol: 1,
    capability: planner.descriptor.capability,
    passportDigest,
    subject: p.subject.comparison,
    contractCount: p.inventory.coverage.contracts,
    criticalPaths: p.inventory.criticalPaths,
    unsupportedFiles: p.inventory.coverage.unsupported,
    excludedFiles: p.inventory.coverage.excluded,
    incompleteTasks: p.tasks.filter((t) => t.state !== "COMPLETED").length,
    checkpoints: p.journal.checkpoints,
  };
  const proposal = planner.plan(facts);
  check(proposal.passportDigest === passportDigest, "Invalid plan binding");
  const plan = {
    classification: p.classification,
    mission: p.mission,
    policyHash: p.policyHash,
    provider: planner.descriptor,
    subject: p.subject,
    facts,
    checks: proposal.checks,
    blockers: p.gates.filter((g) => g.result !== "PASS"),
    selection: "INVENTORY_WIDE",
    execution: "NOT_EXECUTED",
    authorization: "NOT_GRANTED",
    externalProvider: "NOT_CONFIGURED",
    externalTransfer: false,
  };
  return {
    status: "OBSERVED",
    readOnly: true,
    assurance: view.assurance,
    plan,
    digest: digest(JSON.stringify(plan)),
  };
}
