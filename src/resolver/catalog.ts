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
}
// The catalog is part of the reviewed runtime. No target-local YAML or command
// parameter is allowed to introduce a fetch destination or signature path.
const path = safe(pkg, "config/technologies/catalog.yaml");
export const revision =
  "791c9e4dd0ec3e8668496f7581275e600ab3e776648e56a38457ab49c9b87e1f";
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
