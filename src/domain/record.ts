import { readFileSync, statSync } from "node:fs";
import { Ajv } from "ajv";
import { parseDocument, stringify } from "yaml";
import { pkg, check } from "../policies/files.js";
export type Data = Record<string, any>;
export interface Entry {
  apiVersion: string;
  kind: string;
  metadata: {
    id: string;
    version: number;
    createdAt: string;
    owner: string;
    classification: string;
    provenance: string;
  };
  spec: Data;
}
const validate = new Ajv({ strict: true, allowUnionTypes: true }).compile(
  JSON.parse(readFileSync(pkg + "schemas/record.schema.json", "utf8")),
);
function scan(v: any, depth = 0) {
  check(depth < 80, "Excessive nesting");
  if (typeof v === "number") check(Number.isFinite(v), "Invalid number");
  if (typeof v === "string")
    check(
      !/-----BEGIN .*PRIVATE KEY|(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S|bearer\s+\S+|:\/\/[^ /]+:[^ /]+@|(?:AKIA|ghp_|sk-)[A-Za-z0-9_-]{16,}/i.test(
        v,
      ),
      "Sensitive value rejected",
    );
  if (v && typeof v === "object")
    for (const [k, item] of Object.entries(v)) {
      check(
        !/^(?:__proto__|constructor|prototype|password|secret|authorization|api[_-]?key|access[_-]?token|token|cookie)$/i.test(
          k,
        ),
        "Forbidden key",
      );
      scan(k, depth + 1);
      scan(item, depth + 1);
    }
}
// JSON is the compact YAML subset used for large machine-written bundles.
// The caller must compare the canonical bytes, which also rejects repeated keys.
export function loadJson(data: string): any {
  const obj = JSON.parse(data);
  scan(obj);
  return obj;
}
export function load(path: string): any {
  check(statSync(path).size <= 16000000, "Oversized YAML");
  const doc = parseDocument(readFileSync(path, "utf8"), {
    uniqueKeys: true,
    stringKeys: true,
    prettyErrors: false,
    resolveKnownTags: false,
  });
  check(
    !doc.errors.length && !doc.warnings.length,
    "Unsafe or invalid YAML (check duplicate keys and tags)",
  );
  const obj = doc.toJS({ maxAliasCount: 0 });
  scan(obj);
  return obj;
}
export function valid(r: any): Entry {
  scan(r);
  check(
    validate(r),
    "Schema violation: " +
      JSON.stringify(validate.errors?.map((e) => [e.instancePath, e.message])),
  );
  const item = r as Entry;
  check(
    new Date(item.metadata.createdAt).toISOString() === item.metadata.createdAt,
    "Invalid date",
  );
  return item;
}
export function entry(
  kind: string,
  id: string,
  spec: Data,
  version = 1,
  classification = "PRIVATE",
): Entry {
  return valid({
    apiVersion: "squadron/v3",
    kind,
    metadata: {
      id,
      version,
      createdAt: new Date().toISOString(),
      owner: "maestro",
      classification,
      provenance: "local-cli",
    },
    spec: JSON.parse(JSON.stringify(spec)),
  });
}
export const yaml = (v: unknown) =>
  stringify(v, { aliasDuplicateObjects: false, lineWidth: 0 });
