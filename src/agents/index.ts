import { recommendations } from "./models.js";
import { Ajv } from "ajv";
import { load } from "../domain/record.js";
import { pkg, check, safe } from "../policies/files.js";
import { localRegistry } from "../adapters/index.js";
import { calibrate } from "../capability-harness/index.js";

type Profile = {
  id: string;
  role: string;
  minimum: string;
  domain: string;
  profile: string;
  capabilities: string[];
  tools: string[];
};
const key = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" };
const list = { type: "array", uniqueItems: true, items: key };
const requiredList = { ...list, minItems: 1 };
const profileSchema = {
  id: key,
  role: key,
  minimum: { enum: ["G0", "G1", "G2", "G3", "G4"] },
  domain: key,
  capabilities: requiredList,
  skills: requiredList,
  tools: requiredList,
  policies: requiredList,
  restrictions: requiredList,
  profile: { type: "string", minLength: 10 },
  rules: requiredList,
  learnings: list,
  knowledge: requiredList,
  qualificationEvidence: list,
};
const ajv = new Ajv({ strict: true });
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const registrySchema = (fields: Record<string, unknown>) =>
  ajv.compile(
    object({
      version: { const: 1 },
      profiles: { type: "array", minItems: 1, items: object(fields) },
    }),
  );
const validate = registrySchema(profileSchema);
const fixtures = registrySchema({
  id: key,
  adapter: { enum: ["host", "api", "cli"] },
  residency: { enum: ["local", "remote"] },
  tools: list,
  capabilities: requiredList,
  availability: { enum: ["UNKNOWN", "BLOCKED"] },
});
const weight = { type: "number", minimum: 0, maximum: 100 };
const weights = object({
  quality: weight,
  domainFit: weight,
  reliability: weight,
  latency: weight,
  cost: weight,
  recovery: weight,
  compatibility: weight,
});
const time = { type: "integer", minimum: 1 };
interface Policy {
  version: 1;
  residency: "local";
  ttlDays: number;
  samplesForConfidence: number;
  weights: Record<string, Record<string, number>>;
  effort: Record<string, number>;
}
const policySchema = ajv.compile<Policy>(
  object({
    version: { const: 1 },
    residency: { const: "local" },
    ttlDays: time,
    samplesForConfidence: time,
    weights: object({ inventory: weights, engineering: weights }),
    effort: object({
      LOW: time,
      MEDIUM: time,
      HIGH: time,
      XHIGH: time,
      MAX: time,
    }),
  }),
);

export function agents(): Profile[] {
  const data = load(safe(pkg, "config/profiles/specialists.yaml"));
  check(
    validate(data),
    "Invalid specialist registry " + ajv.errorsText(validate.errors),
  );
  const profiles = (data as { profiles: Profile[] }).profiles;
  for (const field of ["id", "role"] as const) {
    check(
      new Set(profiles.map((p) => p[field])).size === profiles.length,
      "Duplicate specialist " + field,
    );
  }
  return profiles;
}

export function doctor() {
  return {
    host: "node",
    runtime: process.version,
    invoker: "UNKNOWN",
    spawning: "UNKNOWN",
    residency: "local",
    adapters: localRegistry().list(),
    specialists: agents().length,
    policy:
      "Path checks only. No credentials inspected or external provider called.",
  };
}

export function evaluate() {
  const evidence = calibrate();
  return {
    status: evidence.grade === "G0" ? "MEASURED" : "BLOCKED",
    evidence,
    modelQualification: "UNKNOWN",
  };
}

type Evidence = ReturnType<typeof calibrate>;
function score(
  e: Evidence,
  weights: Record<string, number>,
  confidence: number,
  latencyScale: number,
  budget: number,
) {
  const m = e.metrics;
  const features: Record<string, number> = {
    ...m,
    latency: 1 / (1 + m.latencyMs / latencyScale),
    cost: 1 - m.cost / Math.max(1, budget),
  };
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  check(sum > 0, "Missing routing weights");
  return (
    (Object.entries(weights).reduce((v, [k, w]) => v + features[k] * w, 0) /
      sum) *
    confidence
  );
}

function routingPolicy() {
  const policy = load(safe(pkg, "config/routing/default.yaml"));
  check(
    policySchema(policy),
    "Invalid routing policy " + ajv.errorsText(policySchema.errors),
  );
  return policy;
}
export function recommend(options: Record<string, unknown>) {
  const policy = routingPolicy();
  const profile = agents().find((p) => p.role === options.role);
  if (!profile)
    return {
      status: "BLOCKED",
      reason: "UNKNOWN_SPECIALIST",
      readOnly: true,
      selected: null,
      dispatch: "BLOCKED",
    } as const;
  const plan = recommendations(profile, options);
  if (plan.status === "PREVIEW")
    check(Object.hasOwn(policy.effort, plan.effort), "Effort outside policy");
  return { ...plan, residency: policy.residency };
}

export function route(options: Record<string, string | boolean> = {}) {
  const policy = routingPolicy();
  const profile = agents().find(
    (p) => p.role === (options.role ?? "discovery"),
  );
  check(profile, "Unknown specialist role (see agents list)");
  const domain = options.domain ?? profile.domain;
  check(
    typeof domain === "string" && /^[a-z0-9-]{1,64}$/.test(domain),
    "Invalid domain",
  );
  const effort = String(options.effort ?? "LOW");
  check(Object.hasOwn(policy.effort, effort), "Unknown effort");
  const budget = Number(options.budget ?? 0);
  check(Number.isFinite(budget) && budget >= 0, "Budget must be nonnegative");
  const exclude = String(options.exclude ?? "").split(",");
  const minimum =
    options.critical && profile.minimum < "G3" ? "G3" : profile.minimum;
  const weights =
    profile.role === "discovery"
      ? policy.weights.inventory
      : policy.weights.engineering;
  const registry = localRegistry();
  if (options.illustrate) {
    const data = load(safe(pkg, "examples/sample-config/illustrations.yaml"));
    check(fixtures(data), "Invalid routing illustrations");
    for (const candidate of data.profiles as any[])
      registry.register({
        ...candidate,
        mode: "illustration",
        reason: "Illustration only",
      });
  }
  const evidence = calibrate();
  const candidates = registry.list().map((adapter) => {
    const reasons: string[] = [];
    const trial = adapter.id === evidence.id ? evidence : undefined;
    if (adapter.mode !== "native" || adapter.availability !== "AVAILABLE")
      reasons.push(adapter.reason);
    if (adapter.residency !== policy.residency)
      reasons.push("Residency not approved");
    if (exclude.includes(adapter.id)) reasons.push("Excluded instance");
    if (!profile.tools.every((t) => adapter.tools.includes(t)))
      reasons.push("Tools unavailable");
    if (!profile.capabilities.every((c) => adapter.capabilities.includes(c)))
      reasons.push("Capability mismatch");
    const age = trial ? Date.now() - Date.parse(trial.measuredAt) : null;
    const ttl = policy.ttlDays * 86400000;
    let confidence: number | null = null;
    if (trial && age !== null) {
      if (trial.grade === "UNKNOWN" || trial.grade < minimum)
        reasons.push("Insufficient demonstrated grade");
      if (domain !== trial.domain || domain !== profile.domain)
        reasons.push("Domain not qualified");
      if (trial.metrics.cost > budget) reasons.push("Budget exceeded");
      if (age < 0 || age >= ttl) reasons.push("Stale or invalid evidence");
      else
        confidence =
          Math.min(1, Math.sqrt(trial.samples / policy.samplesForConfidence)) *
          (1 - age / ttl);
      if (minimum >= "G3" && trial.samples < policy.samplesForConfidence)
        reasons.push("Human decision required");
    } else reasons.push("Qualification unknown");
    return {
      id: adapter.id,
      mode: adapter.mode,
      availability: adapter.availability,
      reasons,
      confidence,
      score:
        reasons.length === 0 && trial && confidence !== null
          ? score(trial, weights, confidence, policy.effort[effort], budget)
          : null,
    };
  });
  const eligible = candidates
    .filter((c) => c.score !== null)
    .sort(
      (a, b) =>
        b.score! - a.score! ||
        b.confidence! - a.confidence! ||
        a.id.localeCompare(b.id),
    );
  const selected = eligible[0]?.id ?? null;
  return {
    status: selected ? "SELECTED" : "BLOCKED",
    role: profile.role,
    minimum,
    domain,
    effort,
    budget,
    selected,
    rationale: selected
      ? "Eligible local inventory tool ranked by measured calibration and uncertainty"
      : "No qualified executor. Prepare a manual handoff.",
    version: policy.version,
    weights,
    evidence,
    candidates,
  };
}
