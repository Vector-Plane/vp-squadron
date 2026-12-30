import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { storable } from "../../domain/record.js";
import { check, digest } from "../../policies/files.js";
import { gitAvailable } from "../../skills/git.js";

const maxFiles = 20000;
const maxChanges = 1000;
const maxTreeBytes = 256 * 1024 * 1024;

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  check(gitAvailable(), "Approved Git unavailable");
  const options = [
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.fileMode=true",
    "core.autocrlf=false",
    "gc.auto=0",
    "maintenance.auto=false",
  ].flatMap((option) => ["-c", option]);
  const result = spawnSync(
    "/usr/bin/git",
    ["--no-pager", ...options, ...args],
    {
      cwd,
      env: {
        PATH: "/usr/bin:/bin",
        LANG: "C",
        HOME: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: "",
        ...env,
      },
      stdio: ["ignore", "pipe", "ignore"],
      // Blocks this process, which has to renew its journal lease.
      timeout: 10000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  check(!result.error && result.status === 0, "Git operation failed");
  return result.stdout;
}
const line = (data: Buffer) => data.toString("utf8").trim();

// The agent can remove its own permissions or nest directories beyond the path
// limit. These tools handle both and never follow a link inside the tree.
function tool(name: "chmod" | "rm", args: string[], path: string) {
  spawnSync("/usr/bin/" + name, [...args, "--", path], {
    stdio: "ignore",
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    timeout: 10000,
  });
}
// A link given as the argument itself would be followed.
const directoryAt = (path: string) =>
  !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
const restoreAccess = (path: string) => {
  if (directoryAt(path)) tool("chmod", ["--recursive", "u+rwX"], path);
};

type Item = { kind: "file" | "link" | "other"; mark: string };
function files(root: string, inspect?: (data: Buffer) => void, prefix = "") {
  const found = new Map<string, Item>();
  let bytes = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir))) {
      const path = dir + entry;
      if (path === ".git") continue;
      check(found.size < maxFiles, "Worktree exceeds the file limit");
      const absolute = join(root, path);
      const stat = lstatSync(absolute);
      // Keep directories out, but never ignore a nested repository.
      if (stat.isDirectory() && entry !== ".git") walk(path + "/");
      else if (stat.isSymbolicLink())
        found.set(path, { kind: "link", mark: readlinkSync(absolute) });
      else if (!stat.isFile() || stat.nlink !== 1)
        found.set(path, { kind: "other", mark: "" });
      else {
        const fd = openSync(
          absolute,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          bytes += fstatSync(fd).size;
          check(bytes <= maxTreeBytes, "Worktree exceeds the size limit");
          const data = readFileSync(fd);
          inspect?.(data);
          found.set(path, {
            kind: "file",
            mark: (stat.mode & 0o100 ? "x" : "-") + digest(data),
          });
        } finally {
          closeSync(fd);
        }
      }
    }
  };
  walk(prefix);
  return found;
}

export interface Change {
  path: string;
  change: "ADDED" | "MODIFIED" | "DELETED";
}
export interface Review {
  // Withheld when a name could reveal the login.
  files: Change[] | null;
  violations: string[];
  // False when a hard link, nested repository or special file was not read.
  scanned: boolean;
  diff: Buffer | null;
}

// A detached checkout of HEAD. It has no branch and holds no uncommitted work.
export class Worktree {
  readonly path: string;
  readonly mask: string;
  readonly #before: Map<string, Item>;
  private constructor(
    readonly project: string,
    readonly directory: string,
    readonly base: string,
  ) {
    this.path = join(directory, "workspace");
    this.mask = join(directory, "mask");
    writeFileSync(this.mask, "", { flag: "wx", mode: 0o400 });
    git(project, [
      ...["worktree", "add", "--quiet", "--detach"],
      ...["--", this.path, this.base],
    ]);
    const pointer = readFileSync(join(this.path, ".git"), "utf8").trim();
    const admin = pointer.replace(/^gitdir: /, "");
    check(admin !== pointer && existsSync(admin), "Unexpected worktree layout");
    this.#before = files(this.path);
  }
  // Checks the repository without writing to it and returns the base revision.
  static inspect(project: string) {
    check(
      line(git(project, ["rev-parse", "--show-toplevel"])) === project,
      "Use the top directory of a Git repository",
    );
    // A repository filter would run a host command on agent-written content.
    check(
      !/^(?:filter\.|core\.worktree)/im.test(
        git(project, ["config", "--list", "--name-only"]).toString("utf8"),
      ),
      "Git filters are not supported for agent runs",
    );
    const head = line(git(project, ["rev-parse", "--verify", "HEAD^{commit}"]));
    check(/^[0-9a-f]{40}$/.test(head), "Only SHA-1 repositories are supported");
    return head;
  }
  static create(project: string, directory: string, base: string) {
    try {
      return new Worktree(project, directory, base);
    } catch (error) {
      Worktree.discard(project, directory);
      throw error;
    }
  }
  // Call only after every agent process has ended.
  async review(allowed: string[], secrets: string[]): Promise<Review> {
    const violations = new Set<string>();
    const inspect = (data: Buffer | string) => {
      if (secrets.some((secret) => data.includes(secret)))
        violations.add("CREDENTIAL_IN_FILES");
    };
    restoreAccess(this.path);
    const after = files(this.path, inspect);
    for (const [path, item] of after) {
      inspect(path);
      if (item.kind === "link") inspect(item.mark);
    }
    const scanned = ![...after.values()].some((i) => i.kind === "other");
    const changes: Change[] = [];
    for (const path of new Set([...this.#before.keys(), ...after.keys()])) {
      const old = this.#before.get(path),
        now = after.get(path);
      if (old?.kind === now?.kind && old?.mark === now?.mark) continue;
      changes.push({
        path,
        change: !old ? "ADDED" : now ? "MODIFIED" : "DELETED",
      });
      if (now && now.kind !== "file") violations.add("UNSAFE_FILE_TYPE");
      if (
        path.split("/").some((part) => part.startsWith(".")) ||
        !allowed.some((root) => path === root || path.startsWith(root + "/"))
      )
        violations.add("PATH_OUTSIDE_SCOPE");
    }
    // The review names every path, so the journal has to accept all of them.
    const names = changes.map((c) => c.path);
    if (names.some((n) => /[\p{C}\ufffd]/u.test(n)) || !storable(names))
      violations.add("UNSUPPORTED_FILE_NAME");
    if (names.length > maxChanges) violations.add("TOO_MANY_CHANGES");
    changes.sort((a, b) => (a.path < b.path ? -1 : 1));
    if (violations.has("CREDENTIAL_IN_FILES"))
      return {
        files: null,
        violations: ["CREDENTIAL_IN_FILES"],
        scanned,
        diff: null,
      };
    if (violations.has("UNSAFE_FILE_TYPE"))
      return {
        files: changes,
        violations: [...violations],
        scanned,
        diff: null,
      };

    const { named, diff } = await this.#compare();
    // Attributes can hide a change from Git. Its answer must match the bytes.
    if (named.sort().join("\0") !== names.sort().join("\0"))
      violations.add("DIFF_INCOMPLETE");
    return { files: changes, violations: [...violations], scanned, diff };
  }
  // A private repository keeps the project unchanged, and the settings of the
  // project cannot change the bytes of the diff. A delivery compares them.
  async #compare() {
    const repository = join(this.directory, "repository");
    git(this.directory, ["init", "--quiet", "--template=", "--", repository]);
    const common = line(
      git(this.project, [
        ...["rev-parse", "--path-format=absolute"],
        ...["--git-path", "objects"],
      ]),
    );
    const env = {
      GIT_DIR: join(repository, ".git"),
      GIT_WORK_TREE: this.path,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: common,
    };
    // Each step can block for a while. The turns let the lease be renewed.
    await turn();
    git(this.path, ["read-tree", this.base], env);
    await turn();
    git(this.path, ["add", "--all", "--force", "--", "."], env);
    await turn();
    // Plumbing ignores the display settings of the project configuration.
    const compare = ["diff-index", "--cached", "--no-renames", "--no-ext-diff"];
    const named = git(
      this.path,
      [...compare, "--name-only", "-z", this.base],
      env,
    )
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
    await turn();
    // Delivery repeats this comparison. Keep the options of both the same.
    const diff = git(
      this.path,
      [
        ...compare,
        ...["--patch", "--no-textconv", "--binary", "--full-index"],
        ...["--no-color", "--src-prefix=a/", "--dst-prefix=b/", this.base],
        "--",
      ],
      env,
    );
    return { named, diff };
  }
  static leftover(directory: string) {
    const path = join(directory, "workspace");
    return !!lstatSync(path, { throwIfNoEntry: false });
  }
  // Also used for a directory left behind by an interrupted run.
  static discard(project: string, directory: string) {
    const path = join(directory, "workspace");
    // Squadron creates a directory here. Leave anything else to the operator.
    if (Worktree.leftover(directory) && !directoryAt(path)) return false;
    try {
      if (existsSync(directory)) {
        restoreAccess(path);
        tool("rm", ["--recursive", "--force", "--one-file-system"], path);
        // Git accepts a missing worktree and removes only its registration.
        git(project, ["worktree", "remove", "--force", "--force", path]);
      }
    } catch {
      // Not registered. The result states whether the directory is present.
    }
    for (const name of ["mask", "repository"])
      rmSync(join(directory, name), { recursive: true, force: true });
    // Keep a directory that still holds the diff or a leftover worktree.
    if (existsSync(directory) && !readdirSync(directory).length)
      rmdirSync(directory);
    return !Worktree.leftover(directory);
  }
}
