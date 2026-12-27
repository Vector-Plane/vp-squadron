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
import { validate, defaults, type Settings, plan } from "../profiles/index.js";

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
    db.db.close();
  }
}
export function save(d: Draft, state: State) {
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
      const write = (s: State) => {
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
        write(state);
        return;
      }
      const recovering = d.state === "APPLYING" && rawHash() === d.expected;
      check(
        recovering || d.baseline === rawHash(),
        "Settings changed since review. Preserve both versions and restart setup.",
      );
      d.step = stages.length - 1;
      if (!recovering) {
        write("APPLYING");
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
      write("READY");
    } finally {
      db.release(lease);
    }
  } finally {
    db.db.close();
  }
}
export function configuration(command: string, o: Data) {
  const c = currentSettings();
  if (command === "config show")
    return { status: c ? "READY" : "NOT_INITIALIZED", settings: c };
  const old = pending();
  if (command === "config validate" && !o.config)
    return { status: c ? "VALID" : "BLOCKED", checkpoint: old?.state ?? null };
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
  save(applying, "APPLYING");
  return {
    status: applying.state,
    seq: applying.seq,
    digest: applying.expected,
  };
}
