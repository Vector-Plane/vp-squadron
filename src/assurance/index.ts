import { randomUUID } from "node:crypto";
import { traceCommand, inspectIntent, decideIntent } from "./intent.js";
import { budget, refusedPlan, simulate } from "./planning.js";
import { trust } from "./trust.js";
import type { AgentTasks } from "../domain/execution.js";
import { load, type Data } from "../domain/record.js";
import { pkg, id, check, digest } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import { tools, gateway, decide, enforce, audit } from "../governance/index.js";
import { commit } from "../intelligence/registry.js";
import { trace } from "../specs/index.js";

function timeline(db: Journal, o: Data) {
  const rows = db.events.flatMap((e) => {
    const r = e.spec.record,
      s = r.spec;
    if ((o.mission && s.mission !== o.mission) || (o.task && s.task !== o.task))
      return [];
    return [
      {
        sequence: e.spec.sequence,
        at: e.metadata.createdAt,
        correlation: e.spec.correlation,
        event: e.spec.action,
        entity: r.metadata.id,
        mission: s.mission,
        task: s.task,
        attempt: s.attemptId ?? s.attempt,
        session: s.session,
        decision: s.policyDecision ?? s.decision,
        lock: s.lockDigest,
        state: s.state ?? s.status,
        elapsedMs: s.elapsedMs,
      },
    ];
  });
  const attempts = new Set(rows.map((r) => r.attempt).filter(Boolean));
  const measured = rows.map((r) => r.elapsedMs).filter(Number.isFinite);
  return {
    cursor: db.seq,
    total: rows.length,
    attempts: attempts.size,
    gaps: rows
      .filter((r) => r.event === "TASK_ASSIGNED" && !r.decision)
      .map((r) => r.sequence),
    durationSamples: measured.length,
    histogramMs: [10, 100, 1000, 10000].map((le) => ({
      le,
      count: measured.filter((v) => v <= le).length,
    })),
    events: rows.filter((r) => r.sequence > Number(o.after ?? 0)).slice(0, 300),
    billing: "UNKNOWN",
    destination: "local only",
  };
}
export function assurance(
  db: Journal,
  cmd: string,
  o: Data,
  input: () => Data,
  agents?: Pick<AgentTasks, "plan">,
) {
  const mission = id(o.mission ?? "demo");
  const records = [...db.records.values()];
  if (
    /^(mission |observe |budget |requirements |graph |trace |impact )/.test(cmd)
  )
    enforce(
      db,
      "mission.inspect",
      mission,
      o.mission && /^(mission |observe |budget )/.test(cmd) ? { mission } : {},
    );
  if (cmd.startsWith("conformance "))
    enforce(db, "conformance.read", "journal");
  if (cmd === "intent inspect") return inspectIntent(db, input(), o.execute);
  if (cmd === "intent approve") return decideIntent(db, "APPROVED", o);
  if (cmd === "intent reject") return decideIntent(db, "REJECTED", o);
  if (
    [
      "requirements validate",
      "trace explain",
      "impact plan",
      "graph export",
    ].includes(cmd)
  )
    return traceCommand(db, cmd, o);
  if (
    [
      "trust inventory",
      "trust sbom",
      "provenance record",
      "provenance verify",
      "release propose",
      "release readiness",
    ].includes(cmd)
  )
    return trust(db, cmd, o);
  if (["mission simulate", "budget forecast"].includes(cmd)) {
    const g = o.file ? input() : load(pkg + "config/squadron.defaults.yaml");
    try {
      const simulation = simulate(
        db,
        g,
        g.loop ?? load(pkg + "config/squadron.defaults.yaml").loop,
        mission,
        agents,
      );
      return simulation.status === "BLOCKED"
        ? refusedPlan(simulation)
        : simulation;
    } catch (err) {
      return {
        status: "BLOCKED",
        reason: err instanceof Error ? err.message : "Invalid plan",
      };
    }
  }
  if (cmd === "budget status") return budget(db, mission).current();
  if (["observe timeline", "observe trace"].includes(cmd))
    return timeline(db, o);
  if (cmd === "tools list") return tools;
  if (cmd === "tools inspect")
    return (
      tools.find((t) => t.action === o.id) ?? {
        status: "BLOCKED",
        reason: "Unknown capability",
      }
    );
  const action = o.action ?? o.id ?? "workspace.read";
  check(/^[a-z][a-z.-]{0,62}$/.test(action), "Use a registered action");
  const scope = {
    mission,
    task: id(o.task ?? "manual"),
    component: o.component,
    environment: o.environment ?? "local",
  };
  if (cmd === "tools invoke")
    return gateway(db, action, o.path ?? "", o.execute, scope);
  if (["policy explain", "policies explain", "tools authorize"].includes(cmd)) {
    const decision = decide(db, action, o.path ?? "project", scope);
    return { ...decision, status: decision.decision, grantIssued: false };
  }
  if (cmd === "approval status")
    return {
      trustedAuthority: "NOT_CONFIGURED",
      grants: records.filter((r) => r.kind === "Approval").map((r) => r.spec),
    };
  if (cmd === "approval revoke") {
    const k = id(o.id ?? ""),
      d = enforce(db, "approval.revoke", k);
    const record = {
      grantId: k,
      status: "REVOKED",
      policyHash: d.policyHash,
      at: d.at,
    };
    if (o.execute)
      commit(db, [
        audit(db, d),
        db.change(
          "governance/approvals/" + k + ".yaml",
          "Approval",
          "grant-" + k,
          record,
        ),
      ]);
    return { ...record, status: o.execute ? "REVOKED" : "PREVIEW" };
  }
  if (cmd === "conformance catalog")
    return load(pkg + "config/governance/conformance.yaml");
  if (cmd === "conformance report")
    return {
      status: "BLOCKED",
      reports: records
        .filter((r) => r.kind === "Conformance")
        .map((r) => r.spec),
      reason: "No trusted independent signing authority",
    };
  if (cmd === "conformance run") {
    const catalog = load(pkg + "config/governance/conformance.yaml");
    const d = enforce(db, "conformance.read", "journal");
    const validation = trace(records);
    const claims = catalog.claims.map(([id, kind, invariant]: string[]) => {
      const hits = records.filter((r) => r.kind === kind);
      return {
        id,
        kind,
        invariant,
        scenarioVersion: catalog.version,
        observations: hits.length,
        refs: hits.slice(-10).map((r) => r.metadata.id),
        verdict: hits.length ? "INCONCLUSIVE" : "NOT_EXECUTED",
        reason: hits.length
          ? "Record present. Requires independent evaluation of the scoped observation."
          : "No matching record",
      };
    });
    const result = {
      status: "BLOCKED",
      preconditions: "Local journal snapshot only",
      claims,
      protocol: "3.0.0",
      environment: process.platform,
      version: process.version,
      sequence: db.seq,
      fingerprint:
        db.records.get("discovery/inventory.yaml")?.spec.fingerprint ??
        "UNKNOWN",
      digest: digest(JSON.stringify(claims)),
      validation,
    };
    if (o.execute) {
      const key = randomUUID();
      commit(db, [
        audit(db, d),
        db.change(
          "quality/conformance/" + key + ".yaml",
          "Conformance",
          "conformance-" + key,
          result,
        ),
      ]);
    }
    return result;
  }
  throw Error("Unsupported governance command");
}
