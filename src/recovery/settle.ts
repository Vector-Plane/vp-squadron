import {
  commandPhase,
  importedCommand,
  importedThrough,
} from "../domain/continuity.js";
import { audit, enforce } from "../governance/index.js";
import { command, commandPath } from "../maestro/commands.js";
import { check, digest } from "../policies/files.js";
import { Journal } from "../storage/journal.js";
import { importCustody, refusal } from "../storage/quarantine.js";

const receiptId = /^[a-f0-9]{32}$/;

function imported(db: Journal) {
  if (!importedThrough(db.events)) return [];
  return [...db.records].flatMap(([path, { kind, spec }]) =>
    kind === "HostRecord" &&
    spec.category === "control-command" &&
    commandPhase(spec) === "OPEN" &&
    importedCommand(db.events, path)
      ? [
          {
            id: path.split("/")[2].slice(0, -5),
            action: spec.action,
            mission: spec.mission ?? null,
            status: spec.status,
          },
        ]
      : [],
  );
}

function plan(db: Journal, id: string) {
  const receipt = imported(db).find((r) => r.id === id);
  check(receipt, "Not an open receipt from a released import");
  const decision = enforce(db, "report.write", "receipt-settle");
  return {
    receipt,
    decision,
    confirm: digest(
      JSON.stringify([
        db.records.get(commandPath(id)),
        db.events.at(-1)?.spec.digest,
        decision.policyHash,
      ]),
    ),
  };
}

// Close one receipt whose request belongs to the source of an imported copy.
// The result there stays unknown, and no mission starts or changes here.
export function settleImported(
  root: string,
  options: { id?: string; execute: boolean; confirm?: string },
) {
  const custody = importCustody(root);
  if (custody) return refusal(custody);
  const { id, execute, confirm } = options;
  const db = new Journal(root, false, !execute);
  try {
    if (id === undefined) {
      enforce(db, "mission.inspect", "journal");
      return { status: "OBSERVED", receipts: imported(db) };
    }
    check(receiptId.test(id), "Use the receipt ID from recovery settle");
    const { receipt, decision, confirm: expected } = plan(db, id);
    if (!execute)
      return {
        status: "PREVIEW",
        receipt,
        sourceOutcome: "UNKNOWN",
        confirm: expected,
        next: "Check at the source what this request did. Then repeat with --execute --confirm. The mission is not resumed.",
      };
    check(
      confirm === expected,
      "Confirmation does not match this receipt. Review a fresh preview",
    );
    const { spec } = db.records.get(commandPath(id))!;
    const settlement = {
      previousStatus: spec.status,
      decision: decision.id,
      sourceOutcome: "UNKNOWN",
      confirm,
    };
    db.commit([
      audit(db, decision),
      command(db, id, { ...spec, settlement }, "CANCELLED"),
    ]);
    return {
      status: "CANCELLED",
      receipt: id,
      sourceOutcome: "UNKNOWN",
      sequence: db.seq,
      next: "Review mission status. Resume the mission explicitly only if the source no longer runs it.",
    };
  } finally {
    db.close();
  }
}
