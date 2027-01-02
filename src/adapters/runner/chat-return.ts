import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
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
import {
  check,
  digest,
  readBounded,
  unchangedFile,
} from "../../policies/files.js";
import { isProtected, isProtectedFile } from "../../policies/protected.js";
import { toolsState } from "./chat-copy.js";
import { escaped } from "./execution.js";
import { holdsSecret } from "./inspection.js";
import { GitLimit, PrivateRepository } from "./repository.js";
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
const maxBatchBytes = 16 * 1024 * 1024;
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
    private readonly renew: () => void,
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
      this.renew();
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
    const stat = lstatSync(absolute, { bigint: true });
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
    if (!stat.isFile() || stat.nlink !== 1n)
      return this.add("UNSAFE_FILE_TYPE", path);
    if (this.names.size >= maxFiles) return this.add("TOO_LARGE");
    const remaining = maxTreeBytes - this.#bytes;
    if (stat.size > remaining) return this.add("TOO_LARGE");
    // The descriptor must still match the observed file before and after
    // the bounded read. Never charge a smaller size than the bytes copied.
    const data = readBounded(absolute, remaining, stat);
    check(
      unchangedFile(stat, lstatSync(absolute, { bigint: true })),
      "Chat file changed during comparison",
    );
    this.#bytes += data.length;
    const target = join(this.kept, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, {
      flag: "wx",
      mode: stat.mode & 0o100n ? 0o700 : 0o600,
    });
    this.names.add(path);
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
  authorize: () => void;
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

// A single file cannot be split across Git commands. Larger files go alone,
// and deletions have no bytes to stage.
function* batches(kept: string, paths: string[]) {
  let batch: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    const size = at(join(kept, path))?.size ?? 0;
    if (batch.length && bytes + size > maxBatchBytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(path);
    bytes += size;
  }
  if (batch.length) yield batch;
}

function comparison(end: PrivateRepository) {
  try {
    return end.diff();
  } catch (error) {
    if (error instanceof GitLimit && error.limit === "SIZE") return null;
    throw error;
  }
}

export function readCopy(task: Task): Returned {
  const { root, directory, base, accepted, selected, allowed, tools } = task;
  let renewed = -Infinity;
  const renew = (force = false) => {
    if (!force && performance.now() - renewed < 3000) return;
    task.beat();
    renewed = performance.now();
  };
  const authorize = () => {
    renew();
    task.authorize();
  };
  authorize();
  const copy = join(directory, "workspace");
  // A reader that loses its lease can only remove its own comparison.
  const place = mkdtempSync(join(directory, "returned-"));
  try {
    // The starting point first, in its own repository.
    const start = join(place, "start");
    const kept = join(place, "kept");
    for (const folder of [start, kept]) mkdirSync(folder, { mode: 0o700 });
    const source = new PrivateRepository(
      ...([root, join(place, "first"), base, start] as const),
      authorize,
    );
    for (const diff of accepted)
      check(source.add(diff), "Accepted diff does not apply");
    source.checkout(selected);
    renew(true);
    const before = files(start, () => renew());
    const hidden = [...source.tree().keys()].filter(
      (path) => !before.has(path),
    );

    const reading = new Reading(
      ...([copy, kept, new Set(before.keys()), allowed, tools.path] as const),
      renew,
    );
    const state = toolsState(copy, tools);
    if (state === "OTHER") reading.add("MCP_CONFIG_CHANGED", tools.path);
    if (at(copy)?.isDirectory()) reading.walk();
    else reading.add("COPY_MISSING");
    renew(true);
    const after = files(kept, () => renew());
    const changes: Change[] = [];
    // A name that was already refused as a link or a hidden one is no deletion.
    const refused = new Set([...reading.found.values()].flat());
    for (const path of [
      ...new Set([...before.keys(), ...after.keys()]),
    ].sort()) {
      renew();
      const old = before.get(path),
        now = after.get(path);
      if (old?.mark === now?.mark || (!now && refused.has(path))) continue;
      // Deleted paths are absent from the copy walk. Removed bytes may
      // appear in patch context or in a binary patch.
      if (holdsSecret(path) || (old?.kind === "link" && holdsSecret(old.mark)))
        reading.add("SECRET_FOUND");
      if (old?.kind === "file") {
        for (const text of readings(readFileSync(join(start, path))))
          if (holdsSecret(text)) reading.add("SECRET_FOUND");
        renew();
      }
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
      if (now) {
        for (const text of readings(readFileSync(join(kept, path))))
          if (holdsSecret(text)) reading.add("SECRET_FOUND");
        renew();
      }
    }
    if (changes.length > maxChanges) reading.add("TOO_MANY_CHANGES");
    const { clientFiles, found } = reading;
    authorize();
    // Where it was found would help to hide it, so nothing says it.
    if (found.has("SECRET_FOUND"))
      return { ...nothing, fixes: [{ code: "SECRET_FOUND" }] };
    if (found.size || !changes.length)
      return { fixes: listed(found), changes, diff: null, clientFiles };
    const names = changes.map(({ path }) => path);
    const end = new PrivateRepository(
      ...([root, join(place, "second"), base, kept] as const),
      authorize,
    );
    for (const diff of accepted)
      check(end.add(diff), "Accepted diff does not apply");
    for (const batch of batches(kept, names)) {
      end.stage(batch);
      renew(true);
    }
    // Attributes can hide a change from Git. Its answer must match the bytes.
    const complete = end.changed().sort().join("\0") === names.join("\0");
    const diff = comparison(end);
    renew(true);
    task.authorize();
    if (!diff)
      return {
        fixes: [{ code: "TOO_LARGE" }],
        changes,
        diff: null,
        clientFiles,
      };
    if (holdsSecret(diff.toString("utf8")))
      return { ...nothing, fixes: [{ code: "SECRET_FOUND" }] };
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
