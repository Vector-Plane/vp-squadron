import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { privateDirectory } from "../../config/local.js";
import type { ChatChange, ChatTools } from "../../domain/chat.js";
import { check, digest } from "../../policies/files.js";
import { PrivateRepository } from "./repository.js";
import { preparing } from "./workspace.js";

// The separate copy of a task for an editor chat, and the file in it that names
// the tools of that task. The copy has no repository, so nothing in it points to
// the Git of the project.

const cli = fileURLToPath(new URL("../../cli/index.js", import.meta.url));
// The tools serve one run only. The key is never in this file.
export const toolsText = (project: string, run: string) =>
  JSON.stringify(
    {
      mcpServers: {
        squadron: {
          type: "stdio",
          command: process.execPath,
          args: [cli, "mcp", "serve", "--chat", run, "--target", project],
        },
      },
    },
    null,
    2,
  ) + "\n";

const at = (path: string) => lstatSync(path, { throwIfNoEntry: false });
export const copyOf = (directory: string) => join(directory, "workspace");

// OTHER: anything that is not exactly the recorded file, also when a folder on
// the way is a link. It is never followed, changed or removed.
export function toolsState(copy: string, tools: Omit<ChatTools, "client">) {
  const folder = dirname(join(copy, tools.path));
  if (folder !== copy) {
    const stat = at(folder);
    if (!stat) return "ABSENT";
    if (!stat.isDirectory()) return "OTHER";
  }
  const file = join(copy, tools.path);
  const stat = at(file);
  if (!stat) return "ABSENT";
  return stat.isFile() &&
    stat.size <= 65536 &&
    digest(readFileSync(file)) === tools.digest
    ? "SAME"
    : "OTHER";
}

// Complete or absent, and never over something that is there.
function place(directory: string, copy: string, path: string, text: string) {
  const file = join(copy, path);
  const draft = join(directory, "tools");
  rmSync(draft, { force: true });
  writeFileSync(draft, text, { flag: "wx", mode: 0o600, flush: true });
  try {
    if (dirname(file) !== copy && !at(dirname(file))) mkdirSync(dirname(file));
    linkSync(draft, file);
  } finally {
    unlinkSync(draft);
  }
}

// The first path that holds something other than one of its recorded files.
export function changedTools(copy: string, recorded: ChatTools[]) {
  const state = (tools: ChatTools) => toolsState(copy, tools);
  return recorded.find(
    ({ path }) =>
      !recorded.some((t) => t.path === path && state(t) !== "OTHER"),
  )?.path;
}

// Moves the tools of a copy. It can repeat after a stop at any point. Returns
// the path that holds something else, which stays as it is.
export function moveTools(
  directory: string,
  { from, to }: ChatChange,
  text: string,
) {
  const copy = copyOf(directory);
  const changed = changedTools(copy, from ? [from, to] : [to]);
  if (changed) return changed;
  const moved = from && (from.path !== to.path || from.digest !== to.digest);
  if (moved && toolsState(copy, from) === "SAME") {
    const file = join(copy, from.path);
    unlinkSync(file);
    if (dirname(file) !== copy)
      try {
        rmdirSync(dirname(file));
      } catch {
        // The chat keeps something else there.
      }
  }
  if (toolsState(copy, to) === "ABSENT") place(directory, copy, to.path, text);
  // A stop right after the link leaves it.
  rmSync(join(directory, "tools"), { force: true });
  return toolsState(copy, to) === "SAME" ? null : to.path;
}

// Built beside its place and renamed when it is complete, so a copy that a chat
// can open always has all of its files.
export function buildCopy(
  { root, directory, base }: { root: string; directory: string; base: string },
  accepted: Buffer[],
  selected: string[],
  tools: ChatTools,
  text: string,
  authorize: () => void,
) {
  authorize();
  const draft = join(directory, preparing);
  const repository = join(directory, "repository");
  privateDirectory(dirname(directory), true);
  privateDirectory(directory, true);
  for (const left of [draft, repository])
    rmSync(left, { recursive: true, force: true });
  mkdirSync(draft, { mode: 0o700 });
  const source = new PrivateRepository(
    root,
    repository,
    base,
    draft,
    authorize,
  );
  for (const diff of accepted)
    check(source.add(diff), "Accepted diff does not apply");
  source.checkout(selected);
  authorize();
  place(directory, draft, tools.path, text);
  rmSync(repository, { recursive: true, force: true });
  authorize();
  renameSync(draft, copyOf(directory));
}
