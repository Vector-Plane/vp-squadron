import { Ajv } from "ajv";
import { readFileSync } from "node:fs";
import semver from "semver";
import { pkg, safe, check, digest } from "../policies/files.js";

export const sdkVersion = "1.0.0";
export const apiVersion = "squadron.plugins/v1";
export type Contract = {
  "inventory.summary": { eligible: number; parsed: number; excluded: number };
  "inventory.consistency": {
    eligibleMatch: boolean;
    exclusionsMatch: boolean;
    referenced: boolean;
  };
  "documentation.coverage": { total: number; verified: number };
};
export type Operator = keyof Contract;
export const points = {
  "inventory.summary": ["discovery.code-analysis", "inventory-v1"],
  "inventory.consistency": ["skills.validator", "consistency-v1"],
  "documentation.coverage": ["documentation.lookup", "coverage-v1"],
} as const;
export type Contribution = {
  [K in Operator]: {
    point: (typeof points)[K][0];
    contractVersion: 1;
    capability: string;
    effectClass: "READ";
    operator: K;
    input: "empty-v1";
    output: (typeof points)[K][1];
    scope: "project-aggregates";
  };
}[Operator];
export type Dependency = { id: string; range: string };
export type Origin = "official" | "local" | "private" | "community";
export type PluginManifest = {
  apiVersion: typeof apiVersion;
  kind: "Plugin";
  metadata: {
    id: string;
    version: string;
    owner: string;
    name: string;
    description: string;
    license: string;
    classification: "PUBLIC" | "PRIVATE";
    source: Origin;
  };
  spec: {
    packaging: 1;
    compatibility: {
      squadron: string;
      sdk: string;
      node: string;
      os: string[];
      arch: string[];
      requires: string[];
    };
    entrypoint: "operators.yaml";
    operatorHash: string;
    mode: "declarative-v1";
    extensions: Contribution[];
    dependencies: Dependency[];
    optionalDependencies: Dependency[];
    conflicts: Dependency[];
    requestedPermissions: {
      filesystem: [];
      network: false;
      secrets: [];
      data: "project-aggregates";
    };
    config: { maxRecords: number };
    budgets: {
      timeoutMs: number;
      maxConcurrentInvocations: 1;
      maxOutputBytes: number;
    };
    lifecycle: {
      autoActivate: false;
      checkpoint: "v1";
      restartAttempts: 0;
      gracefulShutdownSeconds: number;
    };
    governance: {
      policyRefs: ["squadron.plugin.trust"];
      reviewRequired: true;
      publish: false;
      evidence: "journal-v1";
    };
  };
};
export interface PluginContext {
  plugin: string;
  version: string;
  instance: string;
  mission: string;
  task: string;
  attempt: string;
  correlation: string;
  deadline: number;
  signal: AbortSignal;
  config: Readonly<PluginManifest["spec"]["config"]>;
}
export type PluginError =
  | "UNAVAILABLE"
  | "INCOMPATIBLE"
  | "DENIED"
  | "INVALID_INPUT"
  | "LIMIT"
  | "STALE"
  | "FAILED";
export type PluginEvent = {
  id: string;
  topic: "started" | "observed" | "stopped";
  correlation: string;
  depth: number;
};
export interface Checkpoint {
  version: 1;
  lock: string;
  instance: string;
  status: "PENDING" | "COMPLETED" | "FAILED";
  effect: "READ";
}
export interface ReadAdapter {
  health(): { available: boolean };
  invoke(
    context: PluginContext,
    extension: Contribution,
    input: Record<string, never>,
  ): Contract[Operator];
  checkpoint(): Checkpoint;
  restore(snapshot: Checkpoint): void;
  drain(): void;
}
const validator = new Ajv({ strict: true });
function schema(suffix: string) {
  return validator.compile(
    JSON.parse(
      readFileSync(
        safe(pkg, "schemas/plugin" + suffix + ".schema.json"),
        "utf8",
      ),
    ),
  );
}
export const validates = {
  manifest: schema(""),
  config: schema("-config"),
  operators: schema("-operators"),
  trust: schema("-trust"),
  lock: schema("-lock"),
};
export function definePlugin(value: unknown): PluginManifest {
  check(
    validates.manifest(value),
    "Invalid plugin manifest or requested permissions",
  );
  const manifest = value as PluginManifest;
  const { spec, metadata } = manifest;
  check(
    semver.valid(metadata.version) === metadata.version,
    "Invalid plugin version",
  );
  check(validates.config(spec.config), "Invalid plugin configuration");
  const c = spec.compatibility;
  for (const range of [
    c.squadron,
    c.sdk,
    c.node,
    ...[
      ...spec.dependencies,
      ...spec.optionalDependencies,
      ...spec.conflicts,
    ].map((dep) => dep.range),
  ])
    check(
      range.trim() && semver.validRange(range),
      "Invalid version constraint",
    );
  const names = new Set<string>();
  for (const ext of spec.extensions) {
    const [point, output] = points[ext.operator];
    check(
      !names.has(ext.capability) &&
        point === ext.point &&
        output === ext.output,
      "Duplicate capability or unsupported extension contract",
    );
    names.add(ext.capability);
  }
  return structuredClone(manifest);
}
export function describeOperator(
  operator: Operator,
  capability: string,
): Contribution {
  if (!Object.hasOwn(points, operator)) throw Error("Unsupported operator");
  const [point, output] = points[operator];
  return {
    operator,
    capability,
    point,
    output,
    input: "empty-v1",
    scope: "project-aggregates",
    contractVersion: 1,
    effectClass: "READ",
  } as Contribution;
}
// Synchronous delivery to trusted host adapters only. No manifest can install a callback.
export class EventWindow {
  private seen = new Set<string>();
  private queue: PluginEvent[] = [];
  private draining = false;
  private observers = new Set<(event: Readonly<PluginEvent>) => void>();
  private depth = 0;
  failed = 0;
  subscribe(fn: (event: Readonly<PluginEvent>) => void) {
    check(this.observers.size < 4, "Too many plugin observers");
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }
  publish(event: PluginEvent): "DUPLICATE" | "LIMIT" | "DELIVERED" | "QUEUED" {
    if (
      !["started", "observed", "stopped"].includes(event.topic) ||
      !Number.isInteger(event.depth) ||
      event.depth < 0 ||
      Math.max(this.depth, event.depth) > 2 ||
      event.id.length > 120 ||
      event.correlation.length > 120
    )
      return "LIMIT";
    if (this.seen.has(event.id)) return "DUPLICATE";
    if (this.queue.length >= 8 || this.seen.size >= 32) return "LIMIT";
    this.seen.add(event.id);
    this.queue.push(
      Object.freeze({
        id: event.id,
        topic: event.topic,
        correlation: event.correlation,
        depth: Math.max(this.depth, event.depth),
      }),
    );
    if (this.draining) return "QUEUED";
    this.draining = true;
    try {
      while (this.queue.length) {
        const next = this.queue.shift()!;
        this.depth = next.depth + 1;
        for (const fn of [...this.observers])
          try {
            fn(next);
          } catch {
            this.failed++;
          }
      }
    } finally {
      this.draining = false;
      this.depth = 0;
    }
    return "DELIVERED";
  }
}
const outputRules = Object.fromEntries(
  (
    [
      ["inventory.summary", ["eligible", "parsed", "excluded"], "integer"],
      [
        "inventory.consistency",
        ["eligibleMatch", "exclusionsMatch", "referenced"],
        "boolean",
      ],
      ["documentation.coverage", ["total", "verified"], "integer"],
    ] as const
  ).map(([name, required, type]) => [
    name,
    validator.compile({
      type: "object",
      required,
      additionalProperties: false,
      properties: Object.fromEntries(
        required.map((k) => [
          k,
          type === "integer" ? { type, minimum: 0, maximum: 20000 } : { type },
        ]),
      ),
    }),
  ]),
);
export function validateOutput(output: unknown, operator: Operator) {
  check(
    Object.hasOwn(points, operator) && outputRules[operator](output),
    "Output contract violation",
  );
}
export function tracePlugin(s: Record<string, any>) {
  const states: Record<string, string[]> = {
    registry: ["RECORDED", "PARTIAL"],
    activation: ["ACTIVE", "DISABLED", "REVOKED", "DEGRADED"],
    instance: ["RUNNING", "STOPPED", "FAILED"],
    invocation: ["PENDING", "COMPLETED", "FAILED"],
    lock: ["RESOLVED"],
    scaffold: ["PENDING", "QUARANTINED"],
    package: ["PENDING", "QUARANTINED", "INACTIVE", "EXPORTED"],
    revocation: ["REVOKED"],
    conformance: ["OBSERVED"],
  };
  check(
    Object.hasOwn(states, s.category) && states[s.category].includes(s.status),
    "Invalid plugin record state",
  );
  if (s.category === "lock" || s.category === "activation") {
    check(
      Boolean(validates.lock(s.lock)) &&
        s.lockHash === digest(JSON.stringify(s.lock)),
      "Damaged plugin lock",
    );
    const seen = new Set<string>();
    for (const item of s.lock.entries) {
      check(
        !seen.has(item.id) &&
          item.dependencies.every((id: string) => seen.has(id)),
        "Broken plugin lock closure",
      );
      seen.add(item.id);
    }
    const root = s.lock.entries.at(-1);
    check(
      root.id === s.lock.plugin &&
        (!s.plugin || (root.id === s.plugin && root.version === s.version)),
      "Wrong plugin lock target",
    );
  }
  if (s.category === "invocation" || s.category === "conformance") {
    check(
      typeof s.instance === "string" &&
        typeof s.run === "string" &&
        Number.isInteger(s.attempts) &&
        s.attempts > 0 &&
        s.attempts <= 3,
      "Invalid invocation identity",
    );
    if (s.status !== "FAILED")
      check(
        s.checkpoint?.instance === s.instance &&
          s.checkpoint?.version === 1 &&
          s.checkpoint?.lock === s.lockHash &&
          s.checkpoint.effect === "READ" &&
          s.checkpoint.status ===
            (s.status === "PENDING" ? "PENDING" : "COMPLETED") &&
          s.stateHash === digest(JSON.stringify(s.checkpoint)),
        "Invalid plugin checkpoint",
      );
    if (["COMPLETED", "OBSERVED"].includes(s.status)) {
      validateOutput(s.output, s.operator ?? s.capability);
      check(
        s.outputHash === digest(JSON.stringify(s.output)),
        "Invalid plugin output integrity",
      );
    }
  }
}

// Internal preview types only. The executable operator allowlist is unchanged.
export type {
  AssuranceCapability,
  AssuranceCapabilityDescriptor,
  AssuranceError,
  ValidationFacts,
  ValidationPlannerPort,
  ValidationProposal,
} from "./assurance.js";
