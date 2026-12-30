import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { digest, safe } from "../policies/files.js";
import type { CandidateRepository } from "./repository.js";

type Item = { directory: true } | { mark: string; size: number };

// The mark never follows a link and never opens a special file.
function inspect(path: string, expected?: Item): Item | null {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return { directory: true };
  if (stat?.isSymbolicLink())
    return { mark: "link " + readlinkSync(path), size: 0 };
  if (!stat?.isFile()) return null;
  // Do not read a file that a check has grown.
  if (expected && !("size" in expected && expected.size === stat.size))
    return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { mode, size } = fstatSync(fd);
    const executable = mode & 0o100 ? "x " : "- ";
    return { mark: executable + digest(readFileSync(fd)), size };
  } finally {
    closeSync(fd);
  }
}

// A check can remove its own permissions or nest directories beyond the path
// limit. These tools handle both and never follow a link inside the tree.
export function remove(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  const options = {
    stdio: "ignore",
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    timeout: 60000,
  } as const;
  for (const [tool, ...args] of [
    ["/usr/bin/chmod", "--recursive", "u+rwX"],
    ["/usr/bin/rm", "--recursive", "--force", "--one-file-system"],
  ])
    spawnSync(tool!, [...args, "--", path], options);
}

// The files of one commit for one check. Each check gets its own copy, so none
// can prepare the ground for the next one.
export class CheckCopy {
  readonly path: string;
  readonly mask: string;
  // Parents come before their contents.
  readonly #files = new Map<string, Item>();
  private constructor(readonly directory: string) {
    this.path = CheckCopy.workspace(directory);
    this.mask = join(directory, "mask");
  }
  static workspace(directory: string) {
    return join(directory, "workspace");
  }
  static create(
    repository: CandidateRepository,
    commit: string,
    parent: string,
    links: readonly [path: string, target: string][],
  ) {
    const copy = new CheckCopy(join(parent, randomUUID()));
    mkdirSync(copy.directory, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(copy.mask, "", { flag: "wx", mode: 0o400 });
      mkdirSync(copy.path, { mode: 0o700 });
      const index = join(copy.directory, "index");
      repository.checkout(commit, copy.path, index);
      copy.#record("");
      for (const [path, target] of links) {
        const link = safe(copy.path, path);
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(target, link);
      }
      return copy;
    } catch (error) {
      copy.discard();
      throw error;
    }
  }
  #record(prefix: string) {
    for (const name of readdirSync(join(this.path, prefix)).sort()) {
      const path = prefix + name;
      const item = inspect(join(this.path, path));
      if (!item) throw Error("Unexpected file in the checked copy");
      this.#files.set(path, item);
      if ("directory" in item) this.#record(path + "/");
    }
  }
  // Call only after every process of the check has ended.
  changed() {
    for (const [path, before] of this.#files) {
      try {
        const now = inspect(join(this.path, path), before);
        if (JSON.stringify(now) !== JSON.stringify(before)) return true;
      } catch {
        return true;
      }
    }
    return false;
  }
  discard() {
    remove(this.directory);
    return !existsSync(this.directory);
  }
  // Also for a copy left behind by an interrupted attempt.
  static discard(directory: string) {
    return new CheckCopy(directory).discard();
  }
}
