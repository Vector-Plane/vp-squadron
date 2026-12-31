import type { Surface } from "./contracts.js";
import { lazySchema } from "../policies/schema.js";
import { readFileSync } from "node:fs";
import { safe, pkg, check, digest } from "../policies/files.js";
import { load } from "../domain/record.js";
import { decide, policy } from "../governance/index.js";
import { inspectGit, defaults } from "../skills/git.js";
import type { Journal } from "../storage/journal.js";
import { snapshot } from "./state.js";
import { surfaces } from "./surfaces.js";
import { squadView } from "../squad/index.js";

const valid = lazySchema<Surface>(
  JSON.parse(
    readFileSync(safe(pkg, "schemas/workbench-surface.schema.json"), "utf8"),
  ),
);
const seen = new Set<string>();
const views = Object.entries(surfaces).map(([id, pin]) => {
  const file = safe(pkg, "config/ui/" + id + ".yaml");
  check(digest(readFileSync(file)) === pin, "UI registry requires review");
  const view = load(file);
  if (!valid(view)) throw Error("Invalid surface contract");
  check(
    view.dependencies.every((id: string) => seen.has(id)),
    "UI dependencies must precede consumers",
  );
  seen.add(id);
  check(view.id === id && view.route === "#" + id, "Invalid route");
  return view;
});
export function workbenchView(db: Journal, enableLive = false) {
  const state = snapshot(db);
  const enabled = new Set<string>();
  const modules = views.filter((view) => {
    if (view.id === "sharing" && !enableLive) return false;
    if (
      decide(db, view.permission, "control-center").decision !== "ALLOW" ||
      view.dependencies.some((id: string) => !enabled.has(id))
    )
      return false;
    enabled.add(view.id);
    return true;
  });
  const { maxParallel, maxWallMs, maxAttempts } = policy(db);
  return {
    ...state,
    ...squadView(db, state.missions),
    modules,
    budgets: { maxParallel, maxWallMs, maxAttempts },
    sharing: enabled.has("sharing"),
  };
}
export function gitSummary(db: Journal) {
  check(
    decide(db, "git.read", "repository").decision === "ALLOW",
    "Access denied",
  );
  try {
    const s = inspectGit(db, "git status", {}, defaults);
    if ("staged" in s)
      return {
        status: "OBSERVED",
        branch:
          typeof s.branch === "string" && /^[\w.-]{1,60}$/.test(s.branch)
            ? s.branch
            : "WITHHELD",
        staged: s.staged,
        unstaged: s.unstaged,
        untracked: s.untracked,
        unmerged: s.unmerged,
      };
  } catch {
    /* No exposed tool output */
  }
  return { status: "UNAVAILABLE" };
}
