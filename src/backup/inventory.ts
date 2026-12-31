import { type Data } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import { check } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import { exportableHistory, retention } from "./bundle.js";

export const reads = [
  "data.read",
  "workspace.read",
  "inventory",
  "docs.read",
  "mission.inspect",
  "harness.read",
  "host.read",
  "conformance.read",
  "skill.read",
  "plugin.read",
  "git.read",
];

function permitHistoryExport(
  db: Journal,
  resource: string,
  encrypted: boolean,
) {
  for (const action of [...reads, "handoff.export", "data.export"])
    enforce(db, action, resource);
  exportableHistory(db.events, retention(db), encrypted);
}

export function authorizeHistoryExport(
  db: Journal,
  resource: string,
  encrypted = false,
) {
  permitHistoryExport(db, resource, encrypted);
  db.current();
}

// Whether a plaintext export can be offered now. The export checks again.
export function mayExportHistory(db: Journal, resource: string) {
  try {
    permitHistoryExport(db, resource, false);
    return true;
  } catch {
    return false;
  }
}

export function dataStatus(db: Pick<Journal, "root" | "records">) {
  for (const action of reads) enforce(db, action, "data-summary");
  const cfg = retention(db);
  const receipts = [...db.records].filter(([p]) =>
    p.startsWith("data/backups/"),
  );
  return {
    lastSnapshotAt: receipts.at(-1)?.[1].metadata.createdAt ?? null,
    snapshotsRecorded: receipts.length,
    holds: cfg.holds.length,
    encryption: cfg.requireEncryption ? "REQUIRED" : "OPTIONAL",
    automatedDeletion: false,
    egress: "none",
  };
}

const classes = {
  evidence: "Review artifacts, release and quality observations",
  knowledge: "Source references and scoped project context",
  sessions: "Recover missions, skills and checkpoints",
  audit: "Reconstruct journal history, access decisions and approvals",
  snapshots: "Recover local project metadata",
  exports: "Transfer selected public metadata privately",
};
export function days(cfg: Data, key: string, limit: number) {
  check(
    Number.isInteger(limit) && limit >= 1 && limit <= 3650,
    "Invalid review interval",
  );
  return Math.min(cfg.windows[key] ?? limit, limit);
}

export function inventory(db: Journal, limit: number) {
  const cfg = retention(db);
  const counts = Object.entries(classes).map(([group, purpose]) => {
    const reviewDays = days(cfg, group, limit);
    const held = cfg.holds.includes(group) || cfg.holds.includes("*");
    return {
      group,
      purpose,
      reviewDays,
      held,
      events: 0,
      reviewDue: 0,
      retainedByHold: 0,
      storage: ["snapshots", "exports"].includes(group)
        ? "private local file receipts"
        : "project journal",
      classification: { PRIVATE: 0, PUBLIC: 0, RESTRICTED: 0 } as Record<
        string,
        number
      >,
    };
  });
  for (const event of db.events) {
    const { path, record } = event.spec;
    const group = path.startsWith("data/backups/")
      ? "snapshots"
      : path.startsWith("data/exports/")
        ? "exports"
        : /^(quality|releases|supply-chain)\//.test(path)
          ? "evidence"
          : /^(discovery|architecture|knowledge|documentation)\//.test(path)
            ? "knowledge"
            : /^(missions|sessions|skills|plugins)\//.test(path)
              ? "sessions"
              : "audit";
    const row = counts.find((c) => c.group === group)!;
    row.events++;
    row.classification[record.metadata.classification]++;
    if (
      Date.now() - Date.parse(event.metadata.createdAt) >=
      row.reviewDays * 86400000
    ) {
      if (row.held) row.retainedByHold++;
      else row.reviewDue++;
    }
  }
  return {
    owner: "local-operator",
    project: db.records.get("manifest.yaml")!.spec.project,
    sequence: db.seq,
    head: db.events.at(-1)!.spec.digest,
    classes: counts,
    ...dataStatus(db),
  };
}
