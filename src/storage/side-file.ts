import { lstatSync, type BigIntStats } from "node:fs";
import { check } from "../policies/files.js";

export const isPrivate = (stat: BigIntStats) =>
  stat.isFile() &&
  stat.uid === BigInt(process.getuid?.() ?? -1) &&
  !(stat.mode & 0o077n);

const rereads = 5;
const rereadMs = 2;

// The journal, WAL or shared memory file that SQLite keeps next to a database,
// or undefined without one. SQLite deletes it at the end of a transaction. For
// a few milliseconds its path can still answer with the deleted file, which has
// no name left. Only that answer is read again, and only for a private file of
// this user. A link or special file fails at the first reading.
export function sideFile(path: string) {
  for (let left = rereads; ; left--) {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat || stat.isDirectory() || (stat.isFile() && stat.nlink === 1n))
      return stat;
    check(
      stat.nlink === 0n && isPrivate(stat) && left > 0,
      "Unsafe link or special file",
    );
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, rereadMs);
  }
}
