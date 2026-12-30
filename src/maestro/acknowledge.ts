import { continuityView } from "../domain/continuity.js";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import { check, digest } from "../policies/files.js";
import {
  acknowledgement,
  failures,
  type Failure,
} from "../recovery/inspect.js";
import type { Journal } from "../storage/journal.js";
import { admitWriter } from "../storage/quarantine.js";
import { command } from "./commands.js";

// Its message is safe to show in the CLI and in a paired browser.
export class AcknowledgeRefusal extends Error {}
function need(ok: unknown, message: string): asserts ok {
  if (!ok) throw new AcknowledgeRefusal(message);
}

// One visible line. Control, direction and invisible characters could change
// how a terminal shows the text.
export function seenReason(value: unknown) {
  if (value === undefined) return undefined;
  need(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.trim().length <= 200 &&
      !/[\p{C}\p{Zl}\p{Zp}]/u.test(value),
    "Use a reason of one line, up to 200 characters.",
  );
  return value.trim();
}

function current(db: Journal, mission: string) {
  const failure = failures(db.events).current(mission);
  need(failure, "This mission is not blocked. There is no failure to mark.");
  return failure;
}

// The page asks only for the mark. A reason has to be the recorded one.
function sameReason({ seen }: Failure, reason: string | undefined) {
  need(
    !seen || reason === undefined || seen.reason === reason,
    "This failure is already marked and its reason cannot change. Nothing was recorded.",
  );
}

// Marks one exact failure as seen by the owner. The receipt changes no mission,
// so it neither resumes, retries nor resolves the work. The failure names its
// own receipt, so a repeated request from any entry point finds the first one.
export function acknowledge(
  db: Journal,
  mission: string,
  expected: string,
  value?: unknown,
) {
  const reason = seenReason(value);
  const unchanged = (failure: Failure) => {
    sameReason(failure, reason);
    return { status: "UNCHANGED", mission, failure, sequence: db.seq };
  };
  db.follow();
  const failure = current(db, mission);
  need(
    failure.digest === expected,
    "This is not the current failure. Review the mission again.",
  );
  if (failure.seen) return unchanged(failure);
  const writer = db.writerStatus();
  need(
    !writer || writer.expires <= Date.now(),
    "A mission is running. Wait for it to finish, then mark this failure again.",
  );
  const decision = enforce(db, "report.write", mission, { mission });
  const spec: Data = {
    action: "acknowledge",
    mission,
    failure: { sequence: failure.sequence, digest: failure.digest },
    ...(reason ? { reason } : {}),
    decision: decision.id,
  };
  try {
    db.commit([
      audit(db, decision),
      command(
        db,
        acknowledgement(failure.digest),
        spec,
        "RECORDED",
        "ACKNOWLEDGED",
      ),
    ]);
  } catch (error) {
    // Another request may have marked the same failure first.
    db.follow();
    const latest = current(db, mission);
    if (latest.digest === expected && latest.seen) return unchanged(latest);
    need(
      !(error as Error).message.startsWith("Sensitive value rejected"),
      "The reason looks like a credential. Nothing was recorded.",
    );
    throw error;
  }
  return {
    status: "RECORDED",
    mission,
    failure: current(db, mission),
    sequence: db.seq,
  };
}

export function acknowledgeCommand(
  db: Journal,
  mission: string,
  options: { execute: boolean; confirm?: string; reason?: string },
) {
  admitWriter(db.root);
  const reason = seenReason(options.reason);
  const { policyHash } = enforce(db, "mission.inspect", mission, { mission });
  enforce(db, "report.write", mission, { mission });
  const failure = current(db, mission);
  const confirm = digest(
    JSON.stringify([mission, failure.digest, reason ?? null, policyHash]),
  );
  if (options.execute) {
    check(
      options.confirm === confirm,
      "Confirmation does not match this failure and reason. Review a fresh preview",
    );
    return acknowledge(db, mission, failure.digest, reason);
  }
  sameReason(failure, reason);
  const { checkpoint, resumeRefusal } = continuityView(db)(mission);
  const tasks = "missions/" + mission + "/tasks/";
  return {
    status: failure.seen ? "UNCHANGED" : "PREVIEW",
    mission,
    failure,
    tasks: [...db.records]
      .filter(([p, r]) => p.startsWith(tasks) && r.spec.state === "BLOCKED")
      .map(([, r]) => ({ task: r.spec.task, reason: r.spec.reason ?? null })),
    checkpoint,
    resumeRefusal,
    ...(reason ? { reason } : {}),
    ...(failure.seen
      ? {}
      : {
          confirm,
          next: "Repeat with --execute --confirm. This only stops the alert for this failure. The mission stays blocked.",
        }),
  };
}
