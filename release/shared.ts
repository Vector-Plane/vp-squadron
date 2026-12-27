// Source-side release tools. Only the existing local distribution validator reads npm bytes.
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, digest, safe } from "../dist/policies/files.js";
import { readBounded } from "../dist/distribution/archive.js";

export const base = dirname(fileURLToPath(import.meta.url));
export const root = dirname(base);
export const output = safe(base, "output");
export const policy = JSON.parse(
  readFileSync(safe(base, "policy.json"), "utf8"),
);
export const version: string = JSON.parse(
  readFileSync(safe(root, "package.json"), "utf8"),
).version;
export const names = {
  npm: "vectorplane-squadron-" + version + ".tgz",
  deb: "squadron_" + version + "~dev1_amd64.deb",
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
  check(
    policy.version === 1 &&
      policy.channel === "development" &&
      policy.signature === "UNSIGNED" &&
      policy.publish === false &&
      policy.r2?.enabled === false &&
      policy.r2.bucket === null &&
      policy.r2.credentials === null &&
      Array.isArray(policy.gates) &&
      policy.gates.length >= 7 &&
      policy.gates.every(
        (gate: unknown) =>
          typeof gate === "string" && /^[a-z-]{5,65}$/.test(gate),
      ),
    "Remote or signed release policy unavailable",
  );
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
  const result = JSON.parse(
    readBounded(safe(folder, names.manifest), 65536).toString(),
  );
  check(
    result.version === version &&
      result.policy === digest(readFileSync(safe(base, "policy.json"))) &&
      result.signature === "UNSIGNED" &&
      result.r2?.enabled === false &&
      result.release === "BLOCKED",
    "Incompatible policy or version",
  );
  return result;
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
  const { values } = parseArgs({
    options: {
      candidate: { type: "string" },
      execute: { type: "boolean" },
      workbench: { type: "boolean" },
      sha256: { type: "string" },
      release: { type: "boolean" },
    },
  });
  check(
    build
      ? !values.release && !values.sha256
      : !values.execute && !values.workbench,
    "Unsupported option",
  );
  return { ...values, folder: where(values.candidate) };
}
