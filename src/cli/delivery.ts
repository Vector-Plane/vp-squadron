import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Data } from "../domain/record.js";
import { escaped } from "../delivery/checks.js";
import {
  checkDelivery,
  confirmDelivery,
  deliveryDirectory,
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
    "Confirmation code: " + view.confirm,
  ].join("\n");
}

// An ended input is an empty answer, which confirms nothing.
const ask = (question: string) =>
  new Promise<string>((done) => {
    const { stdin: input, stdout: output } = process;
    const lines = createInterface({ input, output });
    let answer = "";
    lines.once("close", () => done(answer));
    lines.question(question, (text) => {
      answer = text.trim();
      lines.close();
    });
  });

async function commit(
  db: Journal,
  home: ReturnType<typeof homes>,
  name: string,
  { execute, json, interactive }: Record<string, boolean>,
) {
  if (execute && !interactive)
    return {
      status: "BLOCKED",
      reason: "TERMINAL_REQUIRED",
      detail:
        "Type the code in an interactive terminal, without CI, --json or --non-interactive",
    };
  const view = previewDelivery(db, home, name);
  if (view.status === "BLOCKED" || json) return view;
  console.log(previewText(view));
  if (!execute) return;
  const typed = await ask(
    "Type the code to put this commit in your current branch, or press Enter to stop.\n> ",
  );
  if (!typed) return { status: "BLOCKED", reason: "NOT_CONFIRMED" };
  return confirmDelivery(db, home, view, typed);
}

// One shell word. Git must read it as a path, never as a pattern.
const word = (path: string) =>
  /^[\w./@+-]+$/.test(path) ? path : "'" + path.replace(/'/g, "'\\''") + "'";
const listed = (files: FileStatus[]) =>
  files.map((f) => word(escaped(f.path))).join(" ");
// What the operator can do about a commit that Squadron cannot finish. A
// command that discards content names only files that hold nothing else.
function guidance(name: string, directory: () => string, result: Data) {
  if (result.reason === "ARTIFACT_UNREADABLE")
    return {
      next: [
        "Repeat the command. Nothing was recorded",
        `If it stays, move this directory to another place and repeat: ${word(escaped(directory()))}. The reason is then ARTIFACT_MISSING, and the delivery can be discarded`,
      ],
    };
  const stopped =
    result.status === "NEEDS_DECISION" ||
    (result.status === "PREVIEW" && result.observed === "UNDECIDED");
  if (!stopped) return {};
  const files: FileStatus[] = result.files;
  const close = `delivery discard --id ${name} --execute, then prepare a new delivery`;
  if (!files.length)
    return { next: ["Check git status for files of this delivery", close] };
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
async function check(db: Journal, home: ReturnType<typeof homes>, id: string) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort).once("SIGTERM", abort);
  try {
    return await checkDelivery(db, home, { id, execute: true }, stop.signal);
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
  const prepare = async () => {
    db.project();
    const id = nameFor(mission);
    return prepareDelivery(db, home, { id, mission, file, execute: true });
  };
  return {
    view,
    steps: {
      ...(file === undefined ? {} : { PREPARE_DELIVERY: prepare }),
      CHECK_DELIVERY: async () => {
        db.project();
        return check(db, home, String(view()?.id));
      },
    },
  };
}

export async function deliveryCommand(
  db: Journal,
  home: ReturnType<typeof homes>,
  command: string,
  v: Data,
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
        return commit(db, home, name, {
          execute,
          json: !!v.json,
          interactive:
            !!process.stdin.isTTY &&
            !!process.stdout.isTTY &&
            !process.env.CI &&
            !v.json &&
            !v["non-interactive"],
        });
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
  return (
    result && {
      ...result,
      ...guidance(name, () => deliveryDirectory(home, db.root, name), result),
    }
  );
}
