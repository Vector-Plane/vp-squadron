import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { check } from "../policies/files.js";
import { gitAvailable } from "../skills/git.js";

// The same person is the author and the committer.
export interface Identity {
  name: string;
  email: string;
  // Seconds since the epoch, and an offset such as -0300.
  seconds: number;
  offset: string;
}
export interface Blob {
  mode: string;
  oid: string;
}
// Null on the side where the file does not exist.
export interface TouchedFile {
  path: string;
  before: Blob | null;
  after: Blob | null;
}
export interface TreeChange {
  path: string;
  // "000000" when the file is absent on that side.
  oldMode: string;
  newMode: string;
}

// Git refused or could not finish. The message names no path or content.
export class GitFailure extends Error {}
// A withdrawn grant is neither a missing object nor a failed Git command.
export class GitDenied extends Error {
  constructor() {
    super("POLICY_DENIED");
  }
}
// Git gave no answer, so it says nothing about the repository.
export class GitInterrupted extends GitFailure {}
export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new GitFailure(message);
}

// Anything else, such as an option, must never reach a Git command line.
export const objectId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
function object(value: string) {
  ensure(objectId(value), "Invalid object identifier");
  return value;
}

const protective = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  // A shared index would go to the Git directory of the process that writes it.
  "core.splitIndex=false",
  "gc.auto=0",
  "maintenance.auto=false",
];
// Runs Git without hooks, inherited variables, network or the personal settings.
export function runGit(
  cwd: string,
  env: Record<string, string | undefined>,
  args: string[],
  input: string | Buffer = "",
  timeout = 60000,
  settings = protective,
  allowed?: () => boolean,
) {
  check(gitAvailable(), "Approved Git unavailable");
  if (allowed && !allowed()) throw new GitDenied();
  const result = spawnSync(
    "/usr/bin/git",
    ["--no-pager", ...settings.flatMap((s) => ["-c", s]), ...args],
    {
      cwd,
      // Nothing is inherited: a GIT_ variable could redirect every path.
      env: {
        PATH: "/usr/bin:/bin",
        LANG: "C",
        HOME: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_ALLOW_PROTOCOL: "",
        ...env,
      },
      input,
      stdio: ["pipe", "pipe", "ignore"],
      timeout,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (allowed && !allowed()) throw new GitDenied();
  if (result.error || result.signal)
    throw new GitInterrupted("Git operation interrupted");
  return { status: result.status, stdout: result.stdout };
}

export const fields = (data: Buffer) =>
  data.toString("utf8").split("\0").filter(Boolean);
export const line = (data: Buffer) => data.toString("utf8").trim();

interface TreeEntry {
  mode: number;
  oid: string;
}
const directory = 0o40000;
const submodule = 0o160000;
// By name, as bytes. Old trees can have modes that Git no longer writes.
function treeEntries(data: Buffer) {
  const entries = new Map<string, TreeEntry>();
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(0x20, at);
    const end = data.indexOf(0, space);
    ensure(space > at && end > space && end + 20 < data.length, "Bad tree");
    entries.set(data.toString("latin1", space + 1, end), {
      mode: parseInt(data.toString("latin1", at, space), 8),
      oid: data.toString("hex", end + 1, end + 21),
    });
    at = end + 21;
  }
  return entries;
}
// CHANGED: an object is not what its name says, or a new one is missing.
// Otherwise the project lacks this object, which was there before the delivery.
export type Inspection = "INTACT" | "CHANGED" | { missing: string };
class Unfit extends Error {
  constructor(readonly result: Exclude<Inspection, "INTACT">) {
    super();
  }
}

// A repository with its own configuration, index and objects. It reads objects
// of the project through an alternate and never reads the project settings or
// hooks. Its work tree stays empty: every change happens in the index.
export class CandidateRepository {
  readonly #git: string;
  private constructor(
    readonly path: string,
    private readonly allowed: () => boolean,
  ) {
    this.#git = join(path, ".git");
  }
  static create(path: string, projectObjects: string, allowed: () => boolean) {
    // One line of the file. A leading quote or # has a meaning for Git.
    check(
      isAbsolute(projectObjects) && !/[\r\n]/.test(projectObjects),
      "Unsupported project path",
    );
    mkdirSync(path, { mode: 0o700 });
    const repository = new CandidateRepository(path, allowed);
    // An empty template keeps the hooks installed on this machine out.
    repository.#run(["init", "--quiet", "--template=", "--", path]);
    const info = join(repository.#git, "objects/info");
    mkdirSync(info, { recursive: true });
    writeFileSync(join(info, "alternates"), projectObjects + "\n");
    return repository;
  }

  static open(path: string, allowed: () => boolean) {
    const git = lstatSync(join(path, ".git"), { throwIfNoEntry: false });
    ensure(git?.isDirectory(), "Candidate repository missing");
    return new CandidateRepository(path, allowed);
  }

  #attempt(args: string[], input?: string | Buffer, env = {}) {
    const own = { GIT_DIR: this.#git, GIT_WORK_TREE: this.path, ...env };
    const { status, stdout } = runGit(
      this.path, own, args, input, undefined, undefined, this.allowed,
    );
    return status === 0 ? stdout : null;
  }
  #run(args: string[], input?: string | Buffer, env = {}) {
    const output = this.#attempt(args, input, env);
    ensure(output, "Git operation failed: " + args[0]);
    return output;
  }

  // Loads a commit or tree into the index and returns its tree.
  load(revision: string) {
    this.#run(["read-tree", object(revision)]);
    return this.writeTree();
  }
  writeTree() {
    return line(this.#run(["write-tree"]));
  }
  // Git shows an object without comparing it with its name. This reads the
  // objects behind the shown change and compares each one: both commits, and
  // on both sides the trees and files that differ. Older history is not read,
  // so a shallow or partly damaged project can still deliver.
  inspect(base: string, commit: string): Inspection {
    try {
      const before = this.#genuine("commit", base, false);
      const after = this.#genuine("commit", commit, true);
      const [tree, parent] = after.toString("latin1").split("\n");
      if (parent !== "parent " + base) return "CHANGED";
      const root = (text: string) => ({ mode: directory, oid: text.slice(5) });
      this.#compareEntries(
        root(before.toString("latin1").split("\n")[0]!),
        root(tree!),
      );
      return "INTACT";
    } catch (error) {
      if (error instanceof Unfit) return error.result;
      throw error;
    }
  }
  #genuine(type: string, oid: string, added: boolean) {
    const data = this.#attempt(["cat-file", type, object(oid)]);
    if (!data) {
      const absent = this.#attempt(["cat-file", "-e", oid]) === null;
      throw new Unfit(absent && !added ? { missing: oid } : "CHANGED");
    }
    const named = createHash("sha1").update(`${type} ${data.length}\0`);
    if (named.update(data).digest("hex") !== oid) throw new Unfit("CHANGED");
    return data;
  }
  #compareEntries(before?: TreeEntry, after?: TreeEntry) {
    if (before?.oid === after?.oid) return;
    const [old, next] = [before, after].map((entry, side) => {
      if (!entry || entry.mode === submodule) return new Map();
      if (entry.mode === directory)
        return treeEntries(this.#genuine("tree", entry.oid, side === 1));
      this.#genuine("blob", entry.oid, side === 1);
      return new Map();
    }) as [Map<string, TreeEntry>, Map<string, TreeEntry>];
    for (const name of new Set([...old.keys(), ...next.keys()]))
      this.#compareEntries(old.get(name), next.get(name));
  }
  parent(commit: string) {
    const name = object(commit) + "^1^{commit}";
    return line(this.#run(["rev-parse", "--verify", "--quiet", name]));
  }
  touchedFiles(from: string, to: string): TouchedFile[] {
    const rows = fields(
      this.#run([
        ...["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames"],
        ...["--end-of-options", object(from), object(to), "--"],
      ]),
    );
    const side = (mode: string, oid: string) =>
      mode === "000000" ? null : { mode, oid };
    return rows.flatMap((row, i) => {
      if (i % 2) return [];
      const [oldMode, newMode, oldId, newId] = row.slice(1).split(" ");
      return {
        path: rows[i + 1],
        before: side(oldMode, oldId),
        after: side(newMode, newId),
      };
    });
  }
  // The objects that the commit adds to its parent.
  pack(parent: string, commit: string) {
    const range = object(commit) + "\n^" + object(parent) + "\n";
    return this.#run(["pack-objects", "--quiet", "--stdout", "--revs"], range);
  }
  // Name, email and date, as the commit holds them.
  author(commit: string) {
    const data = this.#run(["cat-file", "commit", object(commit)]);
    return /^author (.*)$/m.exec(data.toString("utf8"))![1]!;
  }
  message(commit: string) {
    const data = this.#run(["cat-file", "commit", object(commit)]);
    return data.subarray(data.indexOf("\n\n") + 2);
  }
  tree(commit: string) {
    const name = object(commit) + "^{tree}";
    return line(this.#run(["rev-parse", "--verify", "--quiet", name]));
  }
  // Null when the file does not exist in that commit.
  read(commit: string, path: string) {
    return this.#attempt(["cat-file", "blob", object(commit) + ":" + path]);
  }
  contains(commit: string, path: string) {
    const name = object(commit) + ":" + path;
    return this.#attempt(["cat-file", "-e", name]) !== null;
  }
  // The mode of every file, by path.
  modes(commit: string) {
    const rows = fields(this.#run(["ls-tree", "-r", "-z", object(commit)]));
    return new Map(
      rows.map((row) => [row.slice(row.indexOf("\t") + 1), row.slice(0, 6)]),
    );
  }
  // Writes the files of a commit elsewhere, with an index of their own. The
  // repository itself does not change.
  checkout(commit: string, destination: string, index: string) {
    const env = { GIT_INDEX_FILE: index };
    this.#run(["read-tree", object(commit)], "", env);
    const prefix = "--prefix=" + destination + "/";
    this.#run(["checkout-index", "--all", "--quiet", prefix], "", env);
  }
  // Paths that differ between two commits, or null when one is unavailable.
  moved(from: string, to: string) {
    const names = this.#attempt([
      ...["diff-tree", "-r", "-z", "--name-only", "--no-renames"],
      ...["--end-of-options", object(from), object(to), "--"],
    ]);
    return names && fields(names);
  }
  // Reads the paths of a diff without applying it. Null when it is unreadable.
  // Invalid UTF-8 would make two different names look equal.
  touched(diff: Buffer) {
    const rows = this.#attempt(["apply", "--numstat", "-z"], diff);
    if (!rows || !isUtf8(rows)) return null;
    return fields(rows).map((row) => {
      const [added, , ...path] = row.split("\t");
      return { path: path.join("\t"), binary: added === "-" };
    });
  }
  apply(diff: Buffer) {
    const args = ["apply", "--cached", "--whitespace=nowarn"];
    return this.#attempt(args, diff) !== null;
  }
  changes(from: string): TreeChange[] {
    const rows = fields(this.#compare(from, ["--raw", "-z"]));
    return rows.flatMap((row, i) => {
      if (i % 2) return [];
      const [oldMode, newMode] = row.slice(1).split(" ");
      return { path: rows[i + 1], oldMode, newMode };
    });
  }
  // Must keep the options that the agent run used for the accepted diff.
  diff(from: string) {
    return this.#compare(from, [
      ...["--patch", "--no-textconv", "--binary", "--full-index"],
      ...["--no-color", "--src-prefix=a/", "--dst-prefix=b/"],
    ]);
  }
  #compare(from: string, format: string[]) {
    return this.#run([
      ...["diff-index", "--cached", "--no-renames", "--no-ext-diff"],
      ...[...format, "--end-of-options", object(from), "--"],
    ]);
  }

  // The identifier depends only on these arguments.
  commit(tree: string, parent: string, message: string, who: Identity) {
    const date = who.seconds + " " + who.offset;
    const command = [
      ...["commit-tree", "-p", object(parent), "-F", "-", object(tree)],
    ];
    const commit = line(
      this.#run(command, message, {
        GIT_AUTHOR_NAME: who.name,
        GIT_AUTHOR_EMAIL: who.email,
        GIT_AUTHOR_DATE: "@" + date,
        GIT_COMMITTER_NAME: who.name,
        GIT_COMMITTER_EMAIL: who.email,
        GIT_COMMITTER_DATE: "@" + date,
      }),
    );
    // Git silently drops some characters from a name and may add a header.
    const person = `${who.name} <${who.email}> ${date}`;
    const expected = [
      ...["tree " + tree, "parent " + parent],
      ...["author " + person, "committer " + person, "", message],
    ].join("\n");
    ensure(
      this.#run(["cat-file", "commit", object(commit)]).equals(
        Buffer.from(expected),
      ),
      "Git changed the author, dates or message of the commit",
    );
    return commit;
  }
}
