import { closeSync, lstatSync, openSync } from "node:fs";
import { privateDirectory } from "../config/local.js";
import { DatabaseSync } from "node:sqlite";
import { check, safe } from "../policies/files.js";
import { isPrivate } from "./side-file.js";

// Another process has the lock. Every other failure means that it cannot work.
export class LockHeld extends Error {
  constructor() {
    super("This service is already running for the project.");
  }
}

// One running service of a kind in a project. The file is in the private
// directory of the project, so no other account can take it. The operating
// system drops the lock when the process ends, however it ends. It would also
// drop it when any other code of this process closes the file, so only SQLite
// opens a file that exists.
export class ServiceLock {
  private readonly held: DatabaseSync;
  constructor(root: string, file: string) {
    check(
      /^\.squadron\/[a-z][a-z0-9-]*\.lock$/.test(file),
      "Invalid lock name",
    );
    const parent = directoryIdentity(root);
    const path = safe(root, file);
    try {
      closeSync(openSync(path, "ax", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const before = identify(path);
    const held = new DatabaseSync(path, { timeout: 0 });
    try {
      // This empty file holds a lock only. Never commit or store records.
      // Keep SQLite's temporary rollback page off disk so unexpected side
      // files remain a refusal condition even while the lock is held.
      check(
        held.prepare("PRAGMA journal_mode=MEMORY").get()?.journal_mode ===
          "memory",
        "Private lock journaling unavailable",
      );
      held.exec("BEGIN EXCLUSIVE");
      check(
        directoryIdentity(root) === parent && identify(path) === before,
        "The lock file changed",
      );
    } catch (error) {
      held.close();
      const busy =
        (Number((error as { errcode?: unknown }).errcode) & 0xff) === 5;
      if (busy) throw new LockHeld();
      throw error;
    }
    this.held = held;
  }
  close() {
    if (this.held.isOpen) this.held.close();
  }
}

function directoryIdentity(root: string) {
  const directory = privateDirectory(safe(root, ".squadron"));
  const stat = lstatSync(directory, { bigint: true });
  check(stat.isDirectory() && stat.ino > 0n, "Missing service directory");
  return stat.dev + ":" + stat.ino;
}

function identify(path: string) {
  const stat = lstatSync(path, { bigint: true });
  check(
    isPrivate(stat) && stat.nlink === 1n && stat.ino > 0n && stat.size === 0n,
    "Expected an empty, private service lock. Preserve the file for inspection.",
  );
  // These locks never store data. Do not let SQLite recover an unexpected
  // journal or follow a side file supplied alongside a lock.
  for (const suffix of ["-journal", "-wal", "-shm"])
    check(
      !lstatSync(path + suffix, { throwIfNoEntry: false }),
      "Unexpected service lock side file. Preserve it for inspection.",
    );
  return stat.dev + ":" + stat.ino;
}
