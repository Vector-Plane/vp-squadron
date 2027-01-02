import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { check } from "../../policies/files.js";
import { gitAvailable } from "../../skills/git.js";

class GitExit extends Error {}

export class GitLimit extends Error {
  constructor(readonly limit: "TIME" | "SIZE") {
    super("Git operation failed");
  }
}

export function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
  input?: string | Buffer,
  statuses = [0],
  authorize?: () => void,
) {
  check(gitAvailable(), "Approved Git unavailable");
  const options = [
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.fileMode=true",
    "core.autocrlf=false",
    "gc.auto=0",
    "maintenance.auto=false",
  ].flatMap((option) => ["-c", option]);
  authorize?.();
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
      ...(input === undefined ? {} : { input }),
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
      // Blocks this process, which has to renew its journal lease.
      timeout: 10000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  authorize?.();
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT") throw new GitLimit("TIME");
  if (code === "ENOBUFS") throw new GitLimit("SIZE");
  check(!result.error && result.status !== null, "Git operation failed");
  if (!statuses.includes(result.status))
    throw new GitExit("Git operation failed");
  return result.stdout;
}
export const line = (data: Buffer) => data.toString("utf8").trim();
const names = (data: Buffer) =>
  data.toString("utf8").split("\0").filter(Boolean);
const listed = (paths: string[]) => paths.map((path) => path + "\0").join("");
// Which of these paths the project ignores now, tracked or not.
export const ignored = (
  project: string,
  paths: string[],
  authorize?: () => void,
) =>
  names(
    git(
      project,
      ["check-ignore", "--no-index", "-z", "--stdin"],
      {},
      listed(paths),
      // 1: none of them.
      [0, 1],
      authorize,
    ),
  );

const filesOf = (project: string, base: string, authorize?: () => void) =>
  names(
    git(
      project,
      ["ls-tree", "-r", "-z", "--name-only", base],
      {},
      undefined,
      [0],
      authorize,
    ),
  );
// Whether the revision holds this path, or a file where it needs a folder.
export const occupied = (
  project: string,
  base: string,
  path: string,
  authorize: () => void,
) =>
  filesOf(project, base, authorize).some(
    (file) => file === path || path.startsWith(file + "/"),
  );
export const countFiles = (
  project: string,
  base: string,
  authorize?: () => void,
) => filesOf(project, base, authorize).length;
// Which of these files or folders the current commit does not have.
export function notInCommit(
  project: string,
  paths: string[],
  authorize?: () => void,
) {
  if (!paths.length) return [];
  let files: string[] = [];
  try {
    files = filesOf(project, "HEAD", authorize);
  } catch (error) {
    // An authorization, lease or transport failure must never start a fallback.
    if (!(error instanceof GitExit)) throw error;
    // Only an unborn branch can account for a missing commit.
    const ref = line(
      git(project, ["symbolic-ref", "HEAD"], {}, undefined, [0], authorize),
    );
    if (!ref.startsWith("refs/heads/")) throw error;
    const revision = git(
      project,
      ["rev-parse", "--verify", "--quiet", ref],
      {},
      undefined,
      [0, 1],
      authorize,
    );
    if (revision.length) throw error;
  }
  return paths.filter((path) => {
    const folder = path.replace(/\/?$/, "/");
    return !files.some((f) => f === path || f.startsWith(folder));
  });
}

// One revision of the project in a repository of our own. The project stays
// unchanged, and its settings cannot change what is written or compared here.
export class PrivateRepository {
  readonly #env: Record<string, string>;
  // The revision, or the tree after the accepted diffs.
  #start: string;
  // Without `workTree`, the repository directory itself holds the files.
  constructor(
    project: string,
    directory: string,
    base: string,
    private readonly workTree = directory,
    private readonly authorize?: () => void,
  ) {
    git(
      project,
      ["init", "--quiet", "--template=", "--", directory],
      {},
      undefined,
      [0],
      authorize,
    );
    this.#env = {
      GIT_DIR: join(directory, ".git"),
      GIT_WORK_TREE: workTree,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: line(
        git(
          project,
          ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
          {},
          undefined,
          [0],
          authorize,
        ),
      ),
    };
    this.#start = base;
    this.#git(["read-tree", base]);
  }
  #git(args: string[], input?: string | Buffer, statuses?: number[]) {
    return git(this.workTree, args, this.#env, input, statuses, this.authorize);
  }
  // Applies an accepted diff in the index and makes the result the new start.
  // The same bytes must come out again: this proves that every file was exactly
  // as the first agent saw it. Null, without a change, for text that only fits.
  add(accepted: Buffer) {
    // 1: it does not apply, and the index stays as it was.
    this.#git(["apply", "--cached", "--whitespace=nowarn"], accepted, [0, 1]);
    if (!this.diff().equals(accepted)) {
      this.#git(["read-tree", this.#start]);
      return null;
    }
    const paths = this.changed();
    this.#start = line(this.#git(["write-tree"]));
    return { tree: this.#start, paths };
  }
  // Every path of the start with its size.
  tree() {
    return new Map(
      names(this.#git(["ls-tree", "-r", "-l", "-z", this.#start])).map(
        (row) => {
          const tab = row.indexOf("\t");
          const size = Number(row.slice(0, tab).split(/ +/)[3]) || 0;
          return [row.slice(tab + 1), size];
        },
      ),
    );
  }
  checkout(paths?: string[]) {
    const from = paths ? ["-z", "--stdin"] : ["--all"];
    this.#git(["checkout-index", ...from], paths && listed(paths));
  }
  // Only the named paths, so an absent file is never taken for a deletion.
  stage(paths: string[]) {
    const from = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    if (paths.length)
      this.#git(["add", "--all", "--force", ...from], listed(paths));
  }
  // Plumbing ignores the display settings of the project configuration.
  #compare(options: string[]) {
    return this.#git([
      ...["diff-index", "--cached", "--no-renames", "--no-ext-diff"],
      ...[...options, this.#start, "--"],
    ]);
  }
  changed() {
    return names(this.#compare(["--name-only", "-z"]));
  }
  // Delivery repeats this comparison. Keep the options of both the same.
  diff() {
    return this.#compare([
      ...["--patch", "--no-textconv", "--binary", "--full-index"],
      ...["--no-color", "--src-prefix=a/", "--dst-prefix=b/"],
    ]);
  }
}
