import { parseDocument } from "yaml";
import type { Input, Scope, Claim } from "./types.js";
export const pairs = (v: unknown): [string, any][] =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v) : [];
export const sequence = (v: unknown): any[] => (Array.isArray(v) ? v : []);
export function structured(text: string, json = false) {
  if (json) JSON.parse(text);
  const d = parseDocument(text, {
    uniqueKeys: true,
    stringKeys: true,
    prettyErrors: false,
    resolveKnownTags: false,
  });
  if (d.errors.length || d.warnings.length)
    throw Error("Invalid structured manifest");
  const data = d.toJS({ maxAliasCount: 0 });
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("Expected object");
  return data;
}
export function deps(
  ctx: Input,
  ecosystem: string,
  raw: unknown,
  scope: Scope = "runtime",
) {
  for (const [name, v] of pairs(raw)) {
    const actual = typeof v?.package === "string" ? v.package : name;
    ctx.emit({
      ecosystem,
      name: actual,
      scope,
      declared: typeof v === "object" ? (v?.version ?? v?.sdk) : v,
    });
  }
}
export function npmRequires(pkg: any): Claim["requires"] {
  return [
    ["dependencies", "dependency"],
    ["peerDependencies", "peer"],
    ["optionalDependencies", "optional"],
    ["engines", "engine"],
  ].flatMap(([key, relation]) =>
    pairs(pkg[key]).map(([name, constraint]) => ({
      name,
      constraint,
      relation,
    })),
  );
}
export function pythonRequirement(
  ctx: Input,
  raw: unknown,
  scope: Scope = "runtime",
) {
  if (typeof raw !== "string") return ctx.gap("non-string requirement");
  const line = raw.trim();
  if (!line || line.startsWith("#")) return;
  const m = /^([a-z0-9._-]+)(?:\[[^\]]+\])?\s*([!<>=~.,\d*\s\w+-]*)/i.exec(
    line,
  );
  if (!m || m[0] !== line.split(/[;#]/)[0])
    ctx.gap("dynamic, indirect or URL requirement omitted");
  if (m && !line.includes("://") && !line.includes("@"))
    ctx.emit({
      ecosystem: "pypi",
      name: m[1],
      declared: m[2].trim() || null,
      scope,
    });
}
