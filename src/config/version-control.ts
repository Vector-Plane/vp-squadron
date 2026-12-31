import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { fields, runGit } from "../delivery/repository.js";
import { decide, withheld } from "../governance/index.js";
import type { Journal } from "../storage/journal.js";

const folder = ".squadron";
// Only fixed product names can appear in diagnostics. Never return arbitrary
// paths from the index, including suffixes appended to the journal name.
const sensitive = [
  "workbench.key",
  "center.key",
  "state.sqlite",
  "state.sqlite-journal",
  "state.sqlite-wal",
  "state.sqlite-shm",
].map((name) => folder + "/" + name);
const examples = [
  ...sensitive,
  folder + "/transfer.yaml",
  folder + "/site/index.html",
];

const inRepository = (path: string): boolean =>
  !!lstatSync(join(path, ".git"), { throwIfNoEntry: false }) ||
  (dirname(path) !== path && inRepository(dirname(path)));

// A read-only observation of the current index, visible untracked files and
// common future paths. No inference about history or arbitrary future paths.
export function versionControl(db: Journal) {
  // Each subprocess can take seconds. Recheck before the next one and before
  // releasing the result. Never turn a policy failure into a Git warning.
  const allowed = () => {
    try {
      db.current();
      return decide(db, "git.read", "repository").decision === "ALLOW";
    } catch {
      return false;
    }
  };
  if (!allowed()) return denied;
  const result = inspect(db.root, allowed);
  return allowed() ? result : denied;
}

function inspect(root: string, allowed: () => boolean) {
  try {
    if (!inRepository(root)) return { status: "NO_REPOSITORY" as const };
    const git = (...args: string[]) =>
      allowed() ? runGit(root, {}, args, "", 4000) : undefined;
    const listed = git("ls-files", "-z", "--", folder);
    if (!listed) return denied;
    if (listed.status !== 0) return unknown;
    const tracked = fields(listed.stdout);
    if (tracked.length) {
      const exposed = sensitive.filter((name) => tracked.includes(name));
      return {
        status: "TRACKED" as const,
        files: tracked.length,
        private: exposed,
        next: exposed.length
          ? "Git tracks the journal or a pairing key. Review git rm -r --cached .squadron to stop tracking and keep the files. Earlier commits still hold them. If pushed, treat the journal as disclosed and rotate affected keys."
          : "Git tracks files of .squadron. Confirm that each one is meant to be shared.",
      };
    }
    const visible = git(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      folder,
    );
    if (!visible) return denied;
    if (visible.status !== 0) return unknown;
    if (visible.stdout.length) return uncovered;
    const ignored = git("check-ignore", "--no-index", "--", ...examples);
    if (!ignored) return denied;
    if (![0, 1].includes(ignored.status ?? -1)) return unknown;
    return ignored.stdout.toString() === examples.join("\n") + "\n"
      ? { status: "IGNORED" as const }
      : uncovered;
  } catch {
    return unknown;
  }
}
const denied = { status: withheld } as const;
const uncovered = {
  status: "NOT_IGNORED" as const,
  next: "Git may include private files. Review your ignore rules. If .squadron/.gitignore is missing, squadron runbook reconcile creates it. Otherwise check for exceptions and use a line containing only *.",
};
const unknown = {
  status: "UNKNOWN" as const,
  next: "Git did not answer. Check with git status that .squadron does not appear before you commit.",
};
