import * as fs from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { lazySchema } from "../policies/schema.js";
import semver from "semver";
import { Journal, readJournalSnapshot } from "../storage/journal.js";
import { type Data } from "../domain/record.js";
import {
  outsideProjects,
  safe,
  check,
  digest,
  pkg,
} from "../policies/files.js";
import { archive, readBounded, tree, limit, type Release } from "./archive.js";

type Reference = Release | null;
interface State {
  version: 1;
  status: "READY" | "INACTIVE" | "APPLYING";
  generation: number;
  active: Reference;
  previous: Reference;
  pending: { action: string; planId: string; target: Reference } | null;
  steps: string[];
}
const schema = lazySchema<State>(
  JSON.parse(
    fs.readFileSync(safe(pkg, "schemas/distribution.schema.json"), "utf8"),
  ),
);
const recordPath = "installation/distribution.yaml";
const launcher = "bin/squadron";
const empty: State = {
  version: 1,
  status: "INACTIVE",
  generation: 0,
  active: null,
  previous: null,
  pending: null,
  steps: ["No managed release"],
};
function readState(folder: string): State {
  const dbFile = safe(folder, ".squadron/state.sqlite");
  if (!fs.existsSync(dbFile)) {
    check(
      !fs.existsSync(folder) || !fs.readdirSync(folder).length,
      "Unknown distribution directory. Preserve it for inspection",
    );
    return empty;
  }
  const { records, seq } = readJournalSnapshot(folder, "distribution");
  const record = records.get(recordPath);
  check(
    !seq ||
      (records.size === 1 &&
        record?.metadata.id === "managed-distribution" &&
        record.kind === "Operation"),
    "Unknown distribution journal",
  );
  const state = record?.spec ?? empty;
  check(
    schema(state),
    "Invalid installation ledger. Preserve state and inspect journal.",
  );
  return state;
}

function validateHome(home: string) {
  check(
    isAbsolute(home) &&
      resolve(home) === home &&
      home !== "/" &&
      !/[\p{Cc}\p{Cf}]/u.test(home),
    "Expected a private user data path",
  );
  const dir = safe("/", home + "/distribution");
  for (const p of [home, dir]) {
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    check(
      !s ||
        (s.isDirectory() &&
          s.uid === process.getuid?.() &&
          (s.mode & 0o077) === 0),
      "Use owner-only user data and distribution directories",
    );
  }
  return dir;
}
function free(folder: string) {
  let existing = folder;
  while (!fs.existsSync(existing)) existing = dirname(existing);
  const info = fs.statfsSync(existing, { bigint: true });
  return Number(info.bavail * info.bsize);
}
const label = (r: Reference) =>
  r ? r.version + " (" + r.sha256.slice(0, 12) + ")" : "no managed release";
const launch = (r: Reference) =>
  r
    ? '#!/usr/bin/env node\nimport("../releases/' +
      r.sha256 +
      '/dist/cli/index.js");\n'
    : null;
function readLauncher(dir: string) {
  const path = safe(dir, launcher);
  if (!fs.existsSync(path)) return null;
  const s = fs.statSync(path);
  check(
    (s.mode & 0o777) === 0o700 && s.uid === process.getuid?.(),
    "Launcher mode or ownership changed",
  );
  return readBounded(path, 1024).toString();
}
function verifyTree(dir: string, release: Release) {
  const root = safe(dir, "releases/" + release.sha256);
  const files = new Map<string, Buffer>();
  let bytes = 0,
    entries = 0;
  function walk(prefix: string, depth: number) {
    check(depth <= 20, "Over-nested release");
    for (const item of fs.readdirSync(safe(root, prefix), {
      withFileTypes: true,
    })) {
      check(++entries <= 8192, "Oversized release tree");
      const name = prefix + item.name;
      const file = safe(root, name);
      if (item.isDirectory()) walk(name + "/", depth + 1);
      else {
        check(item.isFile(), "Unsupported release entry");
        const b = readBounded(file, limit - bytes);
        bytes += b.length;
        files.set(name, b);
      }
    }
  }
  walk("", 0);
  check(
    files.size === release.files &&
      bytes === release.bytes &&
      tree(files) === release.tree,
    "Managed release tree changed. Preserve it for review",
  );
}
function stage(
  dir: string,
  release: Release,
  files: Map<string, Buffer>,
  resume: boolean,
) {
  const root = safe(dir, "releases/" + release.sha256);
  if (fs.existsSync(root) && !resume) {
    verifyTree(dir, release);
    return;
  }
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const [name, bytes] of files) {
    const path = safe(root, name);
    if (fs.existsSync(path)) {
      check(
        resume && bytes.equals(readBounded(path, bytes.length)),
        "Partial update conflict. Inspect staging data before continuing",
      );
      continue;
    }
    fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path, bytes, { mode: 0o600, flag: "wx", flush: true });
  }
  verifyTree(dir, release);
}

function replaceLauncher(
  dir: string,
  before: string | null,
  after: string | null,
) {
  const file = safe(dir, launcher);
  check(readLauncher(dir) === before, "Launcher changed. Refusing replacement");
  if (after === null) {
    if (before !== null) fs.unlinkSync(file);
    return;
  }
  fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = safe(dir, launcher + "-" + randomUUID());
  fs.writeFileSync(tmp, after, { mode: 0o700, flag: "wx", flush: true });
  check(readLauncher(dir) === before, "Launcher changed before activation");
  fs.renameSync(tmp, file);
}
async function authorize(command: string, planId: string, notice: string) {
  check(
    process.stdin.isTTY && process.stderr.isTTY && !process.env.CI,
    "Approval requires a local interactive operator outside CI",
  );
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: false,
  });
  const phrase = command + " " + planId.slice(0, 12);
  try {
    const reply = await rl.question(
      notice +
        "Verify the digest and publisher independently. Close active work first. Type " +
        phrase +
        " to change the managed launcher, or press Enter to cancel.\n> ",
      { signal: AbortSignal.timeout(90000) },
    );
    check(reply === phrase, "Cancelled without changing the distribution");
  } finally {
    rl.close();
  }
}

export async function distribution(
  command: string,
  o: Data,
  root: string,
  home: string,
) {
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    !semver.satisfies(process.version, ">=24.14 <25")
  )
    return {
      status: "BLOCKED",
      reason:
        "Only Linux x64 with Node 24.14 or later in the 24.x line is supported by this local installer",
    };
  const retained = (r: Release) =>
    safe(home, "distribution/releases/" + r.sha256);
  const verifying = command === "distribution verify";
  const candidate =
    verifying || command === "install" || (command === "update" && o.file)
      ? archive(root, o.file, o.sha256)
      : undefined;
  const info = {
    signature: "NOT_VERIFIED",
    origin: "operator-reviewed local npm package",
    network: "none",
    scope: "per-user Linux x64",
    node: process.version,
  };
  if (verifying)
    return {
      ...info,
      status: "VERIFIED",
      release: candidate!.release,
      scope: "SHA-256, package structure and declared compatibility only",
    };
  const dir = validateHome(home);
  const state = readState(dir);
  const before = launch(state.active);
  const actual = readLauncher(dir);
  check(
    actual === before ||
      (state.pending && actual === launch(state.pending.target)),
    "Unknown or changed launcher. Preserve it and inspect the local installation",
  );
  if (state.active) verifyTree(dir, state.active);
  if (command === "distribution inspect")
    return {
      ...info,
      ...state,
      launcher: actual ? "PRESENT" : "ABSENT",
      root: "user-data/distribution",
    };
  check(
    ["install", "update", "rollback", "uninstall"].includes(command),
    "Unknown distribution action",
  );
  if (command === "update" && !candidate)
    return {
      ...info,
      status: "BLOCKED",
      current: state.active,
      reason:
        "No automatic release channel. Specify a reviewed local --file and --sha256.",
    };
  const target =
    candidate?.release ?? (command === "rollback" ? state.previous : null);
  if (command === "install")
    check(!state.active, "A release is installed. Use update.");
  if (command === "update" || command === "uninstall")
    check(state.active, "No active managed release");
  if (command === "update")
    check(
      !semver.lt(target!.version, state.active!.version),
      "Use rollback for a prior release",
    );
  if (command === "rollback") {
    check(
      state.active &&
        state.previous &&
        state.active.schema === state.previous.schema,
      "No previous compatible release",
    );
    verifyTree(dir, state.previous);
  }
  if (target && state.active)
    check(
      state.active.schema === target.schema,
      "Journal migration requires a separate approved plan",
    );
  const common = {
    version: 1,
    command,
    target,
    prior: state.active,
    generation: state.generation,
    scopeDigest: digest(dir),
    launcher: "user-data/distribution/" + launcher,
    adapter: process.version,
    effects: target
      ? [
          "Validate retained files",
          "Stage immutable-by-convention version under releases/" +
            target.sha256,
          "Switch only the managed command for future launches",
        ]
      : ["Unlink only the exact managed executable"],
    retained: [
      "Previous releases and installation receipts",
      "Projects, runbooks, user configuration, caches, backups, credentials and harnesses",
      "Current processes and shell settings",
    ],
    migrations: "none",
    serviceRestart: "manual",
    automaticPublication: false,
  };
  const planId = digest(JSON.stringify(common));
  check(
    !state.pending ||
      (state.pending.planId === planId && state.pending.action === command),
    "Interrupted switch. Retry the same reviewed action and artifact only",
  );
  if (!state.pending && target && state.active?.sha256 === target.sha256)
    return { ...info, status: "CURRENT", release: target };
  const estimatedBytes =
    (candidate?.release.bytes ?? 0) +
    (candidate?.release.files ?? 0) * 4096 +
    2097152;
  // The plan ID leaves these observations out. They change on their own, and an
  // interrupted switch must stay resumable under its reviewed ID.
  const projects: string[] = o.project ?? [];
  const review =
    target && state.active && command !== "install"
      ? await import("./preflight.js")
      : undefined;
  const backups = review?.compatibility(
    home,
    { release: state.active!, files: review.folder(retained(state.active!)) },
    {
      release: target!,
      files: candidate
        ? (name) => candidate.files.get(name)
        : review.folder(retained(target!)),
    },
  );
  const plan = {
    ...info,
    ...common,
    planId,
    estimatedBytes,
    availableBytes: free(dir),
    resume: Boolean(state.pending),
    ...(review && {
      preflight: {
        projects,
        scope: projects.length
          ? "Named projects, and running supervisors on this host. Other projects were not checked."
          : "No project was checked. Only running supervisors on this host were. Name each project with --project DIR.",
        backups,
        orphanedQueues: review.orphans(projects),
      },
    }),
  };
  const refusal = () => {
    const blockers = review?.activity(projects) ?? [];
    return blockers.length
      ? {
          ...plan,
          status: "BLOCKED",
          reason: "Active or unresolved work. Nothing was changed",
          blockers,
        }
      : undefined;
  };
  const refused = refusal();
  if (refused) return refused;
  if (!o.execute || o.dry) return { ...plan, status: "DRY_RUN" };
  check(!o.json && !o["non-interactive"], "Interactive installation required");
  outsideProjects(root);
  check(
    !fs.existsSync(safe(root, ".squadron")) &&
      !fs.existsSync(safe(root, "runbook")) &&
      !fs.existsSync(safe(root, ".git")),
    "Use a dedicated staging directory outside an adopted project",
  );
  check(
    o.confirm === planId,
    "Review the current dry run and repeat with --execute --confirm PLAN_ID. After an interrupted attempt, run distribution inspect first. The earlier change may already be complete",
  );
  await authorize(
    command,
    planId,
    "Change from " +
      label(state.active) +
      " to " +
      label(target) +
      ". " +
      (review
        ? (projects.length
            ? "Projects checked: " + projects.length + ". "
            : "No project was checked. ") +
          (backups?.status === "UNCHANGED"
            ? ""
            : "Existing backups may not open after this change. Review preflight.backups. ")
        : ""),
  );
  // Work can start while the operator reads the question.
  const late = refusal();
  if (late) return late;
  check(
    validateHome(home) === dir && free(dir) > estimatedBytes,
    "Insufficient staging space",
  );
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  validateHome(home);
  fs.mkdirSync(safe(dir, ".squadron"), { mode: 0o700, recursive: true });
  const db = new Journal(dir, true);
  try {
    const lease = db.lease(randomUUID(), 60000);
    try {
      db.current();
      check(
        JSON.stringify(db.records.get(recordPath)?.spec ?? empty) ===
          JSON.stringify(state),
        "Installation changed. Plan again",
      );
      if (db.seq) db.project(true);
      const save = (s: State) => {
        check(schema(s), "Invalid distribution receipt");
        db.commit(
          [
            db.change(
              recordPath,
              "Operation",
              "managed-distribution",
              s,
              "DISTRIBUTION_" + s.status,
            ),
          ],
          lease,
        );
      };
      if (!state.pending)
        save({
          ...state,
          status: "APPLYING",
          pending: { action: command, planId, target },
          steps: ["Approved local switch " + planId],
        });
      if (candidate)
        stage(dir, candidate.release, candidate.files, Boolean(state.pending));
      else if (target) verifyTree(dir, target);
      const after = launch(target);
      db.heartbeat(lease);
      if (!state.pending || readLauncher(dir) !== after)
        replaceLauncher(dir, before, after);
      check(readLauncher(dir) === after, "Inspect incomplete launcher switch");
      const next: State = {
        version: 1,
        status: target ? "READY" : "INACTIVE",
        generation: state.generation + 1,
        active: target,
        previous: state.active,
        pending: null,
        steps: [command + " applied " + planId],
      };
      save(next);
      return {
        ...info,
        ...next,
        planId,
        launcher: target ? common.launcher : null,
        postflight:
          "Launcher and package hashes only. Run --version and doctor before use.",
      };
    } finally {
      db.release(lease);
    }
  } finally {
    db.close();
  }
}
