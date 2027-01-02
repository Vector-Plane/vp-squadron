import { randomUUID } from "node:crypto";
import type { Confirmation } from "../domain/confirmation.js";
import type { Data } from "../domain/record.js";
import { escaped } from "../delivery/checks.js";
import { find } from "../delivery/commit.js";
import { withoutCommits } from "../governance/commits.js";
import {
  checkDelivery,
  confirmDelivery,
  deliveryStatus,
  discardDelivery,
  prepareDelivery,
  previewDelivery,
  revertDelivery,
  settleDelivery,
  type DeliveryPreview,
} from "../delivery/index.js";
import type { FileStatus } from "../delivery/owner.js";
import { deliveryProgress } from "../delivery/progress.js";
import type { DeliverySelection } from "../maestro/autonomy.js";
import { check as requireSelection } from "../policies/files.js";
import type { homes } from "../config/local.js";
import type { Journal } from "../storage/journal.js";
import { jsonOutput } from "./output.js";

const quote = (value: unknown) => jsonOutput(String(value));

// The whole change, for a person. Text of the agent cannot control the
// terminal. The notices arrive escaped.
export function previewText(view: DeliveryPreview) {
  return [
    `Delivery ${view.id} of mission ${view.mission}`,
    "commit " + view.commit,
    "parent " + view.base,
    "author " + quote(view.author),
    view.reverts
      ? `Takes back delivery ${view.reverts.delivery}, commit ${view.reverts.commit}`
      : "Accepted runs: " + view.runs.map((r) => r.run).join(", "),
    "",
    "Message",
    ...escaped(view.message)
      .trimEnd()
      .split("\n")
      .map((line) => "    " + line),
    "",
    "Changes",
    escaped(view.diff),
    "Checks",
    ...view.checks.map(
      (c) => `    ${c.id} ${c.status}, exit ${c.exit}, ${c.elapsedMs} ms`,
    ),
    "They ran on the parent plus this change, without your uncommitted files.",
    "Installed dependencies were not compared with the lockfile.",
    view.limits,
    ...(view.notices.length
      ? [
          "",
          "Changed tests and settings make a passed check say less:",
          ...view.notices.map((n) => `    ${n.kind} ${n.path}`),
        ]
      : []),
    ...(view.missionsLeftBehind.length
      ? [
          "",
          "These missions were planned on the parent and cannot continue after the commit: " +
            view.missionsLeftBehind.join(", "),
        ]
      : []),
    "",
    "Reviewed by you, checked by commands. No independent acceptance exists.",
  ].join("\n");
}

// Shows the screen of a decision and asks for its code.
export type Owner = <T>(
  act: (confirmation?: Confirmation) => T,
) => Promise<T | Data>;

function preview(
  db: Journal,
  home: ReturnType<typeof homes>,
  name: string,
  json: boolean,
) {
  const view = previewDelivery(db, home, name);
  if (view.status === "BLOCKED" || json) return view;
  console.log(previewText(view));
}

// One shell word. Git must read it as a path, never as a pattern.
const word = (path: string) =>
  /^[\w./@+-]+$/.test(path) ? path : "'" + path.replace(/'/g, "'\\''") + "'";
const listed = (files: FileStatus[]) =>
  files.map((f) => word(escaped(f.path))).join(" ");
// What the operator can do about a commit that Squadron cannot finish. A
// command that discards content names only files that hold nothing else.
function guidance(name: string, result: Data) {
  if (result.status === "NEEDS_DECISION" && result.reason === "GIT_READ_DENIED")
    return {
      next: [
        "Git visibility is unavailable. Preserve the reservation and review access before inspecting the repository.",
      ],
    };
  if (
    (result.status === "NEEDS_DECISION" &&
      result.reason === "AUTHORIZATION_UNCONFIRMED") ||
    (result.status === "PREVIEW" &&
      result.observed === "UNDECIDED" &&
      ["POLICY_CHANGED", "POLICY_DENIED"].includes(result.reason))
  )
    return {
      next: [
        "The original authorization changed or could not be verified.",
        "Preserve the reservation. Review the journal, project and policies, then inspect the repository for partial effects before deciding how to reconcile.",
      ],
    };
  if (result.reason === "ARTIFACT_UNREADABLE")
    return {
      next: [
        "Preserve the reservation and private files. Restore read access, then inspect the delivery and journal before deciding how to reconcile.",
      ],
    };
  const stopped =
    result.status === "NEEDS_DECISION" ||
    (result.status === "PREVIEW" && result.observed === "UNDECIDED");
  if (!stopped) return {};
  const files: FileStatus[] = result.files;
  const close = `delivery discard --id ${name} --execute, then prepare a new delivery`;
  if (!files.length)
    return {
      next: [
        "No file states were confirmed. Preserve the reservation and inspect the repository and journal before deciding how to reconcile.",
      ],
    };
  const ours = files.filter((f) => f.disk === "CANDIDATE");
  const staged = ours.filter((f) => f.index === "CANDIDATE");
  const written = ours.filter((f) => f.index === "BASE");
  const mixed = files.filter(
    (f) =>
      ![...staged, ...written].includes(f) &&
      (f.disk !== "BASE" || f.index !== "BASE"),
  );
  return {
    next: [
      ...(staged.length
        ? [
            "Files of this delivery are staged. Your last commit may already include them: git show --stat HEAD",
            "Take back those that git status still shows. This discards their content: git --literal-pathspecs restore --source=HEAD --staged --worktree -- " +
              listed(staged),
          ]
        : []),
      ...(written.length
        ? [
            "These files have the text of the delivery but are not staged. Review them with git status and git diff: " +
              listed(written),
          ]
        : []),
      ...(mixed.length
        ? [
            "These files also have a change of yours. No command here touches them. Review them with git diff HEAD and keep what you need: " +
              listed(mixed),
          ]
        : []),
      close,
    ],
  };
}

const succeeded = new Set([
  "PREVIEW",
  "PREPARED",
  "READY",
  "COMMITTED",
  "DISCARDED",
  "REPORTED",
]);

const nameFor = (mission: unknown) => mission + "-" + randomUUID().slice(0, 8);
// An interrupted check says nothing about the change and can start again.
async function check(
  db: Journal,
  home: ReturnType<typeof homes>,
  id: string,
  verify?: () => void,
) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort).once("SIGTERM", abort);
  try {
    return await checkDelivery(
      db,
      home,
      { id, execute: true },
      stop.signal,
      verify,
    );
  } finally {
    process.off("SIGINT", abort).off("SIGTERM", abort);
  }
}

// What mission advance can do for a delivery. The commit is not here, because
// only a code typed for it can confirm one.
export function deliverySteps(
  db: Journal,
  home: ReturnType<typeof homes>,
  { mission, file }: { mission: string; file?: string },
) {
  const view = () => deliveryProgress(db, home, mission);
  const guard = (selection: DeliverySelection, phase: "NONE" | "PREPARED") => {
    const stale = "Stale delivery selection. Review mission status";
    requireSelection(db.seq === selection.sequence, stale);
    const current = view();
    requireSelection(
      selection.phase === phase &&
        current?.phase === phase &&
        current.id === selection.id &&
        current.refusal === null,
      stale,
    );
    selection.verifyConsent();
    requireSelection(db.seq === selection.sequence, stale);
    db.current();
  };
  const prepare = async (selection: DeliverySelection | null) => {
    requireSelection(
      selection && selection.id === null,
      "Missing delivery selection",
    );
    const verify = () => guard(selection, "NONE");
    verify();
    db.project();
    const id = nameFor(mission);
    return prepareDelivery(
      db,
      home,
      { id, mission, file, execute: true },
      verify,
    );
  };
  return {
    view,
    steps: {
      ...(file === undefined ? {} : { PREPARE_DELIVERY: prepare }),
      CHECK_DELIVERY: async (selection: DeliverySelection | null) => {
        requireSelection(selection?.id, "Missing delivery selection");
        const verify = () => guard(selection, "PREPARED");
        verify();
        db.project();
        return check(db, home, selection.id, verify);
      },
    },
  };
}

export async function deliveryCommand(
  db: Journal,
  home: ReturnType<typeof homes>,
  command: string,
  v: Data,
  owner: Owner,
) {
  const execute = v.execute === true;
  const name = String(v.id ?? nameFor(v.mission));
  const request = { id: name, execute };
  const act = async () => {
    switch (command) {
      case "delivery prepare": {
        const { mission, file } = v;
        return prepareDelivery(db, home, { ...request, mission, file });
      }
      case "delivery revert":
        return revertDelivery(db, home, {
          id: "revert-" + randomUUID().slice(0, 8),
          ...{ reverts: name, file: v.file, execute },
        });
      case "delivery check":
        return execute
          ? check(db, home, name)
          : checkDelivery(db, home, request);
      case "delivery commit":
        return execute
          ? owner((confirmation) =>
              confirmDelivery(db, home, name, confirmation),
            )
          : preview(db, home, name, !!v.json);
      case "delivery reconcile":
        return settleDelivery(db, home, request);
      case "delivery discard":
        return discardDelivery(db, home, request);
      default:
        return deliveryStatus(db, v.id);
    }
  };
  const result = await act();
  if (result && !succeeded.has(String(result.status))) process.exitCode = 2;
  if (!result) return;
  let mission: string | undefined;
  if (command === "delivery prepare") {
    if ("mission" in result && typeof result.mission === "string")
      mission = result.mission;
  } else if (
    command !== "delivery status" &&
    (command !== "delivery discard" || execute)
  ) {
    mission = find(db, name)?.mission;
  }
  // A status filter or discard preview ID cannot narrow Git visibility.
  return withoutCommits(
    db,
    {
      ...result,
      ...guidance(name, result),
    },
    mission,
  );
}
