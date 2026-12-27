import {
  constants,
  accessSync,
  existsSync,
  readFileSync,
  statSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import { delimiter, basename, dirname, join, isAbsolute } from "node:path";
import { Ajv } from "ajv";
import { safe, check, digest, pkg } from "../policies/files.js";
import { readBounded } from "../distribution/archive.js";
import { load } from "../domain/record.js";

const programs = {
  node: "runtime",
  codex: "agent-cli",
  claude: "agent-cli",
  agy: "agent-cli",
  gemini: "agent-cli",
  hermes: "agent-cli",
  "cursor-agent": "agent-cli",
  agent: "ambiguous-cli",
  cursor: "editor",
  code: "editor",
  idea: "editor",
  windsurf: "editor",
} as const;
export type HostId = keyof typeof programs;
export interface Installation {
  id: HostId;
  kind: string;
  installation: "DETECTED" | "NOT_FOUND" | "UNKNOWN" | "UNREACHABLE";
  identity: "VERIFIED" | "UNKNOWN";
  observedVersion: string | null;
  method: string;
  fingerprint: string | null;
  pathTrust: string;
  authentication: "UNKNOWN" | "NOT_APPLICABLE";
  permission: "REQUIRED" | "APPROVED_SCOPE";
  health: "READY" | "UNKNOWN";
  integration: "METADATA_ONLY" | "REPOSITORY_MODE";
  evidence: "VERIFIED" | "NOT_EXECUTED";
  features: string[];
}
const schema = new Ajv({ strict: true, allowUnionTypes: true }).compile(
  JSON.parse(readFileSync(safe(pkg, "schemas/host.schema.json"), "utf8")),
);
function codeVersion(canonical: string): string | null {
  if (process.platform !== "linux" || canonical !== "/usr/share/code/bin/code")
    return null;
  try {
    const metadata = (name: string) =>
      JSON.parse(
        readBounded(
          safe("/", "usr/share/code/resources/app/" + name),
          128 * 1024,
        ).toString("utf8"),
      );
    const app = metadata("package.json");
    const product = metadata("product.json");
    if (
      app.name === "Code" &&
      product.nameLong === "Visual Studio Code" &&
      product.applicationName === "code" &&
      typeof app.version === "string" &&
      app.version === product.version &&
      app.version.length <= 50 &&
      /^\d+\.\d+\.\d+$/.test(app.version)
    )
      return app.version;
  } catch {
    // Package metadata is optional and cannot grant runtime privileges.
  }
  return null;
}

function probe(id: HostId, root: string): Installation {
  const native = id === "node";
  let method = "PATH regular file metadata",
    fingerprint: string | null = null,
    pathTrust = "UNKNOWN";
  let observedVersion: string | null = native ? process.versions.node : null;
  let installation: Installation["installation"] = "NOT_FOUND";
  const directories = (process.env.PATH ?? "").split(delimiter);
  if (directories.length > 256) installation = "UNKNOWN";
  const candidates = native
    ? [process.execPath]
    : directories
        .slice(0, 256)
        .filter((p) => p.length < 2048 && isAbsolute(p))
        .flatMap((p) =>
          (process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""]).map(
            (s) => join(p, id + s),
          ),
        );
  for (const absolute of candidates) {
    try {
      if (!lstatSync(absolute, { throwIfNoEntry: false })) continue;
      const canonical = realpathSync(absolute);
      const st = statSync(canonical);
      if (!st.isFile()) continue;
      accessSync(canonical, constants.X_OK);
      installation = "DETECTED";
      fingerprint = digest(
        JSON.stringify([canonical, st.size, st.mtimeMs, st.dev, st.ino]),
      );
      if (native) {
        pathTrust = "RUNNING_PROCESS";
        method = "current Node process";
      } else {
        if (id === "code" && (observedVersion = codeVersion(canonical))) {
          method = "PATH and Linux VS Code package metadata";
          fingerprint = digest(JSON.stringify([fingerprint, observedVersion]));
        }
        pathTrust =
          canonical.startsWith(root + "/") ||
          absolute !== canonical ||
          Boolean(st.mode & 0o022) ||
          st.uid === process.getuid?.()
            ? "REVIEW_REQUIRED"
            : "UNVERIFIED";
      }
      break;
    } catch {
      installation = "UNREACHABLE";
      break;
    }
  }
  return {
    id,
    kind: programs[id],
    installation,
    identity: native ? "VERIFIED" : "UNKNOWN",
    observedVersion,
    method,
    fingerprint,
    pathTrust,
    authentication: native ? "NOT_APPLICABLE" : "UNKNOWN",
    permission: native ? "APPROVED_SCOPE" : "REQUIRED",
    health: native ? "READY" : "UNKNOWN",
    integration: native ? "REPOSITORY_MODE" : "METADATA_ONLY",
    evidence: native ? "VERIFIED" : "NOT_EXECUTED",
    features: native ? ["local-inventory", "journal", "file-handoff"] : [],
  };
}
export function installations(root: string) {
  const rows = Object.keys(programs).map((k) => probe(k as HostId, root));
  check(schema(rows), "Host metadata violated the inventory schema");
  return rows;
}

export interface HostAdapter {
  version: 1;
  probe(): Installation;
  describeCapabilities(): string[];
  checkHealth(): Installation["health"];
  validateConfig(): boolean;
  planInvocation(): { status: string; reason: string };
  start(): { status: "UNSUPPORTED" };
  requestCancel(): { status: "UNSUPPORTED" };
  pause(): { status: "UNSUPPORTED" };
  resume(): { status: "UNSUPPORTED" };
  reconcile(previous: Installation): "UNCHANGED" | "REVIEW_REQUIRED";
  diagnostics(): { installation: Installation; scope: string };
}
export function adapter(root: string, id: HostId): HostAdapter {
  check(Object.hasOwn(programs, id), "Unknown host candidate");
  const inspect = () => probe(id, root);
  const unsupported = () => ({ status: "UNSUPPORTED" as const });
  return {
    version: 1,
    probe: inspect,
    describeCapabilities: () => inspect().features,
    checkHealth: () => inspect().health,
    validateConfig: () => inspect().identity === "VERIFIED",
    planInvocation: () => ({
      status: "MANUAL_HANDOFF",
      reason:
        "No native agent launch adapter. Use the reviewed repository or a local mission.",
    }),
    start: unsupported,
    requestCancel: unsupported,
    pause: unsupported,
    resume: unsupported,
    reconcile: (previous) =>
      previous.id === id &&
      !!previous.fingerprint &&
      previous.fingerprint === inspect().fingerprint
        ? "UNCHANGED"
        : "REVIEW_REQUIRED",
    diagnostics: () => ({
      installation: inspect(),
      scope: "process machine only",
    }),
  };
}

function sibling(root: string) {
  try {
    const dir = safe(dirname(root), basename(root) + "-harness-e2e");
    if (!existsSync(dir)) return { status: "NOT_FOUND" };
    const file = (p: string) => {
      const name = safe(dir, p),
        st = statSync(name);
      check(st.isFile() && st.size <= 1048576, "Unsupported sibling metadata");
      return name;
    };
    const manifest = JSON.parse(readFileSync(file("package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(file("package-lock.json"), "utf8"));
    const catalog = load(file("config/catalog.yaml"));
    const axios = lock.packages?.["node_modules/axios"]?.version;
    const compatible =
      manifest.name === "squadron-local-observer" &&
      manifest.private === true &&
      typeof axios === "string" &&
      /^\d+\.\d+\.\d+$/.test(axios) &&
      manifest.dependencies?.axios &&
      manifest.devDependencies?.typescript &&
      catalog?.version === "http-v1" &&
      catalog.environment === "local" &&
      Array.isArray(catalog.scenarios);
    if (!compatible) return { status: "REVIEW_REQUIRED" };
    const components = [
      "package.json",
      "package-lock.json",
      "config/catalog.yaml",
      "src/cli.ts",
      "src/workflows.ts",
    ];
    const hashes = components.map((p) => digest(readFileSync(file(p))));
    const matches = components.every(
      (p, i) =>
        digest(readFileSync(safe(pkg, "templates/harness-e2e/" + p))) ===
        hashes[i],
    );
    return {
      status: matches ? "TEMPLATE_MATCH" : "REVIEW_REQUIRED",
      revision: digest(JSON.stringify(hashes)),
      axiosVersion: axios,
      scenarios: catalog.scenarios
        .filter((s: { id: unknown }) =>
          ["control", "dependency", "session"].includes(String(s?.id)),
        )
        .map((s: { id: string }) => String(s.id))
        .slice(0, 3),
    };
  } catch {
    return { status: "BLOCKED" };
  }
}
export function harnesses(root: string) {
  const app = sibling(root);
  return [
    {
      id: "application",
      name: "Application E2E",
      scope: "Sibling candidate · local HTTP",
      ...app,
      health: "UNKNOWN",
      operations: ["plan", "inspect", "report"],
    },
    {
      id: "runtime",
      name: "Agent Runtime",
      scope: "Installed CLI metadata",
      status: "METADATA_ONLY",
      operations: ["inspect"],
    },
    {
      id: "capability",
      name: "Agent Capability",
      scope: "Local AST calibration",
      status: "LOCAL",
      operations: ["capabilities evaluate"],
    },
    {
      id: "chaos",
      name: "Chaos",
      scope: "No approved fault injector",
      status: "BLOCKED",
      operations: [],
    },
    {
      id: "skill",
      name: "Skill Evaluation",
      scope: "Skill effectiveness",
      status: "NOT_EXECUTED",
      operations: ["skills evaluate"],
    },
    {
      id: "conformance",
      name: "Conformance",
      scope: "Control plane invariants",
      status: "NOT_EXECUTED",
      operations: ["conformance report"],
    },
  ];
}
