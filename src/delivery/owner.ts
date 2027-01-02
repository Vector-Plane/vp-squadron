import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import {
  ensure,
  fields,
  line,
  runGit,
  type Blob,
  type TouchedFile,
} from "./repository.js";

export type FileState = "BASE" | "CANDIDATE" | "MISSING" | "OTHER";
export interface FileStatus {
  path: string;
  disk: FileState;
  index: Exclude<FileState, "MISSING">;
}

const same = (left: Blob | null, right: Blob | null) =>
  left?.mode === right?.mode && left?.oid === right?.oid;
const maxFileBytes = 32 * 1024 * 1024;
const stepMs = 10000;

// The repository of the owner. Only land and advance change what the owner
// sees. Neither can discard a change that the owner has made.
export class OwnerRepository {
  constructor(
    readonly root: string,
    // Private directory. Each landing gets its own HEAD in it.
    private readonly landing: string,
    private readonly allowed: () => boolean,
  ) {}
  #git(args: string[], input?: string | Buffer, env = {}) {
    return runGit(
      this.root,
      { GIT_OPTIONAL_LOCKS: "0", ...env },
      args,
      input,
      stepMs,
      undefined,
      this.allowed,
    );
  }
  #read(args: string[]) {
    const { status, stdout } = this.#git(args);
    ensure(status === 0, "Git operation failed: " + args[0]);
    return stdout;
  }

  // Null when HEAD does not name a local branch.
  branch() {
    const name = line(this.#git(["symbolic-ref", "--quiet", "HEAD"]).stdout);
    if (!name.startsWith("refs/heads/")) return null;
    return { name, commit: line(this.#read(["rev-parse", "--verify", name])) };
  }
  // Whether HEAD or any reference has the commit. The owner may have renamed the
  // branch, tagged the commit or left it since then.
  contains(commit: string) {
    if (this.#git(["cat-file", "-e", commit + "^{commit}"]).status !== 0)
      return false;
    const listed = ["for-each-ref", "--count=1", "--contains=" + commit];
    if (this.#read(listed).length) return true;
    if (this.#git(["rev-parse", "--verify", "--quiet", "HEAD"]).status !== 0)
      return false;
    const args = ["merge-base", "--is-ancestor", commit, "HEAD"];
    const { status } = this.#git(args);
    ensure(status === 0 || status === 1, "Git operation failed: merge-base");
    return status === 0;
  }
  locked() {
    return existsSync(join(this.root, ".git/index.lock"));
  }

  // Null when the owner has not stated who they are. Nothing is invented.
  identity() {
    const [name, email] = ["user.name", "user.email"].map((key) =>
      this.#setting(["--get", key]),
    );
    return name && email ? { name, email } : null;
  }
  // Rules of the owner that a commit made here would bypass.
  obstacle(branch: string) {
    const hooks = join(this.root, ".git/hooks");
    const active = existsSync(hooks)
      ? readdirSync(hooks).some((name) => {
          const stat = lstatSync(join(hooks, name));
          return (
            !name.endsWith(".sample") &&
            (stat.isSymbolicLink() || (stat.isFile() && !!(stat.mode & 0o111)))
          );
        })
      : false;
    if (active || this.#setting(["--get", "core.hooksPath"]) !== null)
      return "HOOKS_ACTIVE";
    // Newer versions of Git also run hooks that the settings define.
    if (this.#setting(["--get-regexp", "^hook\\."]) !== null)
      return "HOOKS_ACTIVE";
    for (const name of ["commit.gpgSign", "merge.verifySignatures"]) {
      const value = this.#setting(["--type=bool", "--get", name]);
      if (value !== null && value !== "false") return "SIGNING_REQUIRED";
    }
    const linked = join(this.root, ".git/worktrees");
    const elsewhere =
      existsSync(linked) &&
      readdirSync(linked).some((name) => {
        const head = join(linked, name, "HEAD");
        return (
          existsSync(head) &&
          readFileSync(head, "utf8").trim() === "ref: " + branch
        );
      });
    return elsewhere ? "BRANCH_IN_OTHER_WORKTREE" : null;
  }
  // What Git would use when the owner runs it here: every settings file, with
  // its includes, and the GIT_CONFIG variables. Nothing else here reads those.
  // The protective settings are left out, because they would hide the answer.
  // An invalid value is returned as text, so it never counts as absent.
  // GIT_CONFIG itself is left out: only `git config` reads it, and it would hide
  // the other files.
  #setting(args: string[]) {
    const own = Object.entries(process.env).filter(([key]) =>
      /^(?:XDG_CONFIG_HOME|GIT_CONFIG_.+)$/.test(key),
    );
    const env = {
      HOME: homedir(),
      GIT_CONFIG_NOSYSTEM: undefined,
      GIT_CONFIG_GLOBAL: undefined,
      ...Object.fromEntries(own),
      PWD: this.#opened(),
    };
    const command = ["config", ...args];
    const { status, stdout } = runGit(
      this.root, env, command, "", stepMs, [], this.allowed,
    );
    if (status === 1) return null;
    return status === 0 ? line(stdout) : "INVALID";
  }

  // The path by which the owner opened the project. An includeIf can name a
  // link, and Git compares it with PWD.
  #opened() {
    const real = realpathSync(this.root);
    const shell = process.env.PWD ?? "";
    if (!isAbsolute(shell) || !existsSync(shell)) return this.root;
    const path = join(shell, relative(realpathSync(shell), real));
    if (existsSync(path) && realpathSync(path) === real) return path;
    return this.root;
  }

  states(files: readonly TouchedFile[]): FileStatus[] {
    const index = new Map<string, Blob>();
    for (const row of fields(this.#read(["ls-files", "--stage", "-z"]))) {
      const tab = row.indexOf("\t");
      const [mode, oid, stage] = row.slice(0, tab).split(" ");
      // A conflicted entry equals neither side.
      index.set(row.slice(tab + 1), { mode, oid: stage === "0" ? oid : "" });
    }
    return files.map((file) => {
      const staged = index.get(file.path) ?? null;
      return {
        path: file.path,
        disk: this.#onDisk(file),
        index: same(staged, file.before)
          ? "BASE"
          : same(staged, file.after)
            ? "CANDIDATE"
            : "OTHER",
      };
    });
  }
  #onDisk({ path, before, after }: TouchedFile): FileState {
    const parents = path.split("/").slice(0, -1);
    for (let i = 1; i <= parents.length; i++) {
      const parent = join(this.root, ...parents.slice(0, i));
      const stat = lstatSync(parent, { throwIfNoEntry: false });
      if (!stat) break;
      if (!stat.isDirectory()) return "OTHER";
    }
    const absolute = join(this.root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) return !before ? "BASE" : !after ? "CANDIDATE" : "MISSING";
    if (!stat.isFile() || stat.size > maxFileBytes) return "OTHER";
    const now = this.#hash(path, absolute);
    if (same(now, before)) return "BASE";
    return same(now, after) ? "CANDIDATE" : "OTHER";
  }
  // As Git would store it, with the line endings of the project.
  #hash(path: string, absolute: string): Blob | null {
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
    const fd = openSync(absolute, flags);
    try {
      const mode = fstatSync(fd).mode & 0o100 ? "100755" : "100644";
      const args = ["hash-object", "--stdin", "--path=" + path];
      const { status, stdout } = this.#git(args, readFileSync(fd));
      return { mode, oid: status === 0 ? line(stdout) : "" };
    } finally {
      closeSync(fd);
    }
  }

  // Adds objects that nothing refers to yet.
  receive(pack: Buffer) {
    const { status } = this.#git(["unpack-objects", "-q", "--strict"], pack);
    ensure(status === 0, "Git operation failed: unpack-objects");
  }
  // Moves the files and the index from base to commit. The branch stays. Git
  // refuses before the first write if any path has a change of the owner, an
  // ignored file included. Only a merge offers that protection, and a merge
  // moves HEAD, so it gets a private one.
  land(base: string, commit: string, files: readonly TouchedFile[]) {
    // Files that an interrupted attempt already wrote.
    const states = this.states(files);
    const written = files.filter(
      (_, i) => states[i]!.disk === "CANDIDATE" && states[i]!.index === "BASE",
    );
    if (written.length) {
      const rows = written.map(({ path, after }) => {
        const { mode, oid } = after ?? { mode: "0", oid: "0".repeat(40) };
        return `${mode} ${oid} 0\t${path}\0`;
      });
      const args = ["update-index", "-z", "--index-info"];
      if (this.#git(args, rows.join("")).status !== 0) return false;
    }
    // A lock left in an earlier one must not stop this one.
    const own = join(this.landing, randomUUID());
    mkdirSync(own, { recursive: true, mode: 0o700 });
    writeFileSync(join(own, "commondir"), join(this.root, ".git") + "\n");
    writeFileSync(join(own, "HEAD"), base + "\n");
    // Git looks for the other part of a split index in its own directory. The
    // merge then writes one complete index.
    for (const name of readdirSync(join(this.root, ".git")))
      if (name.startsWith("sharedindex."))
        copyFileSync(join(this.root, ".git", name), join(own, name));
    const { status } = this.#git(
      [
        ...["merge", "--ff-only", "--no-overwrite-ignore", "--no-autostash"],
        ...["--no-verify-signatures", "--no-stat", "--quiet", commit],
      ],
      "",
      {
        GIT_DIR: own,
        GIT_WORK_TREE: this.root,
        GIT_INDEX_FILE: join(this.root, ".git/index"),
      },
    );
    return status === 0;
  }
  // Atomic. Nothing happens when the branch is no longer at base.
  advance(branch: string, base: string, commit: string) {
    const who = /^committer (.*) <(.*)> /m.exec(
      this.#read(["cat-file", "commit", commit]).toString("utf8"),
    );
    ensure(who, "Unexpected commit");
    const args = ["update-ref", "-m", "commit: squadron delivery"];
    const { status } = this.#git([...args, branch, commit, base], "", {
      GIT_COMMITTER_NAME: who[1],
      GIT_COMMITTER_EMAIL: who[2],
    });
    return status === 0;
  }
}

export const landingDirectory = (directory: string) =>
  join(directory, "landing");
