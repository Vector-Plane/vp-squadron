// S16. Compare reviewed local bytes only. Never load a package or contact a host.
import { existsSync, readdirSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";
import semver from "semver";
import { parseDocument } from "yaml";
import { readBounded } from "../dist/distribution/archive.js";
import { check, digest, safe } from "../dist/policies/files.js";
import {
  command,
  inspectDevelopmentBuild,
  output,
  policy,
  privateDirectory,
  root,
  version,
  where,
} from "./shared.ts";

const targets = [
  { host: "vscode", path: "extensions/vscode", route: "VSCODE_MARKETPLACE" },
  {
    host: "cursor",
    path: "extensions/cursor",
    route: "VENDOR_REVIEW_REQUIRED",
  },
  {
    host: "antigravity",
    path: "agent-plugins/antigravity",
    route: "PARTNER_REVIEW_REQUIRED",
  },
] as const;
type Target = (typeof targets)[number];
type Data = Record<string, unknown>;
const sha = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const validVersion = (s: unknown): s is string =>
  typeof s === "string" && semver.valid(s) === s;
function object(v: unknown, keys?: string[]): Data {
  check(
    v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (!keys || isDeepStrictEqual(Object.keys(v).sort(), keys.sort())),
    "Invalid IDE metadata fields",
  );
  return v as Data;
}

function checkStructure(value: unknown, depth = 0) {
  check(depth <= 32, "IDE metadata too deep");
  if (typeof value === "number")
    check(Number.isFinite(value), "Invalid number");
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    check(
      !/^(?:__proto__|constructor|prototype)$/i.test(key),
      "Unsafe metadata key",
    );
    checkStructure(item, depth + 1);
  }
}

function metadata(path: string, anchor?: string) {
  const bytes = readBounded(path, 128 * 1024);
  const hash = digest(bytes);
  check(anchor === undefined || anchor === hash, "Unbound IDE inputs");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  // Restrict inputs to JSON. Reject duplicate keys before trusting parsed fields.
  const data = object(JSON.parse(text));
  checkStructure(data);
  const doc = parseDocument(text, {
    uniqueKeys: true,
    resolveKnownTags: false,
    stringKeys: true,
    prettyErrors: false,
  });
  check(
    !doc.errors.length &&
      !doc.warnings.length &&
      isDeepStrictEqual(data, doc.toJS({ maxAliasCount: 0 })),
    "Invalid or ambiguous IDE metadata",
  );
  return { data, hash };
}

function inventory() {
  for (const dir of ["extensions", "agent-plugins"]) {
    const path = safe(root, dir);
    if (!existsSync(path)) continue;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      check(
        entry.isDirectory() &&
          targets.some((t) => t.path === dir + "/" + entry.name),
        "Unmapped integration requires review",
      );
    }
  }
}

function manifest(target: Target) {
  const plugin = target.host === "antigravity";
  const paths = (
    plugin
      ? ["plugin.json", ".antigravity-plugin/plugin.json"]
      : ["package.json"]
  )
    .map((name) => safe(root, target.path + "/" + name))
    .filter((p) => existsSync(p));
  check(paths.length <= 1, "Ambiguous integration manifest");
  if (!paths[0]) return null;
  const { data, hash } = metadata(paths[0]);
  const name = (s: unknown): s is string =>
    typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(s);
  check(
    name(data.name) && validVersion(data.version),
    "Invalid integration identity",
  );
  let engineRange = null;
  if (!plugin) {
    const engine = object(data.engines).vscode;
    check(
      name(data.publisher) && typeof engine === "string" && engine.length < 128,
      "Invalid editor manifest",
    );
    engineRange = semver.validRange(engine);
    check(engineRange && engineRange !== "*", "Unsupported engine range");
  }
  const id = plugin ? data.name : data.publisher + "." + data.name;
  return {
    identitySha256: digest(target.host + ":" + id),
    engineRange,
    version: data.version,
    manifestSha256: hash,
  };
}

function comparison(
  folder: string,
  candidateSha256: string,
  anchor: string | undefined,
) {
  if (anchor === undefined) return {};
  check(sha(anchor), "Invalid IDE input digest");
  privateDirectory(folder);
  const { data } = metadata(safe(folder, "inputs.json"), anchor);
  object(data, ["version", "candidateSha256", "packages"]);
  check(
    data.version === 1 && data.candidateSha256 === candidateSha256,
    "Unbound IDE inputs",
  );
  const packages = object(data.packages);
  const hosts = Object.keys(packages);
  check(
    hosts.length > 0 &&
      hosts.every((host) => targets.some((t) => t.host === host)) &&
      isDeepStrictEqual(
        readdirSync(folder).sort(),
        ["inputs.json", ...hosts.map((h) => h + ".bin")].sort(),
      ),
    "Unknown IDE package or unexpected inventory",
  );
  return packages;
}

function compare(target: Target, folder: string, packages: Data) {
  const current = manifest(target);
  if (!Object.hasOwn(packages, target.host)) {
    return {
      ...current,
      impact: current ? "ARTIFACT_REQUIRED" : "MISSING_MANIFEST",
    };
  }
  const row = object(packages[target.host], [
    "manifestSha256",
    "artifactSha256",
    "previous",
  ]);
  check(
    current && current.manifestSha256 === row.manifestSha256,
    "Manifest mismatch",
  );
  const bytes = readBounded(
    safe(folder, target.host + ".bin"),
    24 * 1024 * 1024,
  );
  const artifactSha256 = digest(bytes);
  check(
    bytes.length && artifactSha256 === row.artifactSha256,
    "IDE artifact mismatch",
  );
  const observed = { ...current, artifactSha256 };
  if (row.previous === null) return { ...observed, impact: "NEW_PACKAGE" };
  const previous = object(row.previous, [
    "identitySha256",
    "manifestSha256",
    "artifactSha256",
    "version",
  ]);
  check(
    previous.identitySha256 === current.identitySha256 &&
      validVersion(previous.version) &&
      sha(previous.artifactSha256) &&
      sha(previous.manifestSha256),
    "Invalid previous package reference",
  );
  const same = previous.artifactSha256 === artifactSha256;
  const sameManifest = current.manifestSha256 === previous.manifestSha256;
  let impact: string;
  if (previous.version === current.version) {
    impact = same && sameManifest ? "SAME_BYTES" : "VERSION_COLLISION";
  } else if (semver.lt(current.version, previous.version)) {
    impact = "DOWNGRADE";
  } else {
    impact = same || sameManifest ? "INCONSISTENT_VERSION" : "CHANGED";
  }
  return { ...observed, previousVersion: previous.version, impact };
}

command(() => {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      candidate: { type: "string" },
      sha256: { type: "string" },
      "inputs-sha256": { type: "string" },
    },
  });
  check(
    tokens.length === Object.keys(values).length &&
      tokens.every((t) => t.kind === "option") &&
      sha(values.sha256),
    "Supply candidate and reviewed digest once",
  );
  const { meta } = inspectDevelopmentBuild(
    where(values.candidate),
    values.sha256,
  );
  inventory();
  const folder = safe(output, "ide-" + values.candidate);
  const packages = comparison(folder, values.sha256, values["inputs-sha256"]);
  return {
    apiVersion: "squadron/v3",
    kind: "IdeImpactPlan",
    status: "OBSERVED",
    mode: "DRY_RUN",
    candidateSha256: values.sha256,
    inputsSha256: values["inputs-sha256"] ?? null,
    version,
    sourceRevision: meta.source.revision,
    signature: meta.signature,
    coreTreeSha256: meta.npm.tree,
    policySha256: meta.policy,
    channel: policy.channel,
    sourceFreshness: "UNKNOWN",
    release: "BLOCKED",
    destinations: targets.map((target) => ({
      host: target.host,
      route: target.route,
      ...compare(target, folder, packages),
      compatibility: "NOT_EXECUTED",
      publication: "BLOCKED",
      listing: "UNKNOWN",
    })),
  };
});
