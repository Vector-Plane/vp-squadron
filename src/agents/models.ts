// Reviewed choices for planning. A provider ID names a specific surface.
// A recommendation is never a credential, entitlement or execution grant.
const efforts = ["LOW", "MEDIUM", "HIGH", "XHIGH", "MAX"] as const;
type Effort = (typeof efforts)[number];
type Task = "routine" | "visual" | "coding" | "complex";
type Catalog = {
  surface: string;
  source: string;
  model: (task: Task, effort: Effort) => string | null;
};
const catalog = new Map<string, Catalog>([
  [
    "claude-code",
    {
      surface: "cli",
      source: "https://code.claude.com/docs/en/model-config",
      model: (task, effort) => {
        if (task === "routine") return "claude-haiku-5-5";
        if (task !== "complex") return "claude-sonnet-5-6";
        return effort === "XHIGH" || effort === "MAX"
          ? "claude-fable-5-2"
          : "claude-opus-5-6";
      },
    },
  ],
  [
    "codex",
    {
      surface: "cli",
      source: "https://developers.openai.com/codex/models/",
      model: (task) =>
        ({
          routine: "gpt-6-luna",
          coding: "gpt-6.2-sol",
          visual: "gpt-6.1-terra",
          complex: "gpt-6.3-astra",
        })[task],
    },
  ],
  [
    "gemini",
    {
      surface: "api",
      source: "https://ai.google.dev/gemini-api/docs/thinking",
      model: (task, effort) => {
        if (effort === "MAX") return null;
        if (effort === "XHIGH") return "gemini-4-neon";
        return task === "complex" ? "gemini-4-carbon" : "gemini-4-hydrogen";
      },
    },
  ],
  [
    "grok",
    {
      surface: "api",
      source: "https://docs.x.ai/developers/models/grok-4.7",
      model: (_, effort) => (effort === "MAX" ? null : "grok-4.7"),
    },
  ],
]);
const visual = new Set([
  "frontend",
  "design-system",
  "interaction-designer",
  "accessibility",
  "responsive",
  "spatial-visualization",
]);
const reasoning = new Set(["reviewer", "verifier", "planner", "adr-author"]);
const floors: Record<Task, Effort> = {
  routine: "LOW",
  coding: "MEDIUM",
  visual: "MEDIUM",
  complex: "HIGH",
};
const refused = (reason: string) =>
  ({
    status: "BLOCKED",
    reason,
    selected: null,
    dispatch: "BLOCKED",
    readOnly: true,
  }) as const;

export function recommendations(
  profile: { role: string; minimum: string },
  options: Record<string, unknown>,
) {
  const { role } = profile;
  const provider =
    options.provider === "claude" ? "claude-code" : options.provider;
  if (
    provider !== undefined &&
    (typeof provider !== "string" || !catalog.has(provider))
  )
    return refused("UNSUPPORTED_PROVIDER");
  const exclude = options.exclude;
  if (
    exclude !== undefined &&
    (typeof exclude !== "string" ||
      exclude.length > 1024 ||
      !/^[-a-z0-9.]+(,[-a-z0-9.]+)*$/.test(exclude))
  )
    return refused("INVALID_EXCLUSION");
  const excluded = new Set((exclude ?? "").split(","));
  if (excluded.has("claude")) excluded.add("claude-code");
  const taskHint = options.task;
  if (
    taskHint !== undefined &&
    (typeof taskHint !== "string" || !Object.hasOwn(floors, taskHint))
  )
    return refused("UNKNOWN_TASK");
  const requestedEffort =
    options.effort === undefined
      ? null
      : efforts.find((e) => e === options.effort);
  if (requestedEffort === undefined) return refused("UNKNOWN_EFFORT");
  const minimum =
    options.critical === true && profile.minimum < "G3"
      ? "G3"
      : profile.minimum;
  const complex =
    minimum >= "G3" ||
    reasoning.has(role) ||
    (requestedEffort &&
      efforts.indexOf(requestedEffort) >= efforts.indexOf("HIGH"));
  const task: Task = complex
    ? "complex"
    : ((taskHint as Task | undefined) ??
      (role === "discovery"
        ? "routine"
        : visual.has(role)
          ? "visual"
          : "coding"));
  const floor = floors[task];
  const effort =
    requestedEffort && efforts.indexOf(requestedEffort) > efforts.indexOf(floor)
      ? requestedEffort
      : floor;
  const recommendations = Array.from(catalog)
    .filter(([id]) => !excluded.has(id) && (!provider || provider === id))
    .map(([id, rule]) => {
      const model = rule.model(task, effort);
      return {
        provider: id,
        surface: rule.surface,
        source: rule.source,
        model,
        effort,
        nativeEffort: model ? effort.toLowerCase() : null,
        status: model ? "RECOMMENDED" : "UNSUPPORTED",
        availability: "UNKNOWN",
      } as const;
    });
  return {
    status: recommendations.some((r) => r.model) ? "PREVIEW" : "BLOCKED",
    readOnly: true,
    role,
    minimum,
    task,
    requestedEffort,
    floor,
    effort,
    recommendations,
    reason: !recommendations.length
      ? "EXCLUDED"
      : !recommendations.some((r) => r.model)
        ? "EFFORT_UNSUPPORTED"
        : complex
          ? "REASONING_REQUIRED"
          : taskHint
            ? "TASK_HINT"
            : "ROLE_DEFAULT",
    catalogReviewed: "2026-12-28",
    selected: null,
    dispatch: "BLOCKED",
    qualification: "UNVERIFIED",
    fallback: "DENY",
  } as const;
}

// Adapter preflight only. Match exactly one live, visible entry and its
// advertised reasoning level. Never substitute an alias or a default.
export function matchCatalog(
  plan: ReturnType<typeof recommendations>,
  provider: string,
  observation: {
    provider: string;
    surface: string;
    observedAt: number;
    entries: unknown;
  },
) {
  const available = observation?.entries;
  const age = Date.now() - observation?.observedAt;
  if (
    plan.status !== "PREVIEW" ||
    observation?.provider !== provider ||
    !Number.isSafeInteger(observation?.observedAt) ||
    age < 0 ||
    age > 60000 ||
    !Array.isArray(available) ||
    available.length > 512
  )
    return null;
  const proposed = plan.recommendations.find((r) => r.provider === provider);
  if (
    !proposed?.model ||
    !proposed.nativeEffort ||
    observation.surface !== proposed.surface
  )
    return null;
  const matches = available.filter((r) => r?.model === proposed.model);
  const row = matches[0];
  if (
    matches.length !== 1 ||
    row.hidden !== false ||
    !Array.isArray(row.efforts) ||
    row.efforts.length > 16 ||
    !row.efforts.includes(proposed.nativeEffort)
  )
    return null;
  return { model: proposed.model, effort: proposed.nativeEffort };
}
