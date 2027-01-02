import {
  commandOutcome,
  openCommand,
  pausedCommand,
} from "../domain/continuity.js";
import { audit, type decide } from "../governance/index.js";
import { check } from "../policies/files.js";
import type { Lease } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";
import type { Maestro } from "./index.js";
import { stoppedBy } from "./pause.js";

// One receipt format for every requester. The path predates the supervisor's
// receipts and stays unchanged so that earlier builds also honor them.
export const commandPath = (key: string) =>
  "operations/center/" + key + ".yaml";

export function command(
  db: Journal,
  key: string,
  spec: Data,
  status: string,
  event = status,
) {
  return db.change(
    commandPath(key),
    "HostRecord",
    "center-" + key,
    { category: "control-command", ...spec, status },
    "CENTER_" + event,
  );
}

const amend = (db: Journal, path: string, spec: Data) =>
  command(
    db,
    path.split("/")[2].slice(0, -5),
    spec,
    spec.status,
    spec.outcome ? "PAUSE_" + spec.outcome : undefined,
  );

// The execution and any pause aimed at it end together. A pause aimed at another
// execution keeps its receipt, including one that arrived with an imported copy.
function close(db: Journal, path: string, status: string) {
  const uncertain = status === "REVIEW_REQUIRED";
  const batch = [];
  for (const [p, r] of db.records) {
    if (!openCommand(p, r)) continue;
    const pause = r.spec.action === "pause";
    if (p !== path && !(pause && pausedCommand(db.events, p) === path))
      continue;
    if (pause)
      batch.push(
        amend(
          db,
          p,
          uncertain
            ? { ...r.spec, outcome: status }
            : status === "SUSPENDED"
              ? { ...r.spec, status: "PAUSE_REQUESTED", outcome: "PAUSED" }
              : { ...r.spec, status: "REJECTED", outcome: status },
        ),
      );
    else batch.push(amend(db, p, { ...r.spec, status }));
  }
  // A pause file can stay behind. Only Maestro removes it, after it recorded the
  // pause or once an explicit resume was admitted. Nothing reads it afterwards.
  db.commit(batch);
}

// Close receipts whose result the journal proves. Never dispatches work.
// Takeover also closes an interrupted execution whose journal is sound, and the
// mission then waits for an explicit resume. Returns when the lease of a live
// writer ends if it prevented the review, and null otherwise.
export function settleCommands(
  db: Journal,
  options: {
    mission?: string;
    takeover?: (path: string, receipt: Entry) => boolean;
  } = {},
) {
  db.follow();
  const open = [...db.records]
    .filter(
      ([p, r]) =>
        openCommand(p, r) &&
        (!options.mission || r.spec.mission === options.mission),
    )
    // Closing an execution also closes its pause.
    .sort(
      ([, a], [, b]) =>
        Number(a.spec.action === "pause") - Number(b.spec.action === "pause"),
    );
  const writer = db.writerStatus();
  if (!open.length) return null;
  if (writer && writer.expires > Date.now()) return writer.expires;
  let repaired = false;
  for (const [path] of open) {
    const receipt = db.records.get(path)!;
    if (!openCommand(path, receipt)) continue;
    const outcome = commandOutcome(
      db,
      path,
      options.takeover?.(path, receipt) ?? false,
    );
    if (!outcome) continue;
    // A crash can separate a committed event from its YAML view.
    if (!repaired) db.project(true);
    repaired = true;
    close(db, path, outcome);
  }
  return null;
}

// Another process may already have settled the same receipt after the lease
// was released. A settled receipt is final.
export function finishCommand(db: Journal, path: string, status: string) {
  db.follow();
  const receipt = db.records.get(path);
  if (receipt && openCommand(path, receipt)) close(db, path, status);
}

export function failCommand(db: Journal, path: string) {
  const mission = db.records.get(path)?.spec.mission;
  if (mission) settleCommands(db, { mission });
  finishCommand(db, path, "REVIEW_REQUIRED");
}

// A starting mission still names its previous session and cannot be paused yet.
// Check this before recording a receipt, so that a refusal leaves none open.
export function pausable(motor: Maestro, lease: Lease) {
  const { state, session } = motor.get("mission");
  return state === "RUNNING" && session === lease.owner;
}

// Only the process holding the execution lease may signal a pause.
export function pauseCommand(
  db: Journal,
  motor: Maestro,
  lease: Lease,
  key: string,
  spec: Data,
  decision: ReturnType<typeof decide>,
  source: unknown = "workbench",
) {
  check(pausable(motor, lease), "Mission is starting. Retry the pause");
  const receipt = {
    ...spec,
    decision: decision.id,
    action: "pause",
    requestedBy: stoppedBy(source),
  };
  db.commit([audit(db, decision), command(db, key, receipt, "PENDING")], lease);
  try {
    db.heartbeat(lease);
    const result = motor.pause(false, source);
    db.commit([command(db, key, receipt, result.status)], lease);
    return result;
  } catch (error) {
    // Preserve PENDING if ownership changed. Never retry an uncertain signal.
    db.commit([command(db, key, receipt, "REVIEW_REQUIRED")], lease);
    throw error;
  }
}
