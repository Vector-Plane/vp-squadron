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
export function atomic(path: string, data: string | Buffer) {
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(tmp, path);
  } catch (error) {
    // A full disk leaves a partial file behind. The first error stays the reason.
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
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
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const s = fs.fstatSync(fd, { bigint: true });
    check(
      s.isFile() &&
        s.nlink === 1n &&
        s.size <= bytes &&
        (!expected || unchangedFile(expected, s)),
      "Unsafe or oversized distribution input",
    );
    const b = Buffer.alloc(Number(s.size));
    check(
      fs.readSync(fd, b) === b.length &&
        (expected
          ? unchangedFile(expected, fs.fstatSync(fd, { bigint: true }))
          : fs.fstatSync(fd).size === b.length),
      "Input changed while reading",
    );
    return b;
  } finally {
    fs.closeSync(fd);
  }
}
