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
import { readings } from "../../policies/disclosure.js";
import { check, digest } from "../../policies/files.js";
import { git, line, PrivateRepository } from "./repository.js";

export const maxFiles = 20000;
export const maxTreeBytes = 256 * 1024 * 1024;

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
export const restoreAccess = (path: string) => {
  if (directoryAt(path)) tool("chmod", ["--recursive", "u+rwX"], path);
};

// A copy for a chat that is not complete. No chat was told about it.
export const preparing = "preparing";

export type Item = { kind: "file" | "link" | "other"; mark: string };
// `whole` also reads hard links and nested repositories, which a review refuses
// without reading. Anything else that is not a file stays unread.
export function files(
  root: string,
  inspect?: (data: Buffer) => void,
  { prefix = "", whole = false, inspectName }: {
    prefix?: string;
    whole?: boolean;
    inspectName?: (text: string) => void;
  } = {},
) {
  const found = new Map<string, Item>();
  let bytes = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir), "buffer")) {
      const entry = name.toString();
      const path = dir + entry;
      // Inspect metadata as soon as it is available. A later read can fail.
      if (path !== ".git") inspectName?.(path);
      // The decoded form of an invalid name can open a different file.
      check(
        Buffer.from(entry).equals(name),
        "Worktree has a name that is not valid UTF-8",
      );
      if (path === ".git") continue;
      check(found.size < maxFiles, "Worktree exceeds the file limit");
      const absolute = join(root, path);
      const stat = lstatSync(absolute);
      // An empty directory is in no list, and its name can hold the login too.
      if (stat.isDirectory()) inspect?.(Buffer.from(path));
      // Keep directories out, but never ignore a nested repository.
      if (stat.isDirectory() && (whole || entry !== ".git")) walk(path + "/");
      else if (stat.isSymbolicLink()) {
        const mark = readlinkSync(absolute);
        inspectName?.(mark);
        found.set(path, { kind: "link", mark });
      } else if (!stat.isFile() || (stat.nlink !== 1 && !whole))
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

const within = (path: string, roots: readonly string[]) =>
  roots.some((root) => path === root || path.startsWith(root + "/"));
// It would replace a file that the agent could not see.
export const hides = (path: string, hidden: readonly string[]) =>
  hidden.some((name) => within(name, [path]) || within(path, [name]));
export const outside = (path: string, allowed: readonly string[]) =>
  path.split("/").some((part) => part.startsWith(".")) ||
  !within(path, allowed);
export const unreadableName = (path: string) => /[\p{C}\ufffd]/u.test(path);
export const maxChanges = 1000;

// A detached checkout of HEAD with the accepted diffs that the task starts from,
// or of a selection of those files. A review shows only later changes. It has no
// branch and holds no uncommitted work.
export class Worktree {
  readonly path: string;
  readonly mask: string;
  readonly #repository: PrivateRepository;
  readonly #before: Map<string, Item>;
  // Files of the starting point that the agent was not given.
  readonly #hidden: string[];
  private constructor(
    readonly project: string,
    readonly directory: string,
    readonly base: string,
    selected?: string[],
    accepted: Buffer[] = [],
    authorize?: () => void,
  ) {
    this.path = join(directory, "workspace");
    this.mask = join(directory, "mask");
    writeFileSync(this.mask, "", { flag: "wx", mode: 0o400 });
    git(
      project,
      [
        ...["worktree", "add", "--quiet", "--detach", "--no-checkout"],
        ...["--", this.path, this.base],
      ],
      {},
      undefined,
      [0],
      authorize,
    );
    const pointer = readFileSync(join(this.path, ".git"), "utf8").trim();
    const admin = pointer.replace(/^gitdir: /, "");
    check(admin !== pointer && existsSync(admin), "Unexpected worktree layout");
    this.#repository = new PrivateRepository(
      project,
      join(directory, "repository"),
      base,
      this.path,
      authorize,
    );
    for (const diff of accepted)
      check(this.#repository.add(diff), "Accepted diff does not apply");
    this.#repository.checkout(selected);
    this.#before = files(this.path);
    this.#hidden = [...this.#repository.tree().keys()].filter(
      (path) => !this.#before.has(path),
    );
  }
  // Checks the repository without writing to it and returns the base revision.
  static inspect(project: string, authorize?: () => void) {
    const probe = (args: string[]) =>
      git(project, args, {}, undefined, [0], authorize);
    check(
      line(probe(["rev-parse", "--show-toplevel"])) === project,
      "Use the top directory of a Git repository",
    );
    // A repository filter would run a host command on agent-written content.
    check(
      !/^(?:filter\.|core\.worktree)/im.test(
        probe(["config", "--list", "--name-only"]).toString("utf8"),
      ),
      "Git filters are not supported for agent runs",
    );
    const head = line(probe(["rev-parse", "--verify", "HEAD^{commit}"]));
    check(/^[0-9a-f]{40}$/.test(head), "Only SHA-1 repositories are supported");
    return head;
  }
  static create(
    project: string,
    directory: string,
    base: string,
    selected?: string[],
    accepted?: Buffer[],
    authorize?: () => void,
  ) {
    try {
      return new Worktree(
        project,
        directory,
        base,
        selected,
        accepted,
        authorize,
      );
    } catch (error) {
      Worktree.discard(project, directory, authorize);
      throw error;
    }
  }
  // Call only after every agent process has ended.
  async review(allowed: string[], secrets: string[]): Promise<Review> {
    const violations = new Set<string>();
    const inspect = (data: Buffer | string) => {
      for (const text of typeof data === "string" ? [data] : readings(data))
        if (secrets.some((secret) => text.includes(secret)))
          violations.add("CREDENTIAL_IN_FILES");
    };
    restoreAccess(this.path);
    let after: Map<string, Item>;
    try {
      after = files(this.path, inspect, { inspectName: inspect });
    } catch (error) {
      // A later unreadable entry cannot erase a confirmed credential alert.
      if (!violations.has("CREDENTIAL_IN_FILES")) throw error;
      return {
        files: null,
        violations: ["CREDENTIAL_IN_FILES"],
        scanned: false,
        diff: null,
      };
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
      if (outside(path, allowed)) violations.add("PATH_OUTSIDE_SCOPE");
      if (hides(path, this.#hidden)) violations.add("HIDDEN_PATH");
    }
    // The review names every path, so the journal has to accept all of them.
    const names = changes.map((c) => c.path);
    if (names.some(unreadableName) || !storable(names))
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
    // Git cannot stage a path inside a submodule, which is always hidden. That
    // error would replace the reason.
    if (violations.has("UNSAFE_FILE_TYPE") || violations.has("HIDDEN_PATH"))
      return {
        files: changes,
        violations: [...violations],
        scanned,
        diff: null,
      };

    // Each step can block for a while. The turns let the lease be renewed.
    await turn();
    this.#repository.stage(names);
    await turn();
    const named = this.#repository.changed();
    await turn();
    const diff = this.#repository.diff();
    // Attributes can hide a change from Git. Its answer must match the bytes.
    if (named.sort().join("\0") !== names.sort().join("\0"))
      violations.add("DIFF_INCOMPLETE");
    return { files: changes, violations: [...violations], scanned, diff };
  }
  static leftover(directory: string) {
    return (
      Worktree.copied(directory) ||
      !!lstatSync(join(directory, preparing), { throwIfNoEntry: false })
    );
  }
  // Something is where a complete copy belongs.
  static copied(directory: string) {
    const path = join(directory, "workspace");
    return !!lstatSync(path, { throwIfNoEntry: false });
  }
  // Squadron creates a directory here. Leave anything else to the operator.
  static foreign(directory: string) {
    const path = join(directory, "workspace");
    return Worktree.copied(directory) && !directoryAt(path);
  }
  // Also used for a directory left behind by an interrupted run.
  static discard(project: string, directory: string, authorize?: () => void) {
    const path = join(directory, "workspace");
    if (Worktree.foreign(directory)) return false;
    try {
      if (existsSync(directory)) {
        authorize?.();
        restoreAccess(path);
        authorize?.();
        tool("rm", ["--recursive", "--force", "--one-file-system"], path);
        // Git accepts a missing worktree and removes only its registration.
        git(
          project,
          ["worktree", "remove", "--force", "--force", path],
          {},
          undefined,
          [0],
          authorize,
        );
      }
      for (const name of ["mask", "repository", "tools", preparing]) {
        authorize?.();
        rmSync(join(directory, name), { recursive: true, force: true });
      }
      // Keep a directory that still holds the diff or a leftover worktree.
      if (existsSync(directory) && !readdirSync(directory).length) {
        authorize?.();
        rmdirSync(directory);
      }
    } catch {
      // Missing files alone cannot establish successful deregistration.
      return false;
    }
    return !Worktree.leftover(directory);
  }
}
