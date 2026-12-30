import { readFileSync } from "node:fs";
import { load } from "../domain/record.js";
import { safe, digest, check, pkg } from "../policies/files.js";

export interface Resource {
  ecosystem: string;
  name: string;
  kind: string;
  publisher: string;
  url: string;
  authority: string;
  topics: string[];
  repository?: string;
  release?: string;
  signature?: string;
  symbols?: string[];
  range?: string;
  fetch?: boolean;
  markers?: string[];
  note?: string;
  reviewedAt?: string;
  // Why this package has no API to look up. It never counts as verified.
  exempt?: string;
}
// The catalog is part of the reviewed runtime. No target-local YAML or command
// parameter is allowed to introduce a fetch destination or signature path.
const path = safe(pkg, "config/technologies/catalog.yaml");
export const revision =
  "386d29f15c057f1d8b27e741c3884c49bfeb8ad39176422ac3c3224214a75336";
check(
  digest(readFileSync(path, "utf8").replaceAll("\r\n", "\n")) === revision,
  "Documentation catalog changed. Review its provenance and update the resolver pin",
);
const registry: { version: number; reviewedAt: string; entries: Resource[] } =
  load(path);
const catalog = new Map<string, Resource>();
for (const r of registry.entries) {
  const url = new URL(r.url),
    key = r.ecosystem + ":" + r.name;
  check(
    registry.version === 1 &&
      !catalog.has(key) &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      !!r.authority &&
      !!r.publisher &&
      r.topics.length > 0,
    "Invalid or ambiguous documentation source",
  );
  if (r.fetch)
    check(
      r.markers?.length && r.note,
      "A network resource needs review markers and a bounded original note",
    );
  catalog.set(key, r);
}
export const reviewedAt = registry.reviewedAt;
export const reviewedURLs = () => registry.entries.map((r) => r.url);
export const resource = (ecosystem: string, name: string) =>
  catalog.get(ecosystem + ":" + name);
export const permitted = (url: string) =>
  registry.entries.some((r) => r.fetch && r.url === url);
