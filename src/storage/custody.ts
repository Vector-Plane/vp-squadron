import { lstatSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { privateDirectory } from "../config/local.js";
import { check, digest, safe } from "../policies/files.js";
import { isPrivate, sideFile } from "./side-file.js";

const checkPrivate = (stat: BigIntStats | undefined) =>
  check(
    stat !== undefined && isPrivate(stat),
    "Private journal required. Set mode 0600 on the files in .squadron",
  );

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
  checkPrivate(stat);
  check(stat?.nlink === 1n, "Unsafe link or special file");
  check(stat.ino > 0n, "Journal identity unavailable");
  identity.push(String(stat.dev), String(stat.ino));
  // Side files may rotate with every transaction, so they are no identity.
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const side = sideFile(join(directory, "state.sqlite" + suffix));
    if (side) checkPrivate(side);
  }
  return digest(JSON.stringify(identity));
}
