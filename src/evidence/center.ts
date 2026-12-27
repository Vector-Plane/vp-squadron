import { existsSync } from "node:fs";
import { basename } from "node:path";
import { load, type Data } from "../domain/record.js";
import { safe, check } from "../policies/files.js";
import { checksum } from "../storage/journal.js";
const names = [
  "health",
  "anonymous",
  "origin",
  "pair",
  "snapshot",
  "refresh",
  "replay",
  "stale",
  "cursor",
  "invalid",
  "logout",
  "ended",
];
export function verifyCenter(dir: string) {
  const file = safe(dir, "center.yaml"),
    rules = "center-v1";
  if (!existsSync(file)) return { status: "NOT_EXECUTED", rules };
  const { run, version, rows, start, end } = load(file);
  check(
    version === rules && run === basename(dir) && Array.isArray(rows),
    "Invalid center capture",
  );
  const missing: string[] = [],
    faults: string[] = [],
    seen = new Set();
  const expected = [200, 401, 403, 200, 200, 200, 200, 409, 200, 400, 200, 401];
  names.forEach((n, i) => {
    const r: Data = rows[i];
    if (
      !r ||
      r.name !== n ||
      r.outcome !== "COLLECTED" ||
      !Number.isFinite(r.ms) ||
      r.ms < 0 ||
      !(
        Date.parse(start) <= Date.parse(r.at) &&
        Date.parse(r.at) <= Date.parse(end)
      ) ||
      !r.correlation ||
      seen.has(r.correlation)
    )
      missing.push(n);
    else if (r.status !== expected[i] || r.cache !== "no-store") faults.push(n);
    seen.add(r?.correlation);
  });
  if (!missing.length) {
    if (
      rows[0].phase !== "READY" ||
      rows[5].phase !== "RECORDED" ||
      rows[6].replayed !== true ||
      rows[10].phase !== "ENDED"
    )
      faults.push("lifecycle");
    if (
      !Number.isSafeInteger(rows[4].sequence) ||
      !(
        rows[5].sequence > rows[4].sequence &&
        rows[6].sequence === rows[5].sequence &&
        rows[8].sequence === rows[5].sequence &&
        rows[8].events > 0
      )
    )
      faults.push("replay or cursor");
  }
  return {
    status: faults.length
      ? "VIOLATED"
      : missing.length || rows.length !== names.length
        ? "INCONCLUSIVE"
        : "VERIFIED",
    rules,
    run,
    sha256: checksum(file),
    observations: rows.length,
    missing,
    faults,
  };
}
