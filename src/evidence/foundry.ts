import { existsSync } from "node:fs";
import { basename } from "node:path";
import { checksum } from "../storage/journal.js";
import { load, type Data } from "../domain/record.js";
import { check, digest, safe } from "../policies/files.js";

/** This is the acceptance oracle. The sibling has no application verdict logic. */
export function verifyFoundry(directory: string, manifest: Data | undefined) {
  const rules = "foundry-http-v1";
  const file = safe(directory, "foundry.yaml");
  if (!existsSync(file)) return { rules, status: "NOT_EXECUTED" };
  check(
    manifest?.blueprint === "node-web",
    "A generated node-web manifest is required",
  );
  const m = load(file);
  check(
    m.id === basename(directory) &&
      m.version === rules &&
      m.environment === "local" &&
      Array.isArray(m.rows),
    "Invalid observation manifest",
  );
  const asset = (path: string) =>
    manifest.files.find((f: Data) => f.path === path)?.sha256;
  const expected: [string, string, number, string, string][] = [
    ["GET", "/", 200, "text/html", asset("public/index.html")],
    ["GET", "/app.js", 200, "text/javascript", asset("public/app.js")],
    ["GET", "/health", 200, "application/json", digest('{"status":"ok"}')],
    ["GET", "/ready", 200, "application/json", digest('{"ready":true}')],
    ["POST", "/ready", 405, "application/json", digest('{"error":"method"}')],
    ["GET", "/missing", 404, "application/json", digest('{"error":"missing"}')],
    ["GET", "/ready", 200, "application/json", digest('{"ready":true}')],
  ];
  const faults: number[] = [],
    missing: number[] = [],
    seen = new Set();
  expected.forEach(([method, path, status, media, hash], i) => {
    const row = m.rows[i];
    if (
      !hash ||
      !row ||
      row.outcome !== "COLLECTED" ||
      row.path !== path ||
      row.method !== method ||
      !Number.isFinite(row.ms) ||
      row.ms < 0 ||
      !(
        Date.parse(m.start) <= Date.parse(row.at) &&
        Date.parse(row.at) <= Date.parse(m.end)
      ) ||
      !/^[0-9a-f-]{36}$/.test(row.correlation) ||
      seen.has(row.correlation)
    ) {
      missing.push(i);
      return;
    }
    seen.add(row.correlation);
    if (
      row.sha256 !== hash ||
      row.status !== status ||
      row.media?.split(";")[0] !== media ||
      row.echo !== digest(row.correlation) ||
      row.sniff !== "nosniff" ||
      row.cache !== "no-store"
    )
      faults.push(i);
  });
  const status = faults.length
    ? "VIOLATED"
    : missing.length || m.rows.length !== expected.length
      ? "INCONCLUSIVE"
      : "VERIFIED";
  return {
    rules,
    status,
    observations: m.rows.length,
    sha256: checksum(file),
    blueprint: manifest.digest,
    missing,
    faults,
  };
}
