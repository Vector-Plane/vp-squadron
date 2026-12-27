import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export interface Adapter {
  id: string;
  adapter: "host" | "cli" | "api" | "manual";
  residency: "local" | "remote" | "UNKNOWN";
  tools: string[];
  capabilities: string[];
  availability: "AVAILABLE" | "UNKNOWN" | "BLOCKED";
  mode: "native" | "handoff" | "disabled" | "illustration";
  reason: string;
}

function installed(name: string) {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    if (!isAbsolute(dir)) return false;
    const file = join(dir, name + (process.platform === "win32" ? ".exe" : ""));
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

export class Registry {
  private adapters = new Map<string, Adapter>();
  register(adapter: Adapter) {
    if (this.adapters.has(adapter.id)) throw Error("Duplicate adapter ID");
    this.adapters.set(adapter.id, adapter);
  }
  list() {
    return [...this.adapters.values()];
  }
}

export function localRegistry() {
  const registry = new Registry();
  registry.register({
    id: "local-ast",
    adapter: "host",
    availability: "AVAILABLE",
    residency: "local",
    mode: "native",
    tools: ["typescript"],
    capabilities: ["inventory"],
    reason: "Bundled static TypeScript analyzer",
  });
  registry.register({
    id: "manual",
    adapter: "manual",
    availability: "AVAILABLE",
    residency: "local",
    mode: "handoff",
    tools: ["yaml"],
    capabilities: ["handoff"],
    reason: "User-mediated transfer only",
  });
  for (const id of ["codex", "gemini", "claude"]) {
    const found = installed(id);
    registry.register({
      id,
      adapter: "cli",
      availability: found ? "UNKNOWN" : "BLOCKED",
      residency: "UNKNOWN",
      mode: "disabled",
      tools: [],
      capabilities: [],
      reason: found
        ? "Executable detected; access unverified"
        : "Executable absent from search path",
    });
  }
  registry.register({
    id: "external-api",
    adapter: "api",
    availability: "BLOCKED",
    residency: "UNKNOWN",
    mode: "disabled",
    tools: [],
    capabilities: [],
    reason: "No approved connector",
  });
  return registry;
}
