import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  writeFileSync,
  readFileSync,
  chmodSync,
  rmSync,
  statfsSync,
  renameSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { archive } from "../dist/distribution/archive.js";
import { check, digest, safe } from "../dist/policies/files.js";
import {
  base,
  root,
  version,
  policy,
  command,
  names,
  output,
  checksums,
  verify,
  parameters,
  members,
  label,
} from "./shared.ts";
import { inventory } from "./inventory.ts";
import { checkContents, stageInputs } from "./content.ts";

// Stable epoch for development artifacts. This value is not a source date.
const epoch = "946684800";
const bin = dirname(process.execPath);
const npm = join(bin, "npm");
const dpkg = "/usr/bin/dpkg-deb",
  tar = "/usr/bin/tar";

function put(file: string, data: Buffer | string, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  writeFileSync(file, data, { flag: "wx", mode, flush: true });
  chmodSync(file, mode);
}
function installTree(prefix: string, files: Map<string, Buffer>) {
  const lib = join(prefix, "lib/squadron");
  for (const [name, value] of files)
    put(join(lib, name), value, name === "dist/cli/index.js" ? 0o755 : 0o644);
  put(
    join(prefix, "bin/squadron"),
    '#!/usr/bin/env node\nimport("../lib/squadron/dist/cli/index.js");\n',
    0o755,
  );
}
function assemble(
  folder: string,
  scratch: string,
  stage: string,
  web: boolean,
) {
  const call = (exe: string, argv: string[], optional = false, cwd = root) => {
    const result = spawnSync(exe, argv, {
      cwd,
      timeout: 90000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "utf8",
      env: {
        PATH: bin + ":/usr/bin:/bin",
        HOME: scratch,
        LANG: "C.UTF-8",
        TZ: "UTC",
        SOURCE_DATE_EPOCH: epoch,
        npm_config_userconfig: "/dev/null",
        npm_config_globalconfig: join(scratch, "global.npmrc"),
        npm_config_audit: "false",
        npm_config_fund: "false",
        npm_config_update_notifier: "false",
      },
    });
    if (result.status !== 0 && optional) return "";
    check(
      result.status === 0,
      "Local packaging tool failed: " + exe.split("/").at(-1),
    );
    return result.stdout.trim();
  };
  const git = (args: string[]) =>
    call("/usr/bin/git", ["--no-optional-locks", ...args], true);
  const revision = git(["rev-parse", "--verify", "HEAD"]) || null;
  check(
    !revision || /^[a-f0-9]{40,64}$/.test(revision),
    "Invalid source revision",
  );
  const npmVersion = call(npm, ["--version"]);
  check(npmVersion.startsWith("11."), "Select reviewed npm 11");
  const input = stageInputs(root, scratch, web);
  call(
    npm,
    [
      "pack",
      "--offline",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      stage,
      "--cache",
      join(scratch, "cache"),
    ],
    false,
    input,
  );
  const packed = join(stage, names.npm);
  const { files, release } = archive(
    stage,
    names.npm,
    digest(readFileSync(packed)),
  );
  checkContents(files);
  const hasWeb = files.has("apps/workbench/out/index.html");
  check(
    hasWeb === web && (!web || files.has("apps/workbench/NOTICES.md")),
    "Workbench scope mismatch. Review the UI output and notices",
  );
  check(
    ![...files.keys()].some(
      (k) =>
        k.startsWith("apps/workbench/out/") && (!web || k.endsWith(".map")),
    ),
    "Unexpected Workbench content",
  );
  const inv = inventory(files, web);
  const json = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
  put(join(stage, names.sbom), json(inv.sbom));
  put(join(stage, names.license), files.get(names.license)!);
  put(join(stage, names.notices), inv.notices);
  const native = new Map(files);
  for (const key of [names.sbom, names.notices]) {
    check(!native.has(key), "Reserved package path");
    native.set(key, readFileSync(join(stage, key)));
  }
  // The two roots are private. Normalize directory modes only in the package trees.
  process.umask(0o022);
  installTree(join(scratch, "squadron"), native);
  call(tar, [
    "--format=ustar",
    "--sort=name",
    "--mtime=@" + epoch,
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    "--gzip",
    "--create",
    "--file",
    join(stage, names.portable),
    "--directory",
    scratch,
    "squadron",
  ]);
  const debroot = join(scratch, "deb");
  installTree(join(debroot, "usr"), native);
  put(
    join(debroot, "DEBIAN/control"),
    [
      "Package: squadron",
      "Version: " + version + label.suffix,
      "Architecture: amd64",
      "Section: devel",
      "Priority: optional",
      "Maintainer: Vectorplane <contact@vectorplane.ai>",
      "Depends: nodejs (>= 24.14.0), nodejs (<< 25)",
      "Homepage: https://vectorplane.ai",
      "Description: VectorPlane Squadron local engineering coordinator",
      label.suffix
        ? " Unsigned development candidate. Requires a compatible external Node.js runtime."
        : " Requires a compatible external Node.js runtime.",
      "",
    ].join("\n"),
  );
  put(
    join(debroot, "usr/share/doc/squadron/copyright"),
    files.get(names.license)!.toString() + "\n" + inv.notices,
  );
  call(dpkg, [
    "--root-owner-group",
    "-Zgzip",
    "-z6",
    "--build",
    debroot,
    join(stage, names.deb),
  ]);
  process.umask(0o077);
  const source = {
    revision,
    clean: revision ? null : false,
    treeSha256: release.tree,
    lockSha256: inv.lockSha256,
    workbenchLockSha256: inv.workbenchLockSha256,
  };
  const candidate = {
    apiVersion: "squadron/v3",
    kind: label.kind,
    version,
    workbench: web,
    source,
    npm: release,
    target: "linux-x64",
    engine: "Node 24.14 through 24.x, external",
    channel: label.channel,
    tools: {
      node: process.version,
      npm: npmVersion,
      tar: call(tar, ["--version"]).split("\n")[0],
      deb: call(dpkg, ["--version"]).split("\n")[0],
    },
    policy: digest(readFileSync(safe(base, "policy.json"))),
    signature: label.signature,
    release: label.release,
    gates: policy.gates,
    r2: { enabled: false, bucket: null, credentials: null },
  };
  put(join(stage, names.manifest), json(candidate));
  const sums = checksums(stage);
  put(join(stage, "SHA256SUMS"), sums);
  const sha256 = digest(sums);
  verify(stage, sha256);
  // Exclusive destination creation is the concurrency fence. The digest list lands last.
  mkdirSync(folder, { mode: 0o700 });
  for (const member of [...members, "SHA256SUMS"])
    renameSync(join(stage, member), join(folder, member));
  verify(folder, sha256);
  return {
    status: "CANDIDATE",
    sha256,
    version,
    workbench: web,
    signature: label.signature,
    release: label.release,
    files: [...members, "SHA256SUMS"],
  };
}

command(() => {
  const opts = parameters(true);
  check(
    !existsSync(opts.folder),
    "Candidate already exists. Choose a fresh identifier",
  );
  check(
    !existsSync(join(root, ".npmrc")),
    "Review project npm configuration before building",
  );
  const web = !opts["cli-only"];
  if (web) {
    check(
      existsSync(safe(root, "apps/workbench/out/index.html")),
      "The Workbench is not built. Run npm run build:ui, or pass --cli-only for a package without a local page",
    );
    check(
      existsSync(safe(root, "apps/workbench/NOTICES.md")),
      "Missing Workbench notices",
    );
  }
  if (!opts.execute)
    return {
      status: "PLAN",
      workbench: web,
      location: "release/output/" + opts.candidate,
      files: [...members, "SHA256SUMS"],
      effects: ["Private build and scratch files"],
      network: false,
      install: false,
      release: label.release,
    };
  for (const dir of [base, "/tmp"]) {
    const info = statfsSync(dir);
    check(
      info.bavail * info.bsize >= 256 * 1024 * 1024,
      "Provide 256 MiB of free build space",
    );
  }
  mkdirSync(output, { mode: 0o700, recursive: true });
  const scratch = mkdtempSync("/tmp/squadron-build-"),
    stage = mkdtempSync(join(output, ".stage-"));
  try {
    return assemble(opts.folder, scratch, stage, web);
  } finally {
    // Only clean private paths freshly allocated for this invocation.
    rmSync(scratch, { recursive: true, force: true });
    rmSync(stage, { recursive: true, force: true });
  }
});
