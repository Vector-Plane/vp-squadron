import { restrict } from "../profiles/limits.js";
import { randomUUID, verify, type KeyObject } from "node:crypto";
import { existsSync, statSync, readFileSync } from "node:fs";
import { lazySchema } from "../policies/schema.js";
import { check, safe, digest, pkg } from "../policies/files.js";
import { load, type Data } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";

import type {
  ProjectView as Snapshot,
  ChangeBuilder,
} from "../domain/journal.js";

export class SourceDenied extends Error {}

const read = [
  "data.read",
  "workspace.read",
  "inventory",
  "digest",
  "wait",
  "skill.read",
  "git.read",
  "git.validate",
  "plugin.read",
  "host.read",
  "harness.read",
  "center.read",
  "mcp.read",
  "mission.inspect",
  "docs.read",
  "artifact.verify",
  "release.propose",
  "conformance.read",
];
const local = [
  "live.share",
  "backup.create",
  "backup.restore",
  "data.export",
  "data.import",
  "report.write",
  "skill.lock",
  "skill.quarantine",
  "skill.revoke",
  "skill.evaluate",
  "skill.export",
  "plugin.lock",
  "plugin.quarantine",
  "plugin.activate",
  "plugin.invoke",
  "plugin.scaffold",
  "plugin.export",
  "plugin.revoke",
  "plugin.deactivate",
  "plugin.state",
  "host.configure",
  "host.rollback",
  "center.start",
  "mission.plan",
  "mission.run",
  "mission.resume",
  "mission.pause",
  "handoff.export",
  "foundry.apply",
  "docs.build",
  "docs.project",
  "docs.refresh",
  "approval.revoke",
];
const restricted = [
  "git.commit",
  "git.stage",
  "plugin.approve",
  "skill.approve",
  "release.promote",
];
export const tools = [...read, ...local, ...restricted].map((action) => ({
  action,
  version: 1,
  effect: read.includes(action)
    ? "READ"
    : local.includes(action)
      ? "SCOPED_LOCAL"
      : "RESTRICTED",
  available: !restricted.includes(action),
  adapter: ["workspace.read", "report.write"].includes(action)
    ? "gateway"
    : "dedicated",
  egress:
    action === "docs.refresh"
      ? "reviewed HTTPS only"
      : action === "live.share"
        ? "explicit loopback development preview"
        : "none",
}));
const schema = lazySchema(
  JSON.parse(
    readFileSync(pkg + "schemas/governance-policy.schema.json", "utf8"),
  ),
);
export function policyFile(root: string) {
  const file = safe(root, ".squadron/policies/governance.yaml");
  return existsSync(file) ? file : pkg + "config/governance/policy.yaml";
}
function readPolicy(db: Snapshot) {
  return validatePolicy(load(policyFile(db.root)));
}
// A comparison worker has no journal. Check the unscoped pair against a
// fresh policy, even when the parent is inside a grouped read.
export function checkComparison(
  root: string,
  project: string,
  policyHash: string,
) {
  const current = readPolicy({ root, records: new Map() });
  const git = decideFromPolicy(current, project, "git.read", "repository");
  const inventory = decideFromPolicy(current, project, "inventory", "project");
  check(
    git.decision === "ALLOW" &&
      inventory.decision === "ALLOW" &&
      git.policyHash === policyHash,
    "Project comparison unavailable",
  );
}

export function validatePolicy(config: unknown) {
  check(
    schema(config),
    "Invalid governance policy. Overrides may only tighten limits or deny capabilities.",
  );
  const names = [
    ...tools.map((t) => t.action),
    "handoff",
    "git.push",
    "network.send",
    "production.deploy",
  ];
  const known = new Set([
    "*",
    ...names,
    ...names.filter((a) => a.includes(".")).map((a) => a.split(".")[0] + ".*"),
  ]);
  check(
    [
      ...(config as Data).deny,
      ...(config as Data).scopes.flatMap((s: Data) => s.deny),
    ].every((a: string) => known.has(a)),
    "Unknown deny rule. Use a listed capability, its namespace.*, or *.",
  );
  return restrict(
    config as {
      deny: string[];
      maxParallel: number;
      maxAttempts: number;
      maxWallMs: number;
      reserveMs: number;
      scopes: { scope: string; id: string; deny: string[] }[];
    },
  );
}
type Policy = ReturnType<typeof readPolicy>;
// The policy that the parts of one synchronous query share. Absent outside a
// query, so a write or a start always reads the file again.
const shared = new WeakMap<object, { policy?: Policy }>();
export function policy(db: Snapshot): Policy {
  const query = shared.get(db);
  return query ? (query.policy ??= readPolicy(db)) : readPolicy(db);
}
export function sharePolicy<T>(db: Snapshot, query: () => T): T {
  if (shared.has(db)) return query();
  shared.set(db, {});
  try {
    return query();
  } finally {
    shared.delete(db);
  }
}
// Shown in place of a value that the policy does not let the reader see.
export const withheld = "NOT_ALLOWED";
export type Decision = "ALLOW" | "DENY" | "REQUIRE_APPROVAL" | "BLOCKED";
export interface Scope {
  mission?: string;
  task?: string;
  actor?: string;
  component?: string;
  environment?: string;
  attempt?: string;
}
export function decide(
  db: Snapshot,
  action: string,
  resource: string,
  scope: Scope = {},
) {
  return decideFromPolicy(
    policy(db),
    db.records.get("manifest.yaml")?.spec.project,
    action,
    resource,
    scope,
  );
}
// Whether a commit of this mission may be shown. An unreadable policy withholds
// it too, so a run that has ended still gives its result.
export function readsGit(db: Parameters<typeof decide>[0], mission?: string) {
  try {
    const { decision } = decide(
      { root: db.root, records: db.records },
      "git.read", "repository", { mission },
    );
    return decision === "ALLOW";
  } catch {
    return false;
  }
}
export function decideFromPolicy(
  p: ReturnType<typeof policy>,
  project: string,
  action: string,
  resource: string,
  scope: Scope = {},
) {
  const policyHash = digest(JSON.stringify([1, p, tools]));
  const rules: string[] = ["core.local-v1"];
  const actor = scope.actor ?? "local-operator";

  const denied = (rules: string[]) =>
    rules.some(
      (rule) =>
        rule === "*" ||
        rule === action ||
        (rule.endsWith(".*") && action.startsWith(rule.slice(0, -1))),
    );
  const denies = p.scopes.filter((s) => denied(s.deny));
  // Unknown narrower scope cannot bypass a prohibition.
  const blocked = denies.some(
    (s) =>
      !scope[s.scope as keyof Scope] || s.id === scope[s.scope as keyof Scope],
  );
  let decision: Decision = "DENY";
  if (
    !project ||
    (scope.environment && scope.environment !== "local") ||
    !resource ||
    resource.length > 512 ||
    resource.includes("..") ||
    /[\0\r\n]/.test(resource)
  )
    rules.push("core.invalid-boundary");
  else if (blocked || denied(p.deny)) rules.push("project.explicit-deny");
  else if (restricted.includes(action)) {
    decision = "REQUIRE_APPROVAL";
    rules.push("core.independent-grant");
  } else if (action === "handoff") {
    decision = "BLOCKED";
    rules.push("core.manual-only");
  } else if (read.includes(action) || local.includes(action)) {
    decision = "ALLOW";
    rules.push(
      read.includes(action)
        ? "core.scoped-read"
        : "core.reviewed-local-operation",
    );
  } else rules.push("core.default-deny");
  return {
    decision: decision as Decision,
    id: randomUUID(),
    rules,
    project,
    actor,
    action,
    resourceHash: digest(resource),
    policyHash,
    environment: "local",
    mission: scope.mission ?? null,
    task: scope.task ?? null,
    attempt: scope.attempt ?? null,
    obligations: ["redact", "respect-host-policy", "revalidate-at-use"],
    at: new Date().toISOString(),
  };
}
export function audit(db: ChangeBuilder, d: ReturnType<typeof decide>) {
  // Every recorded decision needs the policy as it is now.
  check(!shared.has(db), "A query cannot record a decision");
  return db.change(
    "governance/decisions/" + d.id + ".yaml",
    "PolicyDecision",
    "decision-" + d.id,
    { ...d, status: d.decision },
    "POLICY_" + d.decision,
  );
}
export function enforce(
  db: Snapshot,
  action: string,
  resource: string,
  scope: Scope = {},
) {
  const d = decide(db, action, resource, scope);
  check(d.decision === "ALLOW", d.decision + " " + d.rules.join(", "));
  return d;
}
// A host must supply its own trusted principal key, outside any portable YAML.
// Successful authentication cannot turn a DENY into a grant.
export interface Approval {
  id: string;
  principal: string;
  action: string;
  project: string;
  environment: string;
  purpose: string;
  resourceHash: string;
  payloadHash: string;
  policyHash: string;
  expiresAt: string;
  singleUse: true;
}
export function approvalStatus(
  db: Journal,
  grant: Approval,
  expected: Approval,
  signature: Buffer,
  trust: ReadonlyMap<string, KeyObject>,
) {
  if (!grant.singleUse || JSON.stringify(grant) !== JSON.stringify(expected))
    return "MISMATCH";
  if (
    !Number.isFinite(Date.parse(grant.expiresAt)) ||
    Date.parse(grant.expiresAt) <= Date.now()
  )
    return "EXPIRED";
  if (db.records.has("governance/approvals/" + grant.id + ".yaml"))
    return "REVOKED_OR_SPENT";
  if (
    grant.policyHash !== decide(db, grant.action, "approval").policyHash ||
    grant.project !== db.records.get("manifest.yaml")?.spec.project ||
    grant.environment !== "local"
  )
    return "STALE";
  const key = trust.get(grant.principal);
  return key?.type === "public" &&
    key.asymmetricKeyType === "ed25519" &&
    verify(null, Buffer.from(JSON.stringify(grant)), key, signature)
    ? "AUTHENTICATED"
    : "UNTRUSTED";
}
export function allowedInput(db: Journal, path: string) {
  check(
    typeof path === "string" &&
      /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,200}$/.test(path) &&
      !path
        .split("/")
        .some((p) => p.startsWith(".") || p === "node_modules" || !p) &&
      !/(password|private|secret|credential|token|passwd|\.pem|\.key)/i.test(
        path,
      ),
    "Invalid scope or input path",
  );
  const file = safe(db.root, path),
    stat = statSync(file);
  check(
    stat.isFile() && stat.size <= 1048576,
    "Input exceeds 1 MB or is not a file",
  );
  return file;
}
export function gateway(
  db: Journal,
  action: string,
  resource: string,
  execute: boolean,
  scope: Scope,
) {
  const start = performance.now();
  let d = decide(db, action, resource, scope);
  const item = db.records
    .get("discovery/inventory.yaml")
    ?.spec.files.find((f: Data) => f.path === resource);
  if (
    d.decision === "ALLOW" &&
    (!["workspace.read", "report.write"].includes(action) || !item)
  )
    d = {
      ...d,
      decision: "DENY",
      rules: [...d.rules, "gateway.ineligible-target"],
    };
  if (!execute) return { status: d.decision, decision: d, mode: "PREVIEW" };
  const lease = db.lease(randomUUID(), 30000);
  try {
    db.current();
    let result: Data = {};
    if (d.decision === "ALLOW") {
      try {
        enforce(db, "workspace.read", resource, scope);
        const file = allowedInput(db, resource);
        const data = readFileSync(file);
        check(digest(data) === item.sha256, "Stale discovery");
        d = enforce(db, action, resource, scope);
        result = {
          bytes: data.length,
          sha256: digest(data),
          classification: "PRIVATE",
        };
      } catch {
        d = {
          ...d,
          decision: "BLOCKED",
          rules: [...d.rules, "gateway.unsafe-or-changed"],
        };
      }
    }
    db.heartbeat(lease);
    const changes = [audit(db, d)];
    if (d.decision === "ALLOW" && action === "report.write")
      changes.push(
        db.change(
          "operations/reports/" + d.id + ".yaml",
          "ToolReport",
          "report-" + d.id,
          { status: "RECORDED", decision: d.id, ...result },
          "TOOL_REPORT_CREATED",
        ),
      );
    const elapsedMs = performance.now() - start;
    changes.push(
      db.change(
        "operations/invocations/" + d.id + ".yaml",
        "ToolResult",
        "tool-" + d.id,
        {
          status: d.decision,
          decision: d.id,
          action,
          elapsedMs,
          result,
          fence: lease.fence,
        },
        "TOOL_RESULT",
      ),
    );
    db.commit(changes, lease);
    return { status: d.decision, decision: d, result, elapsedMs };
  } finally {
    db.release(lease);
  }
}
