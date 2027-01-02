import * as fs from "node:fs";
import { resolve, relative, dirname, sep, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, randomUUID } from "node:crypto";
export const pkg = fileURLToPath(new URL("../../", import.meta.url));
export const digest = (data: string | Buffer) => hash("sha256", data);
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
export function safe(root: string, name: string) {
  const dest = resolve(root, name),
    rel = relative(root, dest);
  check(
    !isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith(".." + sep) &&
      !name.split(/[\\/]/).includes(".."),
    "Path outside authorized directory",
  );
  let p = root;
  for (const part of rel.split(sep)) {
    p = resolve(p, part);
    const stat = fs.lstatSync(p, { throwIfNoEntry: false });
    check(
      !stat || stat.isDirectory() || (stat.isFile() && stat.nlink === 1),
      "Unsafe link or special file",
    );
  }
  return dest;
}
export function atomic(
  path: string,
  data: string | Buffer,
  validate?: () => void,
) {
  const directory = dirname(path);
  validate?.();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID() + ".tmp";
  const parent = fs.lstatSync(directory, { bigint: true });
  check(parent.isDirectory() && parent.ino > 0n, "Unsafe staging directory");
  let staged: fs.BigIntStats | undefined;
  const ownsStage = () => {
    if (!staged?.isFile() || staged.ino <= 0n || staged.nlink !== 1n)
      return false;
    const current = fs.lstatSync(directory, { bigint: true });
    return (
      current.isDirectory() &&
      parent.dev === current.dev &&
      parent.ino === current.ino &&
      unchangedFile(staged, fs.lstatSync(tmp, { bigint: true }))
    );
  };
  const discardStage = () => {
    // Preserve the original error and leave uncertain files for inspection.
    try {
      if (ownsStage()) fs.unlinkSync(tmp);
    } catch {}
  };
  // An exclusive open that fails never gives us ownership of the name.
  const fd = fs.openSync(tmp, validate ? "wx+" : "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      // Use the same explicit sync for strings and buffers.
      fs.fsyncSync(fd);
      staged = fs.fstatSync(fd, { bigint: true });
      check(
        staged.size === BigInt(Buffer.byteLength(data)),
        "Staged file changed during write",
      );
      if (validate) {
        const expected = typeof data === "string" ? Buffer.from(data) : data;
        const bytes = Buffer.alloc(expected.length);
        check(
          fs.readSync(fd, bytes, 0, bytes.length, 0) === bytes.length &&
            bytes.equals(expected),
          "Staged file contents changed",
        );
      }
    } catch (error) {
      // Capture a partial write from the open descriptor, never by name.
      try {
        staged ??= fs.fstatSync(fd, { bigint: true });
      } catch {}
      try {
        fs.closeSync(fd);
      } catch {}
      throw error;
    }
    fs.closeSync(fd);
    validate?.();
  } catch (error) {
    discardStage();
    throw error;
  }
  // A failed identity check forbids both replacement and cleanup.
  check(ownsStage(), "Staged file or directory changed");
  try {
    fs.renameSync(tmp, path);
  } catch (error) {
    discardStage();
    throw error;
  }
}
export function id(v: string) {
  check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(v), "Invalid ID");
  return v;
}
export function target(name: string) {
  const root = safe(process.cwd(), name);
  check(
    fs.statSync(root).isDirectory() &&
      root !== sep &&
      !relative(process.cwd(), root)
        .split(sep)
        .some((x) => x.startsWith(".") || x === "node_modules"),
    "Use an existing project inside the working directory",
  );
  return root;
}

export function outsideProjects(start: string) {
  for (let path = start; dirname(path) !== path; path = dirname(path)) {
    for (const marker of [".git", ".squadron", "runbook"]) {
      const stat = fs.lstatSync(resolve(path, marker), {
        throwIfNoEntry: false,
      });
      if (
        marker === ".git" &&
        stat?.isDirectory() &&
        !fs.existsSync(resolve(path, marker, "HEAD"))
      )
        continue;
      check(!stat, "Use a private location outside project trees");
    }
  }
}

// Compare the named file and the open descriptor on the same filesystem.
export function unchangedFile(
  expected: fs.BigIntStats,
  observed: fs.BigIntStats | undefined,
) {
  return (
    observed?.isFile() &&
    observed.nlink === 1n &&
    expected.dev === observed.dev &&
    expected.ino === observed.ino &&
    expected.mode === observed.mode &&
    expected.uid === observed.uid &&
    expected.size === observed.size &&
    expected.mtimeNs === observed.mtimeNs &&
    expected.ctimeNs === observed.ctimeNs
  );
}
export function readBounded(
  file: string,
  bytes: number,
  expected?: fs.BigIntStats,
) {
  const before = expected ?? fs.lstatSync(file, { bigint: true });
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    check(
      opened.size <= bytes && unchangedFile(before, opened),
      "Unsafe or oversized distribution input",
    );
    const b = Buffer.alloc(Number(opened.size));
    check(
      fs.readSync(fd, b) === b.length &&
        unchangedFile(opened, fs.fstatSync(fd, { bigint: true })) &&
        unchangedFile(opened, fs.lstatSync(file, { bigint: true })),
      "Input changed while reading",
    );
    return b;
  } finally {
    fs.closeSync(fd);
  }
}
