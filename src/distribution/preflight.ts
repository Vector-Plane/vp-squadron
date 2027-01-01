import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname } from "node:path";
import { Consent } from "../adapters/runner/consent.js";
import { active, RunLedger, unresolved } from "../adapters/runner/ledger.js";
import { hash, runtimePin, verify } from "../backup/bundle.js";
import { backupFile, ownerOnly, restorable } from "../backup/index.js";
import { homes } from "../config/local.js";
import { isGuided } from "../domain/chat.js";
import { commandPhase, openCommand } from "../domain/continuity.js";
import { loadBundle, yaml } from "../domain/record.js";
import { check, digest, pkg, safe } from "../policies/files.js";
import { orphanedQueues } from "../recovery/watch.js";
import { journalCustody } from "../storage/custody.js";
import { Journal } from "../storage/journal.js";
import { importCustody } from "../storage/quarantine.js";
import { readBounded, type Release } from "./archive.js";

const maxProjects = 32;
const advice = {
  SUPERVISOR_ACTIVE:
    "Check squadron maestro status --offline and confirm ownership. Drain only your own supervisor with squadron maestro drain --offline --execute and wait for it to end. If ownership is unclear, keep the update blocked.",
  SUPERVISORS_UNREADABLE:
    "The list of local sockets is unavailable, so running supervisors cannot be excluded.",
  PROJECT_UNREADABLE:
    "Check the path and its permissions, then run squadron kernel status --offline in the project.",
  IMPORT_CUSTODY:
    "Review squadron recovery release in the project before this change.",
  WRITER_ACTIVE: "Wait for the current command in the project to end.",
  MISSION_ACTIVE:
    "Pause the mission and wait for SUSPENDED. If its process died, resume it first.",
  AGENT_RUN_OPEN:
    "Wait for the agent run to end. If it was interrupted, use squadron agents settle.",
  AGENT_COST_UNRESOLVED:
    "Declare the cost read at the provider with squadron agents settle.",
  CHAT_RUN_OPEN:
    "The copy of the chat names this release. Return its work first, or end the hand-over. This keeps the copy and declares no cost:",
  RECEIPT_PENDING:
    "Check mission status. Use squadron mission resume to take over an interrupted run, or restart the supervisor or Workbench that issued it. Use squadron recovery settle for a receipt from an imported copy. A status unknown to this build needs the build that wrote it.",
  QUEUE_CLAIMED:
    "Start the supervisor so it can finish the claimed mission, then drain it.",
  QUEUE_STALLED:
    "The supervisor held this queue for review. Compare its missions with the journal, start the supervisor and run squadron maestro stop --offline --execute. This cancels every entry in the queue, so submit again what is still wanted.",
  QUEUE_UNREADABLE: "Preserve the private queue file and review it.",
} as const;
type Reason = keyof typeof advice;
export interface Blocker {
  // As given by the operator. Null when the owner is not a named project.
  project: string | null;
  reason: Reason;
  records: string[];
  next: string;
}
const blocker = (
  project: string | null,
  reason: Reason,
  records: string[] = [],
): Blocker => ({ project, reason, records, next: advice[reason] });
// The project is written so that a shell reads it as one word.
const release = (project: string, run: string) =>
  `cd '${project.replaceAll("'", "'\\''")}' && squadron agents release --id ${run} --execute`;

// Every supervisor holds an abstract address that the kernel drops on exit.
function supervisors() {
  const table = readFileSync("/proc/net/unix", "utf8");
  return new Set(
    [...table.matchAll(/@squadron-maestro-([0-9a-f]{64})$/gm)].map((m) => m[1]),
  );
}

// The name and layout belong to maestro/queue. An unknown layout is refused.
function queueFile(root: string, state: string, db: Journal) {
  const key = hash([root, journalCustody(root), db.events[0].spec.digest]);
  return safe(state, "queue-" + key + ".json");
}
function heldQueue(file: string) {
  if (!existsSync(file)) return { stalled: false, missions: [] };
  const { version, jobs, stalled } = JSON.parse(
    readBounded(file, 32768).toString(),
  );
  check(
    [1, 2].includes(version) &&
      typeof stalled === "boolean" &&
      Array.isArray(jobs) &&
      jobs.every(
        (j) =>
          typeof j?.mission === "string" &&
          (j.claimed === null || typeof j.claimed === "string"),
      ),
    "Unknown queue",
  );
  return {
    stalled,
    missions: jobs
      .filter((j) => stalled || j.claimed !== null)
      .map((j) => String(j.mission)),
  };
}

function projectBlockers(name: string, root: string): Blocker[] {
  if (importCustody(root)) return [blocker(name, "IMPORT_CUSTODY")];
  const { config, state } = homes();
  const db = new Journal(root, false, true);
  try {
    const found: Blocker[] = [];
    const add = (reason: Reason, records: string[]) => {
      if (records.length) found.push(blocker(name, reason, records));
    };
    const writer = db.writerStatus();
    if (writer && !(writer.expires <= Date.now()))
      found.push(blocker(name, "WRITER_ACTIVE"));
    const records = [...db.records.values()];
    add(
      "MISSION_ACTIVE",
      records
        .filter(
          (r) =>
            r.kind === "Mission" &&
            ["RUNNING", "VERIFYING"].includes(r.spec.state),
        )
        .map((r) => r.metadata.id),
    );
    const { entries } = new RunLedger(
      db,
      root,
      new Consent(config, root),
    ).spending();
    // The ledger counts a live run as active, not as unresolved.
    const runs = [...entries].filter(([, e]) => active(e) || unresolved(e));
    const named = (ended: boolean) =>
      runs
        .filter(([, e]) => (e.basis === "UNKNOWN") === ended)
        .map(([key, e]) => e.run ?? key);
    add("AGENT_RUN_OPEN", named(false));
    add("AGENT_COST_UNRESOLVED", named(true));
    for (const { spec } of records)
      if (isGuided(spec) && spec.status === "RESERVED") {
        const open = blocker(name, "CHAT_RUN_OPEN", [spec.run]);
        found.push({
          ...open,
          next: `${open.next} ${release(name, spec.run)}`,
        });
      }
    add(
      "RECEIPT_PENDING",
      [...db.records]
        .filter(
          ([path, r]) =>
            // Without a mission nothing was dispatched, and no command can
            // close that receipt.
            openCommand(path, r) ||
            (path.startsWith("operations/center/") &&
              commandPhase(r.spec) === "UNKNOWN"),
        )
        .map(([, r]) => r.metadata.id),
    );
    try {
      const { stalled, missions } = heldQueue(queueFile(root, state, db));
      add(stalled ? "QUEUE_STALLED" : "QUEUE_CLAIMED", missions);
    } catch {
      found.push(blocker(name, "QUEUE_UNREADABLE"));
    }
    return found;
  } finally {
    db.close();
  }
}

// Observation only. Nothing is paused, drained or repaired here, and work that
// starts after this returns is not seen.
export function activity(names: string[]): Blocker[] {
  check(names.length <= maxProjects, "Name at most 32 projects");
  const found: Blocker[] = [];
  let live = new Set<string>();
  try {
    live = supervisors();
  } catch {
    found.push(blocker(null, "SUPERVISORS_UNREADABLE"));
  }
  const seen = new Set<string>();
  for (const name of names) {
    try {
      const root = realpathSync(name);
      if (seen.has(root)) continue;
      seen.add(root);
      if (live.delete(digest(root)))
        found.push(blocker(name, "SUPERVISOR_ACTIVE"));
      found.push(...projectBlockers(name, root));
    } catch {
      found.push(blocker(name, "PROJECT_UNREADABLE"));
    }
  }
  for (let i = 0; i < live.size; i++)
    found.push(blocker(null, "SUPERVISOR_ACTIVE"));
  return found;
}

// Work in the queue of a replaced journal. Nothing runs it, so it does not
// block. Unreadable projects are left to activity.
export function orphans(names: string[]) {
  const { state } = homes();
  return names.flatMap((project) => {
    try {
      const root = realpathSync(project);
      if (importCustody(root)) return [];
      const db = new Journal(root, false, true);
      try {
        return orphanedQueues(
          queueFile(root, state, db),
          root,
          (mission) =>
            db.records.get("missions/" + mission + "/mission.yaml")?.spec.state,
        ).map(({ name, missions }) => ({ project, file: name, missions }));
      } finally {
        db.close();
      }
    } catch {
      return [];
    }
  });
}

// The files behind runtimePin in backup/bundle, which reads only the running
// build. The comparison with that function detects a list that went stale.
const pinned = [
  "package.json",
  "SQUADRON.md",
  "config/plugins/trust.yaml",
  "config/skills/catalog.json",
  "schemas/record.schema.json",
  "schemas/data-lifecycle.schema.json",
  "schemas/data-policy.schema.json",
  "schemas/governance-policy.schema.json",
  "schemas/skill-policy.schema.json",
];
export type Files = (name: string) => Buffer | undefined;
export function folder(root: string): Files {
  return (name) => {
    const file = safe(root, name);
    return existsSync(file) ? readBounded(file, 16 * 1024 * 1024) : undefined;
  };
}
function pinOf(files: Files) {
  const found = pinned.map(files);
  return found.every((bytes) => bytes !== undefined)
    ? hash(found.map((bytes) => digest(bytes)))
    : null;
}

// Pins leave the code out, and a snapshot also depends on it. A file that only
// the other release has is never loaded by code that is otherwise identical.
function sameCode(running: Files, release: Files) {
  return readdirSync(safe(pkg, "dist"), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".js"))
    .every((name) => {
      const file = "dist/" + name;
      return release(file)?.equals(running(file)!);
    });
}

// The content checks of restore. The caller has already compared the pin with
// the target, while verify compares it with the running build. After the stored
// integrity is proven, a copy with the running pin takes the remaining checks.
function checkContent(
  { value, data, compact }: ReturnType<typeof loadBundle>,
  id: string,
) {
  const { integrity, ...payload } = value;
  check(
    hash(payload) === integrity &&
      (compact || digest(data) === digest(yaml(value))),
    "Damaged backup",
  );
  const local = {
    ...payload,
    spec: { ...payload.spec, runtime: runtimePin() },
  };
  verify({ ...local, integrity: hash(local) }, id, "Snapshot");
}

type Group =
  "stopOpening" | "openInTarget" | "otherBuild" | "encrypted" | "unconfirmed";

// Compares recorded pins without running the target or changing a backup.
export function compatibility(
  home: string,
  active: { release: Release; files: Files },
  target: { release: Release; files: Files },
) {
  const before = pinOf(active.files);
  const after = pinOf(target.files);
  const running = folder(pkg);
  // Only a target with the code of this build can be judged by this build.
  const trusted =
    after !== null &&
    pinOf(running) === runtimePin() &&
    sameCode(running, target.files);
  const changed = before !== after;
  const status = changed
    ? "CHANGED"
    : trusted && sameCode(running, active.files)
      ? "UNCHANGED"
      : "UNCONFIRMED";
  if (status === "UNCHANGED") return { status };

  const groups: Record<Group, string[]> = {
    stopOpening: [],
    openInTarget: [],
    otherBuild: [],
    encrypted: [],
    unconfirmed: [],
  };
  const classify = (file: string): Group => {
    if (extname(file) === ".sealed") return "encrypted";
    try {
      const read = loadBundle(file);
      const { spec } = read.value;
      const { runtime } = spec;
      if (typeof runtime !== "string") return "unconfirmed";
      if (changed && runtime === before) return "stopOpening";
      if (!trusted) return "unconfirmed";
      if (runtime !== after) return "otherBuild";
      const id = basename(file, ".yaml");
      for (const path of [home, store]) ownerOnly(path, true);
      ownerOnly(backupFile(file), false);
      checkContent(read, id);
      restorable(spec, id);
      return "openInTarget";
    } catch {
      return "unconfirmed";
    }
  };
  const store = safe(home, "backups");
  for (const name of existsSync(store) ? readdirSync(store).sort() : [])
    if ([".yaml", ".sealed"].includes(extname(name))) {
      let group: Group = "unconfirmed";
      try {
        group = classify(safe(store, name));
      } catch {
        // A link or special file is never read.
      }
      groups[group].push(basename(name, extname(name)));
    }
  const { version, sha256 } = active.release;
  return {
    status,
    ...groups,
    next: [
      "Backups in stopOpening open only with release " +
        version +
        ". It stays in user-data/distribution/releases/" +
        sha256 +
        ". Run its dist/cli/index.js with Node to verify or restore them.",
      "The build behind an encrypted backup is not readable without its key. If the current release wrote it, treat it as stopOpening.",
      "Backups in unconfirmed may be refused by the target. Before the change, verify them with the current release or the release that wrote them. Afterwards, try a restore into an empty directory. If it is refused, use the release that wrote the backup.",
      "After the change, create and verify a new backup in each project. Keep the old release while you need the older backups.",
    ],
  };
}
