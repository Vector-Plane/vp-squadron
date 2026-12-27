// Compare one operator-supplied inventory against local bytes. No remote adapter.
import { readSync } from "node:fs";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import { check, digest, safe } from "../dist/policies/files.js";
import { readBounded } from "../dist/distribution/archive.js";
import { base, command, inspectCandidate, names, where } from "./shared.ts";

const limit = 16384;
const allowed = [
  names.license,
  names.notices,
  names.sbom,
  "SHA256SUMS",
  names.portable,
  names.deb,
  names.npm,
];
const expectedPolicy = {
  apiVersion: "squadron/v3",
  kind: "MirrorPolicy",
  mode: "OFFLINE_PREVIEW",
  provider: "R2",
  network: false,
  publication: "BLOCKED",
  allowlist: allowed,
};
function parse(bytes: Buffer): unknown {
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const doc = parseDocument(source, {
      uniqueKeys: true,
      stringKeys: true,
      prettyErrors: false,
      resolveKnownTags: false,
    });
    if (doc.errors.length || doc.warnings.length) throw Error();
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw Error("Malformed or unsafe mirror YAML");
  }
}
function stdin() {
  check(!process.stdin.isTTY, "Redirect a bounded mirror inventory into stdin");
  const bytes = Buffer.alloc(limit + 1);
  let n = 0;
  while (n <= limit) {
    const got = readSync(0, bytes, n, bytes.length - n, null);
    if (!got) break;
    n += got;
  }
  check(n > 0 && n <= limit, "Expected 1 to 16384 bytes of mirror inventory");
  return bytes.subarray(0, n);
}
function exact(
  value: unknown,
  fields: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    isDeepStrictEqual(Object.keys(value).sort(), fields.sort())
  );
}
function inventory(value: unknown, anchor: string) {
  check(
    exact(value, ["apiVersion", "kind", "candidateSha256", "objects"]) &&
      value.apiVersion === "squadron/v3" &&
      value.kind === "MirrorInventory" &&
      value.candidateSha256 === anchor &&
      Array.isArray(value.objects) &&
      value.objects.length <= allowed.length,
    "Invalid mirror inventory or candidate binding",
  );
  const rows = new Map<string, { size: number; sha256: string }>();
  for (const row of value.objects) {
    check(
      exact(row, ["key", "size", "sha256"]) &&
        typeof row.key === "string" &&
        allowed.includes(row.key) &&
        !rows.has(row.key) &&
        typeof row.size === "number" &&
        Number.isSafeInteger(row.size) &&
        row.size >= 0 &&
        typeof row.sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(row.sha256),
      "Unexpected mirror object, duplicate key, size or digest",
    );
    rows.set(row.key, { size: row.size, sha256: row.sha256 });
  }
  return rows;
}
command(() => {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      candidate: { type: "string" },
      sha256: { type: "string" },
      inventory: { type: "string" },
    },
  });
  check(
    tokens.length === 3 && tokens.every((token) => token.kind === "option"),
    "Supply each option exactly once",
  );
  const folder = where(values.candidate);
  const anchor = values.sha256;
  check(
    anchor && /^[a-f0-9]{64}$/.test(anchor) && values.inventory === "-",
    "Provide --candidate NAME --sha256 REVIEWED_DIGEST --inventory -",
  );
  const rule = readBounded(safe(base, "mirror-policy.yaml"), limit);
  check(
    isDeepStrictEqual(parse(rule), expectedPolicy),
    "Unexpected mirror policy. Review the pinned allowlist",
  );
  const input = stdin();
  const remote = inventory(parse(input), anchor);
  const { meta } = inspectCandidate(folder, anchor);
  const checksums = readBounded(safe(folder, "SHA256SUMS"), 4096);
  check(digest(checksums) === anchor, "Checksum list changed");
  const entries = new Set(checksums.toString().split("\n"));
  const objects = allowed.map((key) => {
    const bytes =
      key === "SHA256SUMS"
        ? checksums
        : readBounded(safe(folder, key), 24 * 1024 * 1024);
    const size = bytes.length,
      sha256 = digest(bytes);
    check(
      key === "SHA256SUMS" || entries.has(sha256 + "  " + key),
      "Local object changed during preview",
    );
    const observed = remote.get(key);
    const mismatches = observed
      ? [
          ...(observed.size === size ? [] : ["size"]),
          ...(observed.sha256 === sha256 ? [] : ["sha256"]),
        ]
      : [];
    return {
      key,
      size,
      sha256,
      state: !observed ? "MISSING" : mismatches.length ? "CONFLICT" : "MATCH",
      mismatches,
    };
  });
  const missing = objects.filter((o) => o.state === "MISSING");
  const sum = (rows: typeof objects) =>
    rows.reduce((total, o) => total + o.size, 0);
  return {
    apiVersion: "squadron/v3",
    kind: "MirrorPreview",
    status: "PREVIEW",
    publication: "BLOCKED",
    signature: meta.signature,
    reasons: [
      "UNSIGNED",
      "R2_DISABLED",
      "NO_APPROVED_PUBLICATION",
      "NO_CREDENTIAL_BINDING",
      "OFFLINE_INVENTORY_ONLY",
    ],
    candidateSha256: anchor,
    policySha256: digest(rule),
    inventorySha256: digest(input),
    freshness: "UNKNOWN",
    actual: { requests: 0, uploadedBytes: 0 },
    estimate: {
      totalBytes: sum(objects),
      missing: missing.length,
      conflicts: objects.filter((o) => o.state === "CONFLICT").length,
      puts: missing.length,
      putBytes: sum(missing),
      overwrites: 0,
      deletes: 0,
    },
    objects,
  };
});
