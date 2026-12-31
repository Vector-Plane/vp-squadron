import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ChatTools } from "../../domain/chat.js";
import { storable } from "../../domain/record.js";
import { readings } from "../../policies/disclosure.js";
import { check, digest } from "../../policies/files.js";
import { isProtected, isProtectedFile } from "../../policies/protected.js";
import { toolsState } from "./chat-copy.js";
import { escaped } from "./execution.js";
import { holdsSecret } from "./inspection.js";
import { PrivateRepository } from "./repository.js";
import {
  files,
  hides,
  maxChanges,
  maxFiles,
  maxTreeBytes,
  outside,
  unreadableName,
  type Change,
} from "./workspace.js";

// Reads the copy of a chat once and judges those bytes. The chat may still be
// running, so the diff comes from what was read here and never from the copy.

const maxNames = 20;
// The editor and the chat can keep their own files there. They stay out of the
// diff, and only their names are recorded.
const clientFolders = [".claude", ".cursor", ".vscode"];

export interface Fix {
  code: string;
  names?: string[];
  more?: number;
}
export interface Returned {
  fixes: Fix[];
  changes: Change[];
  diff: Buffer | null;
  // Escaped, at most 20.
  clientFiles: string[];
}

const at = (path: string) => lstatSync(path, { throwIfNoEntry: false });

class Reading {
  readonly found = new Map<string, string[]>();
  readonly names = new Set<string>();
  readonly clientFiles: string[] = [];
  #bytes = 0;
  constructor(
    private readonly copy: string,
    // Where the read bytes are kept for the comparison.
    private readonly kept: string,
    private readonly given: ReadonlySet<string>,
    private readonly allowed: string[],
    private readonly tools: string,
  ) {}
  add(code: string, ...names: string[]) {
    this.found.set(code, [...(this.found.get(code) ?? []), ...names]);
  }
  // Follows no link and opens no file.
  #client(directory: string) {
    for (const entry of readdirSync(join(this.copy, directory), {
      withFileTypes: true,
    })) {
      if (this.clientFiles.length >= maxNames) return;
      const path = directory + "/" + entry.name;
      if (path === this.tools) continue;
      this.clientFiles.push(holdsSecret(path) ? "REDACTED" : escaped(path));
      if (entry.isDirectory()) this.#client(path);
    }
  }
  // The task was given a file in this folder.
  #holds(folder: string) {
    return [...this.given].some((name) => name.startsWith(folder + "/"));
  }
  #leads(path: string) {
    return [...this.allowed, ...this.given].some(
      (name) =>
        name === path ||
        name.startsWith(path + "/") ||
        path.startsWith(name + "/"),
    );
  }
  walk(directory = "") {
    const entries = readdirSync(join(this.copy, directory), "buffer");
    for (const name of entries) {
      const entry = name.toString();
      const path = directory + entry;
      // The decoded form of an invalid name can open a different file.
      if (!Buffer.from(entry).equals(name)) {
        this.add("UNSUPPORTED_FILE_NAME", path);
        continue;
      }
      if (path === this.tools) continue;
      if (holdsSecret(path)) this.add("SECRET_FOUND");
      this.#entry(path, entry, !directory);
      if (this.found.has("TOO_LARGE")) return;
    }
  }
  #entry(path: string, entry: string, top: boolean) {
    const absolute = join(this.copy, path);
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      if (holdsSecret(readlinkSync(absolute))) this.add("SECRET_FOUND");
      return this.add("UNSAFE_FILE_TYPE", path);
    }
    const folder = stat.isDirectory();
    if (top && folder && clientFolders.includes(entry) && !this.#holds(path))
      return this.#client(path);
    // One name for a whole folder that cannot be returned.
    const shown = folder ? path + "/" : path;
    if (entry.startsWith(".")) return this.add("HIDDEN_NAME", shown);
    if (folder && !this.#leads(path))
      return this.add("PATH_OUTSIDE_SCOPE", shown);
    if (folder && isProtected(path) && !this.#holds(path))
      return this.add("PROTECTED_PATH", shown);
    if (folder) return this.walk(path + "/");
    if (!stat.isFile() || stat.nlink !== 1)
      return this.add("UNSAFE_FILE_TYPE", path);
    if (this.names.size >= maxFiles) return this.add("TOO_LARGE");
    // Never waits, even if a pipe has taken the place of the file.
    const fd = openSync(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const now = fstatSync(fd);
      if (!now.isFile()) return this.add("UNSAFE_FILE_TYPE", path);
      this.#bytes += now.size;
      if (this.#bytes > maxTreeBytes) return this.add("TOO_LARGE");
      const target = join(this.kept, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, readFileSync(fd), {
        flag: "wx",
        mode: now.mode & 0o100 ? 0o700 : 0o600,
      });
      this.names.add(path);
    } finally {
      closeSync(fd);
    }
  }
}

const nothing = { changes: [], diff: null, clientFiles: [] };

interface Task {
  root: string;
  directory: string;
  base: string;
  accepted: Buffer[];
  selected: string[];
  allowed: string[];
  protect: string[];
  tools: ChatTools;
  // Called between the longer steps, to keep the journal.
  beat: () => void;
}

const listed = (found: Map<string, string[]>) => {
  let left = maxNames;
  return [...found].map(([code, all]): Fix => {
    const names = all.slice(0, left).map(escaped);
    left -= names.length;
    const more = all.length - names.length;
    return {
      code,
      ...(names.length ? { names } : {}),
      ...(more ? { more } : {}),
    };
  });
};

export function readCopy(task: Task): Returned {
  const { root, directory, base, accepted, selected, allowed, tools } = task;
  const copy = join(directory, "workspace");
  const place = join(directory, "returned");
  rmSync(place, { recursive: true, force: true });
  mkdirSync(place, { mode: 0o700 });
  try {
    // The starting point first, in its own repository.
    const start = join(place, "start");
    const kept = join(place, "kept");
    for (const folder of [start, kept]) mkdirSync(folder, { mode: 0o700 });
    const source = new PrivateRepository(
      ...([root, join(place, "first"), base, start] as const),
    );
    for (const diff of accepted)
      check(source.add(diff), "Accepted diff does not apply");
    source.checkout(selected);
    task.beat();
    const before = files(start);
    const hidden = [...source.tree().keys()].filter(
      (path) => !before.has(path),
    );

    const reading = new Reading(
      ...([copy, kept, new Set(before.keys()), allowed, tools.path] as const),
    );
    const state = toolsState(copy, tools);
    if (state === "OTHER") reading.add("MCP_CONFIG_CHANGED", tools.path);
    if (at(copy)?.isDirectory()) reading.walk();
    else reading.add("COPY_MISSING");
    task.beat();
    const after = files(kept);
    const changes: Change[] = [];
    // A name that was already refused as a link or a hidden one is no deletion.
    const refused = new Set([...reading.found.values()].flat());
    for (const path of [
      ...new Set([...before.keys(), ...after.keys()]),
    ].sort()) {
      const old = before.get(path),
        now = after.get(path);
      if (old?.mark === now?.mark || (!now && refused.has(path))) continue;
      changes.push({
        path,
        change: !old ? "ADDED" : now ? "MODIFIED" : "DELETED",
      });
      if (outside(path, allowed)) reading.add("PATH_OUTSIDE_SCOPE", path);
      if (hides(path, hidden)) reading.add("HIDDEN_PATH", path);
      if (isProtectedFile(path, task.protect))
        reading.add("PROTECTED_PATH", path);
      // The journal has to accept every name.
      if (unreadableName(path) || !storable([path]))
        reading.add("UNSUPPORTED_FILE_NAME", path);
      if (now)
        for (const text of readings(readFileSync(join(kept, path))))
          if (holdsSecret(text)) reading.add("SECRET_FOUND");
    }
    if (changes.length > maxChanges) reading.add("TOO_MANY_CHANGES");
    const { clientFiles, found } = reading;
    // Where it was found would help to hide it, so nothing says it.
    if (found.has("SECRET_FOUND"))
      return { ...nothing, fixes: [{ code: "SECRET_FOUND" }] };
    if (found.size || !changes.length)
      return { fixes: listed(found), changes, diff: null, clientFiles };
    const names = changes.map(({ path }) => path);
    const end = new PrivateRepository(
      ...([root, join(place, "second"), base, kept] as const),
    );
    for (const diff of accepted)
      check(end.add(diff), "Accepted diff does not apply");
    end.stage(names);
    task.beat();
    // Attributes can hide a change from Git. Its answer must match the bytes.
    const complete = end.changed().sort().join("\0") === names.join("\0");
    const diff = end.diff();
    return complete && digest(diff)
      ? { fixes: [], changes, diff, clientFiles }
      : {
          fixes: [{ code: "DIFF_INCOMPLETE" }],
          changes,
          diff: null,
          clientFiles,
        };
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
}
