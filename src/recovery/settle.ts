import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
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
      JSON.stringify([db.records.get(commandPath(id)), decision.policyHash]),
    ),
  };
}

const settleScreen = (
  { id, action, mission, status }: ReturnType<typeof imported>[number],
  subject: string,
): Screen => ({
  command: "recovery settle",
  subject,
  answer: "cancel",
  facts: {
    receipt: id,
    request: String(action),
    mission: String(mission ?? "none"),
    "recorded status": String(status),
    "result at the source": "Unknown. Check there first what this request did",
    effect: "Closes this receipt here. The mission is not resumed",
  },
  texts: [],
});

// Close one receipt whose request belongs to the source of an imported copy.
// The result there stays unknown, and no mission starts or changes here.
// Without a confirmation of its screen it records nothing.
export function settleImported(
  root: string,
  options: {
    id?: string;
    execute: boolean;
    confirm?: string;
    confirmation?: Confirmation;
  },
) {
  const custody = importCustody(root);
  if (custody) return refusal(custody);
  const { id, execute, confirm, confirmation } = options;
  const db = new Journal(root, false, !execute || !confirmation);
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
        next: "Check at the source what this request did. Then repeat in a terminal with --execute. The mission is not resumed.",
      };
    check(
      confirm === undefined || confirm === expected,
      "Confirmation does not match this receipt. Review a fresh preview",
    );
    const open = unconfirmed(settleScreen(receipt, expected), confirmation);
    if (open) return open;
    const { spec } = db.records.get(commandPath(id))!;
    const settlement = {
      previousStatus: spec.status,
      decision: decision.id,
      sourceOutcome: "UNKNOWN",
      confirm: expected,
      ...typedInTerminal,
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
