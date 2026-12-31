import { once } from "node:events";
import type { Journal } from "../storage/journal.js";
import { enforce } from "../governance/index.js";
import { check, id } from "../policies/files.js";
import { skillPin } from "../skills/registry.js";
import { type Data } from "../domain/record.js";
import { trace } from "../specs/index.js";
import { intelligence } from "../intelligence/commands.js";

const tools = [
  [
    "mission_status",
    "mission",
    "Inspect a local mission state and task counts.",
  ],
  [
    "skill_resolution",
    "intent",
    "Resolve a bundled read-only skill and exact lock.",
  ],
  [
    "documentation",
    "technology",
    "Look up the local project documentation pack offline.",
  ],
  ["runbook_validation", "", "Validate local records and show coverage gaps."],
  [
    "evidence_summary",
    "",
    "List local evidence statuses and observation counts.",
  ],
].map(([name, key, description]) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: key ? { [key]: { type: "string", maxLength: 80 } } : {},
    required: key ? [key] : [],
    additionalProperties: false,
  },
}));
interface Tool {
  name: string;
  description: string;
  inputSchema: { required: string[] } & Data;
  annotations?: Data;
}
export interface ToolServer {
  tools: Tool[];
  maxRequests: number;
  // Throws while the tools are not available.
  admit(): void;
  // `client` is what the program says about itself. Nothing proves it.
  call(name: string, value: string, client: Data): Promise<ToolAnswer>;
}
export interface ToolAnswer {
  text: string;
  isError?: boolean;
}

export const serveMcp = (db: Journal) =>
  serveTools({
    tools,
    maxRequests: 200,
    admit() {
      db.current();
      enforce(db, "mcp.read", "local-tools");
    },
    call: async (name, value) => ({
      text: JSON.stringify(await inspect(db, name, value)),
    }),
  });
async function inspect(db: Journal, name: string, value: string) {
  let data: unknown;
  switch (name) {
    case "mission_status": {
      enforce(db, "mission.inspect", value, { mission: value });
      const m = db.records.get("missions/" + value + "/mission.yaml");
      check(m, "Unknown mission");
      data = {
        state: m.spec.state,
        tasks: [...db.records.values()]
          .filter((r) => r.kind === "Task" && r.spec.mission === value)
          .map((t) => ({ id: t.spec.task, status: t.spec.state })),
      };
      break;
    }
    case "skill_resolution": {
      enforce(db, "skill.read", value);
      const p = skillPin(db, value);
      data = {
        status: p.status,
        locks: p.locks,
        policies: p.policies,
        digest: p.digest,
      };
      break;
    }
    case "documentation": {
      enforce(db, "inventory", "project");
      enforce(db, "docs.read", value);
      data = await intelligence(db, "docs query", {
        dry: true,
        technology: value,
        component: ".",
        task: "mcp",
      });
      break;
    }
    case "runbook_validation":
      db.project();
      data = trace([...db.records.values()]);
      break;
    default:
      enforce(db, "conformance.read", "evidence");
      data = [...db.records.values()]
        .filter((r) => r.kind === "Evidence")
        .slice(-30)
        .map((r) => ({
          id: r.metadata.id,
          status: r.spec.status,
          count: r.spec.observations ?? null,
        }));
  }
  return data;
}

// One client over standard input and output, until it closes them.
export async function serveTools(server: ToolServer) {
  const { tools, maxRequests } = server;
  let client: Data = {};
  let initialized = false,
    ready = false,
    requests = 0;
  const version = "2025-11-25";
  async function reply(x: Data) {
    if (!process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...x }) + "\n"))
      await once(process.stdout, "drain");
  }
  async function handle(line: string) {
    let request: Data;
    try {
      request = JSON.parse(line);
    } catch {
      return reply({
        id: null,
        error: { code: -32700, message: "Invalid JSON" },
      });
    }
    if (
      !request ||
      request.jsonrpc !== "2.0" ||
      typeof request.method !== "string" ||
      (request.id !== undefined &&
        !["string", "number"].includes(typeof request.id))
    )
      return reply({
        id: null,
        error: { code: -32600, message: "Invalid request" },
      });
    const { method, params, id: key } = request;
    if (key === undefined) {
      if (initialized && method === "notifications/initialized") ready = true;
      return;
    }
    const ok = (result: Data) => reply({ id: key, result });
    try {
      if (method === "initialize" && !initialized) {
        check(
          typeof params?.protocolVersion === "string" &&
            params.clientInfo &&
            params.capabilities,
          "Missing negotiation",
        );
        initialized = true;
        client = params.clientInfo;
        return ok({
          protocolVersion: version,
          serverInfo: { name: "squadron", version: "3.0.0" },
          capabilities: { tools: {} },
        });
      }
      if (method === "ping") return ok({});
      check(ready, "Initialize first");
      server.admit();
      if (method === "tools/list") return ok({ tools });
      if (method !== "tools/call")
        return reply({
          id: key,
          error: { code: -32601, message: "Unsupported method" },
        });
      const tool = tools.find((t) => t.name === params?.name);
      const args = params?.arguments ?? {};
      check(
        tool &&
          typeof args === "object" &&
          !Array.isArray(args) &&
          Object.keys(args).length === tool.inputSchema.required.length,
        "Invalid tool arguments",
      );
      const value = tool.inputSchema.required.length
        ? args[tool.inputSchema.required[0]]
        : "none";
      check(typeof value === "string", "Expected string");
      id(value);
      const { text, isError } = await server.call(tool.name, value, client);
      return ok({
        content: [{ type: "text", text }],
        ...(isError ? { isError } : {}),
      });
    } catch {
      return reply({
        id: key,
        error: {
          code: -32602,
          message:
            "Unavailable or denied. Check arguments, handshake and workspace sequence. Reconnect after changes.",
        },
      });
    }
  }
  let buffer = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buffer += chunk;
    check(buffer.length <= 131072, "Input budget exceeded");
    let eol;
    while ((eol = buffer.indexOf("\n")) !== -1) {
      check(++requests <= maxRequests && eol <= 16384, "Session request limit");
      await handle(buffer.slice(0, eol));
      buffer = buffer.slice(eol + 1);
    }
  }
}
