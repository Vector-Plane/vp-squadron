import { check } from "../../policies/files.js";
import type { Destination } from "./egress.js";
import type { Host } from "./sandbox.js";

export type Strength =
  // Imposed by the kernel on every process the agent starts.
  | "ENFORCED"
  // Compared by Squadron after every process has ended.
  | "CHECKED_AFTER_EXIT"
  // Sampled by Squadron during the run. A fast change can pass it.
  | "MONITORED"
  // Only the agent program itself promises this.
  | "PROGRAM_POLICY"
  | "NONE";
export const boundaries = [
  "hostFiles",
  "processes",
  "environment",
  "allowedPaths",
  "network",
  "credential",
  "spend",
  "resources",
  "disk",
] as const;
export type Containment = Record<(typeof boundaries)[number], Strength>;

export interface Report {
  succeeded: boolean;
  // null means that the program gave no measurement. It never means zero.
  costMicroUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  models: string[];
}
export interface AgentProgram {
  id: "claude" | "codex";
  // The most this adapter can offer. effectiveContainment gives what holds here.
  containment: Containment;
  // The only hosts that the sandbox can reach. Login renewal is not one.
  destinations: Destination[];
  // The program can start its own sandbox, which needs nested namespaces.
  nestedSandbox: boolean;
  helpArgs: string[];
  requiredFlags: string[];
  login: { variable: string; directory: string; file: string };
  environment: Record<string, string>;
  // Returns a copy for the sandbox without the long-lived refresh credential,
  // or null for a login that is billed by API key.
  prepareLogin(
    raw: string,
    validUntil: number,
  ): { content: string; secrets: string[] } | null;
  command(model: string, ceilingMicroUsd: number): string[];
  report(stdout: string): Report | null;
}

const count = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const total = (...values: unknown[]) => {
  const counts = values.map(count);
  return counts.some((n) => n === null)
    ? null
    : counts.reduce<number>((a, b) => a + b!, 0);
};
const object = (value: unknown): Record<string, any> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : null;
const usd = (micro: number) => (micro / 1e6).toFixed(6);

const enforced = {
  hostFiles: "ENFORCED",
  processes: "ENFORCED",
  environment: "ENFORCED",
  allowedPaths: "CHECKED_AFTER_EXIT",
  network: "ENFORCED",
  resources: "ENFORCED",
  disk: "MONITORED",
} as const;

// A boundary whose mechanism does not work on this machine counts as absent.
export function effectiveContainment(
  { containment }: Pick<AgentProgram, "containment">,
  host: Host,
): Containment {
  if (!host.sandbox)
    return Object.fromEntries(
      boundaries.map((name) => [name, "NONE"]),
    ) as Containment;
  return host.limits ? containment : { ...containment, resources: "NONE" };
}

const claude: AgentProgram = {
  id: "claude",
  containment: {
    ...enforced,
    credential: "PROGRAM_POLICY",
    spend: "PROGRAM_POLICY",
  },
  destinations: [{ host: "api.anthropic.com", port: 443 }],
  nestedSandbox: false,
  helpArgs: ["--help"],
  requiredFlags: [
    "--print",
    "--output-format",
    "--max-budget-usd",
    "--model",
    "--tools",
    "--restricted",
    "--strict-mcp-config",
    "--permission-mode",
    "--permission-prompts",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--no-chrome",
  ],
  login: {
    variable: "CLAUDE_CONFIG_DIR",
    directory: ".claude",
    file: ".credentials.json",
  },
  environment: {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  },
  prepareLogin(raw, validUntil) {
    const login = object(object(JSON.parse(raw))?.claudeAiOauth);
    check(
      typeof login?.accessToken === "string" && login.accessToken.length >= 16,
      "Unsupported login",
    );
    check(
      typeof login.expiresAt === "number" && login.expiresAt > validUntil,
      "Expiring login",
    );
    return {
      content: JSON.stringify({
        claudeAiOauth: { ...login, refreshToken: null },
      }),
      secrets: [login.accessToken],
    };
  },
  command: (model, ceiling) => [
    "--print",
    "--output-format",
    "json",
    "--model",
    model,
    "--max-budget-usd",
    usd(ceiling),
    // File tools only. No command execution, web access or MCP server.
    "--tools",
    "Read,Edit,Write,Glob,Grep",
    "--restricted",
    "--strict-mcp-config",
    "--permission-mode",
    "acceptEdits",
    "--permission-prompts",
    "none",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--no-chrome",
  ],
  report(stdout) {
    const result = object(JSON.parse(stdout));
    if (result?.type !== "result") return null;
    const cost = result.total_cost_usd;
    const usage = object(result.usage);
    const used = Object.keys(object(result.modelUsage) ?? {});
    // A failed login also arrives with subtype "success".
    const succeeded = result.subtype === "success" && result.is_error === false;
    const inputTokens = total(
      usage?.input_tokens,
      usage?.cache_creation_input_tokens,
      usage?.cache_read_input_tokens,
    );
    const outputTokens = count(usage?.output_tokens);
    // Zero is believable only when nothing reached a model.
    const free =
      !succeeded && inputTokens === 0 && outputTokens === 0 && !used.length;
    return {
      succeeded,
      costMicroUsd:
        typeof cost === "number" &&
        cost < 1e6 &&
        (cost > 0 || (cost === 0 && free))
          ? Math.ceil(cost * 1e6)
          : null,
      inputTokens,
      outputTokens,
      models: used
        .filter((name) => /^claude-[a-z0-9.-]{1,60}$/.test(name))
        .slice(0, 8),
    };
  },
};

const codex: AgentProgram = {
  id: "codex",
  containment: {
    ...enforced,
    // Its shell commands can read the login copy, and it has no cost option.
    credential: "NONE",
    spend: "NONE",
  },
  destinations: [{ host: "chatgpt.com", port: 443 }],
  nestedSandbox: true,
  helpArgs: ["exec", "--help"],
  requiredFlags: [
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--strict-config",
    "--skip-git-repo-check",
    "--sandbox",
    "--disable",
    "--config",
    "--model",
    "--color",
    "--cd",
  ],
  login: { variable: "CODEX_HOME", directory: ".codex", file: "auth.json" },
  environment: { CODEX_HOME: "/home/agent/.codex" },
  prepareLogin(raw, validUntil) {
    const login = object(JSON.parse(raw));
    const tokens = object(login?.tokens);
    // An API key is billed per call without a ceiling. Any sign of one counts,
    // because Squadron does not know which of the two the program would use.
    const keyed = [login, tokens].some((part) =>
      Object.entries(part ?? {}).some(
        ([name, value]) => value && /api[_-]?key/i.test(name),
      ),
    );
    if (
      !tokens ||
      keyed ||
      !["chatgpt", undefined].includes(login?.auth_mode as string | undefined)
    )
      return null;
    const access = tokens.access_token;
    check(
      typeof access === "string" && access.length >= 16,
      "Unsupported login",
    );
    const claims = object(
      JSON.parse(
        Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8"),
      ),
    );
    check(
      typeof claims?.exp === "number" && claims.exp * 1000 > validUntil,
      "Expiring login",
    );
    return {
      // Only the fields that the program needs. Unknown ones stay behind.
      content: JSON.stringify({
        auth_mode: login?.auth_mode,
        OPENAI_API_KEY: null,
        tokens: {
          id_token: tokens.id_token,
          access_token: access,
          refresh_token: "",
          account_id: tokens.account_id,
        },
        last_refresh: login?.last_refresh,
      }),
      secrets: [access, tokens.id_token].filter(
        (value) => typeof value === "string" && value.length >= 16,
      ),
    };
  },
  command: (model) => [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--strict-config",
    "--skip-git-repo-check",
    "--sandbox",
    "workspace-write",
    // Account connectors and hosted search would act outside the sandbox.
    ...["--disable", "apps", "--disable", "plugins"],
    ...["--config", 'web_search="disabled"'],
    "--model",
    model,
    "--color",
    "never",
    "--cd",
    "/workspace",
    "-",
  ],
  report(stdout) {
    const events = stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => object(JSON.parse(line)));
    const last = events.findLast(
      (e) => e?.type === "turn.completed" || e?.type === "turn.failed",
    );
    if (!last) return null;
    const usage = object(last.usage);
    return {
      succeeded: last.type === "turn.completed",
      costMicroUsd: null,
      inputTokens: count(usage?.input_tokens),
      outputTokens: count(usage?.output_tokens),
      models: [],
    };
  },
};

export const programs = { claude, codex };
