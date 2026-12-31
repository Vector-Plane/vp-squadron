import { accessSync, constants, existsSync, statfsSync } from "node:fs";
import { doctor } from "../agents/index.js";
import { installations, harnesses } from "../hosts/discovery.js";
import { inventory } from "../skills/registry.js";
import { pluginInventory } from "../plugins/registry.js";
import { safe } from "../policies/files.js";
import { currentSettings, homes, version } from "./local.js";
import { pending } from "./setup.js";
import { versionControl } from "./version-control.js";
import { InterruptedWrite } from "../storage/interrupted.js";
import { leftUndoCopies } from "../storage/undo-copies.js";
import { caughtUp } from "../storage/caught-up.js";
import { Journal } from "../storage/journal.js";
import { heldCustody } from "../storage/quarantine.js";
import { dataStatus } from "../backup/inventory.js";
import { policy } from "../governance/index.js";
import { portfolio } from "../workspace/index.js";
import { distribution } from "../distribution/index.js";
import type { Data } from "../domain/record.js";

export function storage(root: string) {
  const s = statfsSync(root);
  let writable = true;
  try {
    accessSync(root, constants.W_OK);
  } catch {
    writable = false;
  }
  return {
    platform: process.platform,
    arch: process.arch,
    freeBytes: s.bavail * s.bsize,
    writable,
  };
}
const adopted = (root: string) =>
  existsSync(safe(root, ".squadron/state.sqlite"));

function summary(db: Journal) {
  const data = dataStatus(db);
  const p = policy(db);
  const rows = [...db.records.values()];
  const latest = rows.findLast((r) => r.kind === "Checkpoint");
  return {
    sequence: db.seq,
    protocol: db.records.get("manifest.yaml")?.spec.protocol,
    checkpoint: latest?.metadata.id ?? null,
    missions: rows
      .filter((r) => r.kind === "Mission")
      .map((r) => ({ id: r.metadata.id, state: r.spec.state })),
    maxParallel: p.maxParallel,
    maxWallMs: p.maxWallMs,
    ...data,
  };
}

export function projectStatus(root: string) {
  const custody = heldCustody(root);
  if (!adopted(root)) return { adopted: false as const, ...custody };
  const db = new Journal(root, false, true);
  try {
    return { adopted: true as const, ...custody, ...summary(db) };
  } finally {
    db.close();
  }
}

// Also compares the whole journal and every runbook file.
async function checkedStatus(root: string) {
  const custody = heldCustody(root);
  if (!adopted(root)) return { adopted: false as const, ...custody };
  const db = new Journal(root, false, true);
  try {
    db.checkIntegrity();
    await caughtUp(db);
    const plugins = pluginInventory(db);
    return {
      adopted: true as const,
      ...custody,
      ...summary(db),
      journal: "VALID",
      skills: inventory(db).length,
      plugins: plugins.plugins.length,
      harness: harnesses(root)[0],
      service: [
        "workbench.key",
        // An earlier build can still serve the project.
        "center.key",
      ].some((name) => existsSync(safe(root, ".squadron/" + name)))
        ? "PAIRING_FILE_PRESENT"
        : "UNKNOWN",
      port: "Checked only at explicit bind",
      versionControl: versionControl(db),
    };
  } finally {
    db.close();
  }
}
// Private copies that a killed process left while it checked an undo.
function undoCopies(root: string) {
  try {
    const { abandoned, unproven } = leftUndoCopies(root);
    if (!abandoned.length && !unproven.length) return null;
    return {
      abandoned,
      unproven,
      next:
        (abandoned.length
          ? "Run squadron runbook reconcile to remove the abandoned copies. "
          : "") +
        (unproven.length
          ? "Squadron cannot prove that it made the unproven ones or that their process ended, so it keeps them. Each can hold a copy of the journal. Confirm that no Squadron process uses this project before you remove them from .squadron."
          : ""),
    };
  } catch {
    return null;
  }
}
export async function diagnostics(root: string) {
  const report: Data = {
    ...doctor(),
    ...storage(root),
    version,

    status: "LOCAL",
    signatures: "NOT_CHECKED",
  };
  try {
    const c = currentSettings(),
      d = pending();
    report.setup = {
      status: c ? "READY" : "NOT_INITIALIZED",
      profile: c?.profile,
      checkpoint: d?.state,
    };
    report.registry = portfolio(homes().data, root).status;
    report.distribution = await distribution(
      "distribution inspect",
      {},
      root,
      homes().data,
    );
    if (report.registry === "BLOCKED") report.status = "BLOCKED";
  } catch {
    report.status = "BLOCKED";
    report.repair =
      "Preserve user files. Inspect ownership, settings schema, setup journal and installed package. Restore a reviewed copy manually before setup.";
  }
  try {
    const project = await checkedStatus(root);
    const runner = await import("../adapters/runner/index.js");
    report.project = {
      ...project,
      ...(project.adopted ? await runner.projectCopies(root, homes()) : {}),
    };
    report.installations = installations(root);
  } catch (error) {
    report.status = "BLOCKED";
    report.project = {
      status: "BLOCKED",
      ...heldCustody(root),
      next:
        error instanceof InterruptedWrite
          ? error.message
          : "Inspect project policy, runbook validate, skills validate and plugins list before repair.",
    };
  }
  const copies = undoCopies(root);
  if (copies) report.undoCopies = copies;
  return report;
}
