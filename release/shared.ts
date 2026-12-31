// Source-side release tools. Only the existing local distribution validator reads npm bytes.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { check, digest, safe } from "../dist/policies/files.js";
import { archive, readBounded } from "../dist/distribution/archive.js";
import { checkContents } from "./content.ts";
import { Refusal, policyState } from "./authority.ts";

export const base = dirname(fileURLToPath(import.meta.url));
export const root = dirname(base);
export const output = safe(base, "output");
export const policy = JSON.parse(
  readFileSync(safe(base, "policy.json"), "utf8"),
);
export const version: string = JSON.parse(
  readFileSync(safe(root, "package.json"), "utf8"),
).version;
const refused = (() => {
  try {
    return { state: policyState(policy), reason: null };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { state: "CLOSED" as const, reason: error.message };
  }
})();
// The labels a candidate carries. Only an open policy drops the development
// ones, and even then nothing is authorized without a signed record.
export const label =
  refused.state === "OPEN"
    ? {
        kind: "ReleaseCandidate",
        channel: "release",
        signature: "ATTESTATION_REQUIRED",
        release: "RECORD_REQUIRED",
        suffix: "",
      }
    : {
        kind: "DevelopmentCandidate",
        channel: "development",
        signature: "UNSIGNED",
        release: "BLOCKED",
        suffix: "~dev1",
      };
export const names = {
  npm: "vectorplane-squadron-" + version + ".tgz",
  deb: "squadron_" + version + label.suffix + "_amd64.deb",
  portable: "squadron-" + version + "-linux-x64.tar.gz",
  notices: "THIRD-PARTY-NOTICES.txt",
  license: "LICENSE.md",
  sbom: "sbom.cdx.json",
  manifest: "candidate.json",
};
export const members = Object.values(names).sort();

export function where(name: string | undefined) {
  check(
    process.platform === "linux" &&
      process.arch === "x64" &&
      process.getuid?.() !== 0,
    "Use an unprivileged Linux x64 build host",
  );
  check(
    /^3\.\d+\.\d+$/.test(version) &&
      process.versions.node.startsWith("24.") &&
      Number(process.versions.node.split(".")[1]) >= 14,
    "Use Squadron v3 and Node 24.14 through 24.x",
  );
  check(!refused.reason, refused.reason ?? "");
  check(
    name && /^[a-z][a-z0-9-]{0,47}$/.test(name),
    "Provide --candidate with a new lowercase local identifier",
  );
  if (existsSync(output)) privateDirectory(output);
  return safe(output, name);
}
export function privateDirectory(folder: string) {
  const st = lstatSync(folder);
  check(
    st.isDirectory() &&
      st.uid === process.getuid?.() &&
      (st.mode & 0o077) === 0,
    "Expected private owner-only candidate directory",
  );
}
export function checksums(folder: string) {
  return members
    .map(
      (key) =>
        digest(readBounded(safe(folder, key), 24 * 1024 * 1024)) +
        "  " +
        key +
        "\n",
    )
    .join("");
}
export function verify(folder: string, anchor: string | undefined) {
  check(
    anchor && /^[a-f0-9]{64}$/.test(anchor),
    "Supply the reviewed --sha256 of SHA256SUMS",
  );
  privateDirectory(folder);
  check(
    JSON.stringify(readdirSync(folder).sort()) ===
      JSON.stringify([...members, "SHA256SUMS"].sort()),
    "Unexpected candidate inventory",
  );
  const list = readBounded(safe(folder, "SHA256SUMS"), 4096);
  check(digest(list) === anchor, "Unexpected checksum file digest");
  check(list.toString() === checksums(folder), "Candidate changed");
  const manifest = readBounded(safe(folder, names.manifest), 65536);
  check(
    list
      .toString()
      .split("\n")
      .includes(digest(manifest) + "  " + names.manifest),
    "Candidate manifest changed",
  );
  const result = JSON.parse(manifest.toString());
  check(
    result.version === version &&
      result.policy === digest(readFileSync(safe(base, "policy.json"))) &&
      result.kind === label.kind &&
      result.channel === label.channel &&
      result.signature === label.signature &&
      result.r2?.enabled === false &&
      result.release === label.release,
    "Incompatible policy or version",
  );
  return result;
}

// Source-side readers must agree on the exact archive they inspect.
export function inspectCandidate(folder: string, anchor: string | undefined) {
  const meta = verify(folder, anchor);
  const list = readBounded(safe(folder, "SHA256SUMS"), 4096);
  check(digest(list) === anchor, "Checksum list changed");
  const artifacts = members.map((name, i) => {
    const line = list.toString().split("\n")[i];
    check(line?.slice(64) === "  " + name, "Unexpected checksum entry");
    return { name, sha256: line.slice(0, 64) };
  });
  const { files, release } = archive(
    folder,
    names.npm,
    artifacts.find((item) => item.name === names.npm)!.sha256,
  );
  checkContents(files);
  check(
    release.version === version && isDeepStrictEqual(release, meta.npm),
    "Unexpected npm archive identity",
  );
  return {
    meta,
    artifacts,
    workbench: files.has("apps/workbench/out/index.html"),
  };
}
export function command(action: () => unknown) {
  try {
    process.umask(0o077);
    console.log(JSON.stringify(action(), null, 2));
  } catch (error) {
    const message =
      error instanceof Error &&
      !("code" in error) &&
      /^[\w .,:_-]{1,160}$/.test(error.message)
        ? error.message
        : "Check arguments, build dependencies and local paths";
    console.error(JSON.stringify({ reason: message }));
    console.log(JSON.stringify({ status: "BLOCKED", reason: message }));
    process.exitCode = 2;
  }
}

export function parameters(build: boolean) {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      candidate: { type: "string" },
      execute: { type: "boolean" },
      // The default since the Workbench is the only local page. Still accepted.
      workbench: { type: "boolean" },
      "cli-only": { type: "boolean" },
      sha256: { type: "string" },
      release: { type: "boolean" },
    },
  });
  check(
    tokens.length === Object.keys(values).length &&
      tokens.every((token) => token.kind === "option"),
    "Supply each option exactly once",
  );
  check(
    build
      ? !values.release && !values.sha256
      : !values.execute && !values.workbench && !values["cli-only"],
    "Unsupported option",
  );
  check(
    !(values.workbench && values["cli-only"]),
    "Choose --workbench or --cli-only",
  );
  return { ...values, folder: where(values.candidate) };
}

function lockDigest(name: string) {
  return digest(readBounded(safe(root, name), 16 * 1024 * 1024));
}

// Qualification and IDE planning are anchored to the same local build inputs.
export function inspectDevelopmentBuild(
  folder: string,
  anchor: string | undefined,
) {
  check(refused.state === "CLOSED", "Expected the development policy");
  const result = inspectCandidate(folder, anchor);
  const { meta, workbench } = result;
  const target = process.platform + "-" + process.arch;
  check(
    meta.apiVersion === "squadron/v3" &&
      meta.kind === "DevelopmentCandidate" &&
      meta.target === target &&
      meta.channel === policy.channel &&
      meta.workbench === workbench &&
      isDeepStrictEqual(meta.r2, policy.r2) &&
      isDeepStrictEqual(meta.gates, policy.gates) &&
      new Set(policy.gates).size === policy.gates.length,
    "Unexpected candidate scope or release gates",
  );
  const source = meta.source;
  check(
    source?.treeSha256 === meta.npm.tree &&
      (source.revision === null ||
        (typeof source.revision === "string" &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.revision))) &&
      (source.clean === false || source.clean === null) &&
      source.lockSha256 === lockDigest("package-lock.json") &&
      source.workbenchLockSha256 ===
        (workbench ? lockDigest("apps/workbench/package-lock.json") : null),
    "Stale locks or inconsistent candidate source",
  );
  return result;
}
