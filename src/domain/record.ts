import { readFileSync, statSync } from "node:fs";
import { type SchemaCheck, lazySchema } from "../policies/schema.js";
import { parseDocument, stringify } from "yaml";
import { condensed } from "../policies/condense.js";
import { knownFormat, shown } from "../policies/disclosure.js";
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
const recordSchema: Data = JSON.parse(
  readFileSync(pkg + "schemas/record.schema.json", "utf8"),
);
const recordKinds = new Set<unknown>(recordSchema.properties.kind.enum);
const checks = new Map<unknown, SchemaCheck<Entry>>();
// The other branch kinds cannot match, so a check for one kind leaves them out
// and keeps the same errors. Any other value meets the whole schema.
function recordCheck(r: any) {
  const kind =
    r && !Array.isArray(r) && recordKinds.has(r.kind) ? r.kind : null;
  let test = checks.get(kind);
  if (!test) {
    const others = new Set(
      [...recordKinds]
        .filter((other) => kind !== null && other !== kind)
        .map((other) =>
          JSON.stringify({ properties: { kind: { const: other } } }),
        ),
    );
    const allOf = recordSchema.allOf.filter(
      (rule: Data) => !others.has(JSON.stringify(rule.if)),
    );
    test = lazySchema<Entry>({ ...recordSchema, allOf }, { unions: true });
    checks.set(kind, test);
  }
  return test;
}
// Records repeat a few hundred field names, so remember the accepted ones.
const cleared = new Set<string>();
function scanKey(k: string, depth: number) {
  if (cleared.has(k)) return;
  check(
    !/^(?:__proto__|constructor|prototype|password|secret|authorization|api[_-]?key|access[_-]?token|token|cookie)$/i.test(
      k,
    ),
    "Forbidden key",
  );
  scan(k, depth);
  if (k.length <= 64 && cleared.size < 4096) cleared.add(k);
}
// Longer texts are reduced first, because the rule below is slow on some repeats.
const shortText = 1024;
function scan(v: any, depth = 0) {
  if (typeof v === "string" && v.length > shortText) v = condensed(v).text;
  check(depth < 80, "Excessive nesting");
  if (typeof v === "number") check(Number.isFinite(v), "Invalid number");
  if (typeof v === "string")
    check(
      !/-----BEGIN .*PRIVATE KEY|(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S|bearer\s+\S+|:\/\/[^ /]+:[^ /]+@|(?:AKIA|ghp_|sk-)[A-Za-z0-9_-]{16,}/i.test(
        v,
      ),
      "Sensitive value rejected",
    );
  if (Array.isArray(v))
    // Array indexes can match neither expression, so only the items need a scan.
    for (const item of v) scan(item, depth + 1);
  else if (v && typeof v === "object")
    for (const k of Object.keys(v)) {
      scanKey(k, depth + 1);
      scan(v[k], depth + 1);
    }
}
type Trail = readonly string[];
// The owner is the closest enclosing object that names a project file.
function strings(
  v: any,
  visit: (text: string, trail: Trail, owner?: string) => void,
  trail: string[] = [],
  owner?: string,
) {
  if (typeof v === "string") return visit(v, trail, owner);
  if (!v || typeof v !== "object") return;
  if (typeof v.path === "string") owner = v.path;
  for (const k of Object.keys(v)) {
    trail.push(k);
    if (!Array.isArray(v)) visit(k, trail, owner);
    strings(v[k], visit, trail, owner);
    trail.pop();
  }
}
function refused(text: string) {
  try {
    scan(text);
    return false;
  } catch {
    return true;
  }
}
// The parts of a text that can tell a value. Shorter ones match ordinary names.
const parts = (text: string) =>
  [/[^\w./-]+/, /[^\w-]+/, /[\W_]+/]
    .flatMap((by) =>
      text.split(by).map((part) => part.replace(/(?<![./])[./]+$/, "")),
    )
    .filter(
      (part) => part.length >= 8 || (part.length >= 4 && /\d/.test(part)),
    );
// The text from the word where its first refused match ends, or where a known
// format starts. Halving finds that end. A long text is compared whole.
function refusedPart(text: string) {
  if (text.length > 2_000) return text;
  let low = 0;
  let high = text.length;
  if (!refused(text)) low = high - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (refused(text.slice(0, middle))) high = middle;
    else low = middle;
  }
  const known = text.search(knownFormat);
  const end = known < 0 ? high - 1 : Math.min(high - 1, known);
  return text.slice(text.lastIndexOf(" ", end) + 1);
}
// Names that share a part with a refused text are hidden with it.
function place(texts: string[], trail: Trail, owner?: string, path?: string) {
  const values = texts.map(refusedPart).join("\n").toLowerCase();
  const words = parts(values);
  const repeats = (name: string) => {
    const lower = name.toLowerCase();
    return (
      refused(name) ||
      parts(lower).some((part) => values.includes(part)) ||
      words.some((word) => lower.includes(word))
    );
  };
  const fields = trail.map((part) => shown(part, repeats).slice(0, 40));
  return (
    (path === undefined ? "" : `in ${shown(path, repeats)} `) +
    `at ${fields.join(".") || "the top level"}` +
    (owner === undefined ? "" : ` for ${shown(owner, repeats)}`)
  );
}
// Repeats a failed scan only to say where, never what.
function vet(v: any) {
  try {
    scan(v);
  } catch (error) {
    if ((error as Error).message === "Sensitive value rejected")
      strings(v, (text, trail, owner) => {
        if (refused(text))
          throw Error(
            "Sensitive value rejected " +
              place([text], trail.slice(0, 12), owner),
          );
      });
    throw error;
  }
}
// Only new history meets the full list of formats. Values the journal already
// holds may be carried forward, or an older mission could never advance.
export function admit(path: string, record: Entry, held: Iterable<Entry>) {
  const found = new Map<string, [Trail, string?]>();
  strings(record, (text, trail, owner) => {
    if (knownFormat.test(text) && !found.has(text))
      found.set(text, [trail.slice(0, 12), owner]);
  });
  if (!found.size) return;
  for (const old of held) strings(old, (text) => found.delete(text));
  for (const [trail, owner] of found.values())
    throw Error(
      "Sensitive value rejected " +
        place([...found.keys()], trail, owner, path),
    );
}
// Whether a new record may hold this value. Use it for text from an agent.
export function storable(value: unknown) {
  try {
    scan(value);
  } catch {
    return false;
  }
  let known = false;
  strings(value, (text) => (known ||= knownFormat.test(text)));
  return !known;
}
export function load(path: string): any {
  check(statSync(path).size <= 16000000, "Oversized YAML");
  return loadBytes(readFileSync(path));
}
// Projection comparisons must parse the bytes of the checked descriptor.
export function loadBytes(bytes: Buffer): any {
  check(bytes.length <= 16000000, "Oversized YAML");
  const doc = parseDocument(bytes.toString("utf8"), {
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
  vet(obj);
  return obj;
}
// Matches the journal size that offline inspection and the portfolio accept.
export const bundleBytes = 64 * 1024 * 1024;
// Snapshots and handoffs are written as compact JSON, a YAML subset. Files
// written as YAML by earlier builds stay readable under the YAML limit.
export function loadBundle(path: string) {
  check(statSync(path).size <= bundleBytes, "Oversized bundle");
  const data = readFileSync(path);
  if (data[0] !== 0x7b) return { value: load(path), data, compact: false };
  return { value: compactBundle(data), data, compact: true };
}
export function compactBundle(data: Buffer) {
  const value = JSON.parse(data.toString("utf8"));
  vet(value);
  // Comparing the canonical bytes also rejects repeated keys.
  check(
    data.equals(Buffer.from(JSON.stringify(value))),
    "Noncanonical or changed bundle",
  );
  return value;
}
export function valid(r: any): Entry {
  vet(r);
  return conforms(r);
}
// Schema and date only. Use it for a value whose container already passed
// valid(), which scans every nested key and string at a greater depth.
export function conforms(r: any): Entry {
  const validate = recordCheck(r);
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
// Restored events are compared with these values. If one ever changes, events
// written before that must stay restorable.
export const metadataOf = (
  id: string,
  version = 1,
  classification = "PRIVATE",
): Entry["metadata"] => ({
  id,
  version,
  createdAt: new Date().toISOString(),
  owner: "maestro",
  classification,
  provenance: "local-cli",
});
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
    metadata: metadataOf(id, version, classification),
    spec: JSON.parse(JSON.stringify(spec)),
  });
}
export const yaml = (v: unknown) =>
  stringify(v, { aliasDuplicateObjects: false, lineWidth: 0 });
