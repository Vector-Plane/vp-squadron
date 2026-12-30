import { lstatSync } from "node:fs";
import { privateDirectory } from "../config/local.js";
import { check, digest, safe } from "../policies/files.js";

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
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const file = safe(directory, "state.sqlite" + suffix);
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat && suffix) continue;
    check(
      stat !== undefined &&
        stat.isFile() &&
        stat.nlink === 1n &&
        stat.uid === BigInt(uid) &&
        !(stat.mode & 0o077n),
      "Private journal required. Set mode 0600 on the files in .squadron",
    );
    // Sidecars may rotate with every transaction.
    if (!suffix) {
      check(stat.ino > 0n, "Journal identity unavailable");
      identity.push(String(stat.dev), String(stat.ino));
    }
  }
  return digest(JSON.stringify(identity));
}
