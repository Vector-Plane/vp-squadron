import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  entryOf,
  isSettled,
  runRecords,
  runStates,
} from "../adapters/runner/usage.js";
import {
  typedInTerminal,
  Unconfirmed,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import { commandPhase, continuityView } from "../domain/continuity.js";
import { isGuided, mayStillSend } from "../domain/chat.js";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import { check, digest, safe } from "../policies/files.js";
import { registered } from "../plugins/registry.js";
import { InterruptedWrite } from "../storage/interrupted.js";
import { importedFence, Journal } from "../storage/journal.js";
import { sideFile } from "../storage/side-file.js";
import {
  endCustody,
  importCustody,
  type ImportPermit,
  refusal,
  reviewPermit,
} from "../storage/quarantine.js";

// Every other grant status could hide a commit at the source.
const decided = new Set(["OBSERVED", "BLOCKED", "REVOKED"]);
const commands = new Set([
  "refresh",
  "plan",
  "run",
  "resume",
  "pause",
  "handoff",
]);
const observers = new Set(["OBSERVED", "REJECTED", "UNMET", "INTERRUPTED"]);

type Effect = { path: string; status: string; hold: string };

// A held effect has a known local meaning and stays blocked by its own rule
// after the release. An unknown one could already have happened elsewhere.
function effects(db: Journal) {
  const held: Effect[] = [];
  const unknown: Effect[] = [];
  const add = (path: string, status: unknown, hold?: string) =>
    (hold ? held : unknown).push({
      path,
      status: String(status),
      hold: hold ?? "OUTCOME_UNKNOWN",
    });
  for (const [path, { kind, spec: s }] of db.records) {
    if (kind === "HostRecord" && s.category === "control-command") {
      const phase = commandPhase(s);
      if (phase === "SETTLED") continue;
      const known = phase === "OPEN" && commands.has(s.action);
      add(
        path,
        s.status,
        !known
          ? undefined
          : typeof s.mission === "string"
            ? "MISSION_DISPATCH_REFUSED"
            : "LOCAL_FILE_ONLY",
      );
    } else if (
      kind === "HostRecord" &&
      s.category === "managed-pointer" &&
      s.status === "APPLYING"
    )
      add(path, s.status, "WORKSPACE_FILE_REVIEW");
    else if (kind === "ScaffoldCheckpoint" && s.phase === "APPLYING")
      add(path, s.phase, "WORKSPACE_FILE_REVIEW");
    else if (
      kind === "PluginRecord" &&
      s.category === "invocation" &&
      s.status === "PENDING"
    )
      add(path, s.status, "READ_ONLY_INVOCATION");
    else if (
      kind === "PluginRecord" &&
      ["scaffold", "package"].includes(s.category) &&
      s.status === "PENDING"
    )
      add(path, s.status, "WORKSPACE_FILE_REVIEW");
    else if (kind === "ToolResult" && path.startsWith(runRecords)) {
      if (!runStates.has(s.status)) add(path, s.status);
      // A chat may still hold the copy that the source made. It has no cost.
      else if (isGuided(s)) {
        if (mayStillSend(s)) add(path, s.status, "CHAT_COPY_AT_SOURCE");
      } else if (!isSettled(entryOf(s, "", null)))
        add(path, s.status, "AGENT_CALLS_BLOCKED_UNTIL_SETTLE");
    }
    // A reserved grant may already have produced its commit at the source.
    else if (kind === "Approval" && !decided.has(s.status)) add(path, s.status);
    else if (kind === "Budget")
      for (const [attempt, a] of Object.entries<Data>(s.attempts ?? {}))
        if (!observers.has(a?.status))
          add(
            path + "#" + attempt,
            a?.status,
            a?.status === "RESERVED" && a.worker === "native-local"
              ? "READ_ONLY_ATTEMPT"
              : undefined,
          );
  }
  return { held, unknown };
}

const receiptPath = (permit: ImportPermit) =>
  "operations/custody/" + permit.marker.importId + ".yaml";

function plan(db: Journal, permit: ImportPermit) {
  const { importId, kind, createdAt, source } = permit.marker;
  check(
    permit.matches(db.events),
    "Journal does not match the recorded import. Preserve this copy",
  );
  // Only the importer and a previous release attempt may write in custody.
  const allowed =
    kind === "backup"
      ? ["POLICY_ALLOW", "SNAPSHOT_RESTORED", "CUSTODY_RELEASED"]
      : ["POLICY_ALLOW", "CUSTODY_RELEASED"];
  check(
    db.events
      .slice(source.sequence)
      .every((e) => allowed.includes(e.spec.action)),
    "Unexpected history after the import. Preserve this copy. To continue its work, restore its runbook in a new checkout and release that copy",
  );
  const decision = enforce(
    db,
    kind === "backup" ? "backup.restore" : "report.write",
    "custody-release",
  );
  const { held, unknown } = effects(db);
  const continuity = continuityView(db);
  const records = [...db.records.values()];
  // The importer writes this receipt only after its final comparison.
  const unverified =
    kind === "backup" &&
    !db.events
      .slice(source.sequence)
      .some((e) => e.spec.action === "SNAPSHOT_RESTORED");
  const review = {
    import: { id: importId, kind, createdAt, ...source },
    sequence: db.seq,
    head: String(db.events.at(-1)?.spec.digest),
    importedGeneration: importedFence(db.events),
    warnings: unverified
      ? [
          "The backup restore stopped before its final checks and receipt. Policies and head were not compared with the snapshot. Prefer a new restore into an empty target.",
        ]
      : [],
    pendingEffects: held,
    unknownEffects: unknown,
    unfinishedMissions: records
      .filter(
        (r) =>
          r.kind === "Mission" &&
          !["FINISHED", "CANCELLED"].includes(r.spec.state),
      )
      .map((r) => {
        const mission = r.metadata.id.slice(0, -"-mission".length);
        const { checkpoint, unresolvedCommands, nextAction } =
          continuity(mission);
        return {
          mission,
          state: r.spec.state,
          checkpoint: checkpoint.status,
          unresolvedCommands,
          nextAction,
        };
      }),
    approvals: records
      .filter((r) => r.kind === "Approval")
      .map((r) => ({ id: r.metadata.id, status: r.spec.status })),
    activePlugins: registered(db).map((p) => ({
      plugin: p.plugin,
      version: p.version,
    })),
  };
  return {
    decision,
    recorded: db.records.has(receiptPath(permit)),
    review,
    confirm: digest(
      JSON.stringify([permit.digest, decision.policyHash, review]),
    ),
  };
}

function releaseScreen({ review, confirm }: ReturnType<typeof plan>): Screen {
  const { id, kind, createdAt } = review.import;
  return {
    command: "recovery release",
    subject: confirm,
    answer: "release",
    facts: {
      import: `${id}, ${kind}, ${createdAt}`,
      "check first":
        "Stop the source writer. Compare later effects, revocations and reservations with independent records",
      "source after the copy": "Unknown",
      effect: "Allows writes in this copy. No mission is resumed",
    },
    texts: [
      { title: "What this copy holds", text: JSON.stringify(review, null, 2) },
    ],
  };
}

// Records the release under a new writer fence, then removes the marker. A stop
// in between leaves a receipt and a held copy, and the next release finishes it.
function settle(
  db: Journal,
  permit: ImportPermit,
  confirm: string,
  confirmation: Confirmation,
) {
  // The import may have stopped before every projection was written. Repair
  // before holding the writer, because the check grows with history.
  try {
    db.project(true);
  } catch (error) {
    // A busy journal or an unreadable directory says nothing about the copy.
    const { message } = error as Error;
    if (!/^(Conflicting projection|Unregistered YAML) /.test(message))
      throw error;
    throw new Error(
      `${message}. The runbook does not match the imported history. Preserve this copy and import again in a new checkout or empty target`,
      { cause: error },
    );
  }
  const lease = db.cutover(randomUUID(), 30000);
  try {
    const current = plan(db, permit);
    check(current.confirm === confirm, "Copy changed. Review a fresh preview");
    db.heartbeat(lease, 30000);
    const open = unconfirmed(releaseScreen(current), confirmation);
    if (open) return open;
    if (!current.recorded)
      db.commit(
        [
          audit(db, current.decision),
          db.change(
            receiptPath(permit),
            "Operation",
            "custody-" + permit.marker.importId,
            {
              steps: ["Reviewed the imported copy", "Released its custody"],
              status: "RELEASED",
              custody: permit.digest,
              confirm,
              ...typedInTerminal,
              fence: lease.fence,
              ...current.review,
            },
            "CUSTODY_RELEASED",
          ),
        ],
        lease,
      );
    db.heartbeat(lease, 30000);
    endCustody(db.root, permit);
    return {
      status: "RELEASED",
      import: current.review.import,
      sequence: db.seq,
      generation: lease.fence,
      pendingEffects: current.review.pendingEffects,
      next: "Resume each mission explicitly after checking its workspace and checkpoint.",
    };
  } finally {
    db.release(lease);
  }
}

export function release(
  root: string,
  options: {
    execute: boolean;
    confirm?: string;
    confirmation?: Confirmation;
  },
) {
  const custody = importCustody(root);
  if (!custody)
    return {
      status: "NOT_REQUIRED",
      next: "This project has no import custody to release.",
    };
  if (custody.status !== "QUARANTINED") return refusal(custody);
  const permit = reviewPermit(root);
  const unavailable = {
    status: "BLOCKED",
    reason: "IMPORT_INCOMPLETE",
    next:
      permit.marker.kind === "runbook"
        ? "Repeat runbook restore in place only if the runbook is unchanged since the interrupted attempt. If it changed, restore it in a new checkout and preserve this copy."
        : "Preserve this copy for inspection and import again into a new empty target.",
  };
  const store = safe(root, ".squadron/state.sqlite");
  if (!existsSync(store)) return unavailable;
  // SQLite must roll an interrupted transaction back before anyone can read.
  const interrupted = sideFile(store + "-journal") !== undefined;
  const open = (readOnly: boolean) =>
    new Journal(root, false, readOnly, undefined, permit);
  let reader: Journal;
  try {
    reader = open(!interrupted);
  } catch (error) {
    if (error instanceof InterruptedWrite) return error.answer;
    return {
      ...unavailable,
      reason: "JOURNAL_UNAVAILABLE",
    };
  }
  let preview;
  try {
    if (!reader.seq) return unavailable;
    preview = plan(reader, permit);
  } finally {
    reader.close();
  }
  const { review, confirm } = preview;
  if (review.unknownEffects.length)
    return {
      status: "BLOCKED",
      reason: "UNKNOWN_EFFECT",
      ...review,
      next: "Settle these effects at the source, then import a later copy into a new empty target.",
    };
  if (review.importedGeneration === null)
    return {
      status: "BLOCKED",
      reason: "WRITER_FENCE_UNUSABLE",
      ...review,
      next: "The history records a writer fence that no later writer can safely exceed. Preserve this copy for inspection. Later copies carry the same fence. Import a copy made before it was recorded.",
    };
  if (!options.execute)
    return {
      status: "PREVIEW",
      ...review,
      sourceAfterCopy: "UNKNOWN",
      confirm,
      next: "Stop the source writer. Compare later effects, revocations and reservations with independent records. Then repeat in a terminal with --execute.",
    };
  check(
    options.confirm === undefined || options.confirm === confirm,
    "Confirmation does not match this copy. Review a fresh preview",
  );
  const { confirmation } = options;
  if (!confirmation) return new Unconfirmed(releaseScreen(preview));
  const db = open(false);
  try {
    return settle(db, permit, confirm, confirmation);
  } finally {
    db.close();
  }
}
