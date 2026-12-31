import { lstatSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { privateDirectory } from "../config/local.js";
import { check, digest, safe } from "../policies/files.js";

const link = "Unsafe link or special file";
const checkPrivate = (stat: BigIntStats | undefined, uid: number) =>
  check(
    stat !== undefined &&
      stat.isFile() &&
      stat.uid === BigInt(uid) &&
      !(stat.mode & 0o077n),
    "Private journal required. Set mode 0600 on the files in .squadron",
  );
// SQLite deletes a side file at the end of a transaction. For a few milliseconds
// its path can still answer with the deleted file, which has no name left. Only
// that answer is read again. Every other check fails at the first reading.
const rereads = 5;
const rereadMs = 2;
function checkSideFile(file: string, uid: number) {
  for (let left = rereads; ; left--) {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return;
    check(stat.isDirectory() || (stat.isFile() && stat.nlink <= 1n), link);
    checkPrivate(stat, uid);
    if (stat.nlink === 1n) return;
    check(left > 0, link);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, rereadMs);
  }
}

// Local OS custody is a precondition for private consultation records.
// It cannot establish membership, identity or a distributed authority fence.
export function journalCustody(root: string) {
  const uid = process.getuid?.();
  check(uid !== undefined, "Local ownership unavailable");
  const directory = privateDirectory(safe(root, ".squadron"));
  const parent = lstatSync(directory, { bigint: true });
  check(
    parent.isDirectory() &&
      parent.ino > 0n &&
      parent.uid === BigInt(uid) &&
      !(parent.mode & 0o077n),
    "Private state directory required",
  );
  const identity = [String(parent.dev), String(parent.ino)];
  const file = safe(directory, "state.sqlite");
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  checkPrivate(stat, uid);
  check(stat?.nlink === 1n, link);
  check(stat.ino > 0n, "Journal identity unavailable");
  identity.push(String(stat.dev), String(stat.ino));
  // Side files may rotate with every transaction, so they are no identity.
  for (const suffix of ["-wal", "-shm", "-journal"])
    checkSideFile(join(directory, "state.sqlite" + suffix), uid);
  return digest(JSON.stringify(identity));
}
