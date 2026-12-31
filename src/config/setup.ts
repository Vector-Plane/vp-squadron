import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  currentSettings,
  homes,
  privateDirectory,
  settingsPath,
  rawHash,
  readInput,
  version,
} from "./local.js";
import { layout, Journal } from "../storage/journal.js";
import { atomic, safe, check, digest } from "../policies/files.js";
import { yaml, type Data } from "../domain/record.js";
import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Screen,
  type Unconfirmed,
} from "../domain/confirmation.js";
import {
  validate,
  defaults,
  limits,
  type Settings,
  plan,
} from "../profiles/index.js";

const path = "installation/setup.yaml";
const setupRoot = () => privateDirectory(join(homes().state, "setup"));
export const stages = [
  "DIAGNOSING",
  "PROFILE_SELECTION",
  "INTEGRATIONS",
  "WORKSPACE",
  "POLICIES",
  "VALIDATING",
  "REVIEW_REQUIRED",
] as const;
type State =
  (typeof stages)[number] | "PARTIAL" | "APPLYING" | "READY" | "CANCELLED";
export interface Draft {
  state: State;
  proposed: Settings;
  previous: Settings | null;
  baseline: string | null;
  expected: string;
  step: number;
  mode: string;
  seq: number;
  // Present when the owner typed the code for these exact settings.
  confirmation?: "TYPED_IN_TERMINAL";
}
export function proposal(c: Settings, mode: string, seq: number): Draft {
  const baseline = rawHash(),
    previous = currentSettings();
  check(rawHash() === baseline, "Setup changed. Review again.");
  return {
    state: "DIAGNOSING",
    proposed: validate(c),
    previous,
    baseline,
    expected: digest(yaml(c)),
    step: 0,
    mode,
    seq,
  };
}
export function preview(d: Draft) {
  return {
    status: "REVIEW_REQUIRED",
    profile: plan(d.proposed),
    previous: d.previous,
    proposed: d.proposed,
    from: d.baseline,
    to: digest(yaml(d.proposed)),
    changes: [
      "Private user state / squadron/setup (SQLite journal and YAML checkpoints)",
      "Private user config / squadron/settings.yaml (atomic replacement)",
    ],
    excluded: ["Project files", "Login", "Services", "PATH", "Provider calls"],
  };
}
export function pending(): Draft | null {
  const root = setupRoot();
  if (!existsSync(safe(root, ".squadron/state.sqlite"))) return null;
  const db = new Journal(root, false, true);
  try {
    const row = db.records.get(path);
    if (!db.seq) return null;
    check(
      row?.kind === "Operation",
      "Unknown setup journal. Preserve it and run doctor.",
    );
    const d = row.spec as Draft;
    validate(d.proposed);
    if (d.previous) validate(d.previous);
    check(
      Number.isInteger(d.step) &&
        stages[d.step] &&
        [...stages, "APPLYING", "PARTIAL", "CANCELLED", "READY"].includes(
          d.state,
        ) &&
        d.seq === db.seq &&
        d.expected === digest(yaml(d.proposed)),
      "Unrecognized setup checkpoint",
    );
    return { ...d, seq: db.seq };
  } finally {
    db.close();
  }
}
// Records a draft. Only applySetup may change the settings.
export const save = (d: Draft, state: Exclude<State, "APPLYING" | "READY">) =>
  write(d, state);
function write(d: Draft, state: State) {
  const root = privateDirectory(setupRoot(), true);
  layout(root);
  const db = new Journal(root, true);
  try {
    const lease = db.lease(randomUUID(), 30000);
    try {
      db.reload();
      check(
        db.seq === d.seq,
        "Another setup advanced. Reopen before applying.",
      );
      if (db.seq) db.project(true);
      const record = (s: State) => {
        d.state = s;
        d.expected = digest(yaml(validate(d.proposed)));
        db.commit(
          [
            db.change(
              path,
              "Operation",
              "local-setup",
              {
                ...d,
                seq: db.seq + 1,
                steps: [...stages],
                completed: stages.slice(
                  0,
                  s === "READY" ? stages.length : d.step,
                ),
                version: 1,
                distribution: version,
                status: s,
                consent: ["READY", "APPLYING"].includes(s) ? d.expected : null,
                effects: s === "READY" ? ["settings.yaml"] : [],
                next:
                  s === "READY"
                    ? "Open console"
                    : "Review setup before resuming",
              },
              "SETUP_" + s,
            ),
          ],
          lease,
        );
        d.seq = db.seq;
      };
      if (state !== "APPLYING") {
        check(state !== "READY", "Use reviewed apply");
        record(state);
        return;
      }
      const recovering = d.state === "APPLYING" && rawHash() === d.expected;
      check(
        recovering || d.baseline === rawHash(),
        "Settings changed since review. Preserve both versions and restart setup.",
      );
      d.step = stages.length - 1;
      if (!recovering) {
        record("APPLYING");
        privateDirectory(homes().config, true);
        db.transaction(() => {
          db.heartbeat(lease, 30000);
          check(rawHash() === d.baseline, "Settings changed. Review again.");
          atomic(settingsPath(), yaml(d.proposed));
        });
      }
      check(
        rawHash() === d.expected,
        "Unexpected settings change. Reconcile manually.",
      );
      currentSettings();
      record("READY");
    } finally {
      db.release(lease);
    }
  } finally {
    db.close();
  }
}
// The first settings of this user, set in a folder without a project, replace
// nothing. Neither does the end of a change that the owner already confirmed.
export function needsCode(d: Draft, command: string, root: string) {
  if (rawHash() === d.expected) return false;
  if (d.state === "APPLYING" && d.confirmation) return false;
  return !(command === "setup" && d.previous === null && newProject(root));
}
const newProject = (root: string) =>
  ![".squadron", "runbook"].some((name) => existsSync(join(root, name)));
// The settings belong to every project of the account. A new project that asks
// for no value of its own takes them as they are.
export const keepsSettings = (current: Settings | null, root: string) =>
  !!current && newProject(root);
export const keptSettings =
  "The existing settings were kept. To change them for all projects, use squadron config apply --config FILE.yaml --execute.";
function settingsScreen(d: Draft, command: string): Screen {
  const { previous, proposed } = d;
  const lines = Object.entries(proposed).flatMap(([key, value]) => {
    const old = previous?.[key as keyof Settings];
    return old === value ? [] : [`${key}: ${old ?? "not set"} -> ${value}`];
  });
  const denied = (c: Settings | null) =>
    (c && limits(c).deny.join(", ")) || "nothing";
  return {
    command,
    subject: digest(JSON.stringify([d.baseline, d.expected])),
    answer: "apply",
    facts: {
      "settings file": settingsPath(),
      "applies to": "Every project of this user account",
      "current digest": d.baseline ?? "No settings yet",
      "new digest": d.expected,
      "forbidden now": denied(previous),
      "forbidden after": denied(proposed),
      effect: "Replaces the settings file. Nothing is started",
    },
    texts: [
      { title: "What changes", text: lines.join("\n") || "Only the layout" },
      { title: "The whole new settings", text: yaml(proposed) },
    ],
  };
}
// Changes the settings, or returns the screen that the owner has to confirm.
export function applySetup(
  d: Draft,
  command: string,
  root: string,
  confirmation?: Confirmation,
): Unconfirmed | null {
  const now = rawHash();
  check(
    d.baseline === now || (d.state === "APPLYING" && now === d.expected),
    "Settings changed since review. Preserve both versions and restart setup.",
  );
  if (needsCode(d, command, root)) {
    const open = unconfirmed(settingsScreen(d, command), confirmation);
    if (open) return open;
    Object.assign(d, typedInTerminal);
  }
  write(d, "APPLYING");
  return null;
}
export function configuration(
  command: string,
  o: Data,
  root: string,
  confirmation?: Confirmation,
) {
  const c = currentSettings();
  if (command === "config show")
    return { status: c ? "READY" : "NOT_INITIALIZED", settings: c };
  const old = pending();
  if (command === "config validate" && !o.config)
    return { status: c ? "VALID" : "BLOCKED", checkpoint: old?.state ?? null };
  if (
    command === "setup" &&
    !o.config &&
    o.quick &&
    old?.state !== "APPLYING" &&
    keepsSettings(c, root)
  )
    return { status: "UNCHANGED", detail: keptSettings, settings: c };
  const candidate =
    command === "config restore"
      ? old?.previous
      : o.config
        ? readInput(o.config)
        : o.quick
          ? defaults()
          : null;
  check(
    candidate,
    "Specify --config FILE.yaml or --quick. Restore requires previous settings.",
  );
  if (command === "config validate")
    return { status: "VALID", settings: candidate };
  const d = proposal(candidate, "declarative", old?.seq ?? 0);
  if (command === "config restore")
    check(
      old?.state === "READY" && old.expected === d.baseline,
      "Restore needs a matching READY checkpoint. Preserve settings and reconcile pending or external changes first.",
    );
  if (!o.execute || command === "config plan") return preview(d);
  check(
    !old ||
      ["READY", "CANCELLED"].includes(old.state) ||
      (old.state === "APPLYING" && old.expected === d.expected),
    "Pending setup. Resume from an interactive terminal.",
  );
  if (old?.state === "READY" && d.expected === rawHash())
    return { status: "UNCHANGED" };
  const applying = old?.state === "APPLYING" ? old : d;
  const open = applySetup(applying, command, root, confirmation);
  if (open) return open;
  return {
    status: applying.state,
    seq: applying.seq,
    digest: applying.expected,
  };
}
