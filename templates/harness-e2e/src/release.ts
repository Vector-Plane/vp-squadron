// Invoke only on a reviewed local checkout. No package install or target imports.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  lstatSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { parseArgs } from "node:util";
const { values: args } = parseArgs({
  options: {
    execute: { type: "boolean" },
    "run-id": { type: "string" },
    "cli-only": { type: "boolean" },
  },
});
if (!args.execute) {
  console.log(
    JSON.stringify({
      usage:
        "node src/release.ts --run-id release-local --execute [--cli-only]",
      target: "reviewed sibling vp-squadron",
      effects: [
        "Create candidate files in release/output",
        "Extract CLI in disposable scratch",
        "No operating system install or network",
      ],
    }),
  );
  process.exit(0);
}
const id = args["run-id"];
if (!id || !/^release-[a-z0-9-]{1,32}$/.test(id))
  throw Error("Invalid campaign id");
process.umask(0o077);
const root = resolve("../vp-squadron");
if (
  realpathSync(root) !== root ||
  process.platform !== "linux" ||
  process.arch !== "x64"
)
  throw Error("Run on Linux x64 with a reviewed sibling");
const target = resolve(root, "release/output", id);
if (existsSync(target)) throw Error("Use a fresh run id");
mkdirSync("evidence", { recursive: true });
if (!lstatSync("evidence").isDirectory())
  throw Error("Unsafe evidence directory");
const folder = resolve("evidence", id);
mkdirSync(folder);
const scratch = mkdtempSync("/tmp/squadron-pack-");
const safeEnv = {
  PATH: dirname(process.execPath) + ":/usr/bin:/bin",
  HOME: scratch,
  LANG: "C.UTF-8",
  CI: "true",
};
const start = new Date().toISOString();
const rows: unknown[] = [];
type Data = Record<string, unknown>;
function observe(
  scenario: string,
  expected: Data,
  cmd: string,
  params: string[],
  cwd = root,
) {
  const before = performance.now();
  const result = spawnSync(cmd, params, {
    cwd,
    env: safeEnv,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const output = result.stdout ?? "";
  let report: Data = {};
  try {
    report = JSON.parse(output);
  } catch {}
  const observed: Data = {
    exit: result.status,
    status: report?.status ?? null,
    reason:
      result.error?.name ??
      (result.stderr?.includes("MODULE_NOT_FOUND") ? "missing-module" : null),
  };
  if (params.includes("--version"))
    observed.version = /^\d+\.\d+\.\d+$/u.test(output.trim())
      ? output.trim()
      : null;
  if (cmd === "/usr/bin/dpkg-deb" && params[0] === "--field")
    observed.arch = output.trim();
  if (params.includes("--help")) observed.help = output.includes("squadron");
  rows.push({
    scenario,
    expected,
    observed,
    ms: Math.round(performance.now() - before),
  });
  return report;
}
const build = [
  "release/build.ts",
  "--candidate",
  id,
  ...(args["cli-only"] ? ["--cli-only"] : []),
];
function sample(scenario: string, expected: Data, observed: Data) {
  rows.push({ scenario, expected, observed });
}
try {
  observe("R01-preview", { exit: 0, status: "PLAN" }, process.execPath, build);
  sample("R02-no-write", { exists: false }, { exists: existsSync(target) });
  observe("R03-remote", { exit: 2, status: "BLOCKED" }, process.execPath, [
    ...build,
    "--publish",
  ]);
  observe("R04-build", { exit: 0, status: "CANDIDATE" }, process.execPath, [
    ...build,
    "--execute",
  ]);
  const sums = resolve(target, "SHA256SUMS");
  const anchor = existsSync(sums)
    ? createHash("sha256").update(readFileSync(sums)).digest("hex")
    : "";
  const verify = ["release/verify.ts", "--candidate", id, "--sha256"];
  observe("R05-digest-deny", { exit: 2, status: "BLOCKED" }, process.execPath, [
    ...verify,
    "0".repeat(64),
  ]);
  observe("R06-verify", { exit: 0, status: "MATCH" }, process.execPath, [
    ...verify,
    anchor,
  ]);
  observe(
    "R07-release-gate",
    { exit: 2, status: "BLOCKED" },
    process.execPath,
    [...verify, anchor, "--release"],
  );
  observe("R08-reuse", { exit: 2, status: "BLOCKED" }, process.execPath, [
    ...build,
    "--execute",
  ]);
  if (anchor) {
    const data = JSON.parse(
      readFileSync(resolve(target, "candidate.json"), "utf8"),
    );
    const sbom = JSON.parse(
      readFileSync(resolve(target, "sbom.cdx.json"), "utf8"),
    );
    sample(
      "R09-metadata",
      {
        status: "UNSIGNED",
        mirror: false,
        web: !args["cli-only"],
        format: "CycloneDX",
        packages: 12,
      },
      {
        status: data.signature,
        mirror: data.r2.enabled,
        web: data.workbench,
        format: sbom.bomFormat,
        packages: sbom.components.filter((c: Data) => c.group === "npm-runtime")
          .length,
        anchor,
      },
    );
    const version = "3.0.0";
    const deb = resolve(target, "squadron_" + version + "~dev1_amd64.deb");
    const portable = resolve(
      target,
      "squadron-" + version + "-linux-x64.tar.gz",
    );
    observe("R10-platform", { exit: 0, arch: "amd64" }, "/usr/bin/dpkg-deb", [
      "--field",
      deb,
      "Architecture",
    ]);
    observe("R11-deb-extract", { exit: 0 }, "/usr/bin/dpkg-deb", [
      "--extract",
      deb,
      scratch + "/deb",
    ]);
    observe("R12-portable-extract", { exit: 0 }, "/usr/bin/tar", [
      "--extract",
      "--gzip",
      "--no-same-owner",
      "--file",
      portable,
      "--directory",
      scratch,
    ]);
    for (const [key, binary] of [
      ["deb", "deb/usr/bin/squadron"],
      ["portable", "squadron/bin/squadron"],
    ] as const) {
      observe(
        "R13-version-" + key,
        { exit: 0, version },
        scratch + "/" + binary,
        ["--version"],
        scratch,
      );
      observe(
        "R14-help-" + key,
        { exit: 0, help: true },
        scratch + "/" + binary,
        ["--help"],
        scratch,
      );
      observe(
        "R15-doctor-" + key,
        { exit: 0 },
        scratch + "/" + binary,
        ["doctor", "--json"],
        scratch,
      );
    }
  } else sample("R09-artifacts", { created: true }, { created: false });
} finally {
  rmSync(scratch, { recursive: true });
  const report = {
    campaign: id,
    start,
    end: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    scratchRemoved: !existsSync(scratch),
    rows,
  };
  writeFileSync(
    resolve(folder, "release.json"),
    JSON.stringify(report, null, 2),
    { flag: "wx" },
  );
  console.log(JSON.stringify({ id, count: rows.length }));
}
