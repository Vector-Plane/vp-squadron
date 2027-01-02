import { lstatSync, mkdirSync } from "node:fs";
import { check, safe } from "../policies/files.js";

function identity(path: string, database = false) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  const valid = database
    ? stat.isFile() && stat.nlink === 1n
    : stat.isDirectory();
  check(valid && stat.ino > 0n, "Invalid projection identity");
  return [stat.dev, stat.ino, stat.uid].join(":");
}

export class ProjectionScope {
  readonly book: string;
  private readonly workspace: string;
  private readonly state: string;
  private database: string | null;
  private runbook: string | null;
  private lost = false;

  constructor(private readonly root: string, create = false) {
    const workspace = identity(root);
    check(workspace, "Workspace unavailable");
    this.workspace = workspace;
    const state = identity(safe(root, ".squadron"));
    check(state, "Private state directory unavailable");
    this.state = state;
    this.database = this.databaseIdentity();
    check(
      create || this.database,
      "Missing local database. Use init or runbook restore",
    );
    this.book = safe(root, "runbook");
    this.runbook = identity(this.book);
    this.verify(this.database);
  }

  private databaseIdentity() {
    return identity(safe(this.root, ".squadron/state.sqlite"), true);
  }

  private verify(expected: string | null) {
    check(!this.lost, "Projection scope changed. Reopen the journal");
    // A failed observation must also stop later attempts on this journal.
    this.lost = true;
    check(
      identity(this.root) === this.workspace &&
        identity(safe(this.root, ".squadron")) === this.state &&
        this.databaseIdentity() === expected &&
        safe(this.root, "runbook") === this.book &&
        identity(this.book) === this.runbook,
      "Projection scope changed. Reopen the journal",
    );
    this.lost = false;
  }

  bindDatabase() {
    if (this.database === null) {
      // Only a create request can reach this point without a prior identity.
      check(!this.lost, "Projection scope changed. Reopen the journal");
      this.lost = true;
      const created = this.databaseIdentity();
      check(created, "Database identity unavailable");
      this.database = created;
      this.lost = false;
    }
    this.check();
  }

  check() {
    if (this.database === null) {
      this.lost = true;
      throw new Error("Database identity unavailable");
    }
    this.verify(this.database);
  }

  prepare() {
    this.check();
    if (this.runbook !== null) return;
    // Only authorized repair can create the initially absent directory.
    this.lost = true;
    mkdirSync(this.book, { mode: 0o700 });
    const created = identity(this.book);
    check(created, "Runbook directory unavailable");
    this.runbook = created;
    this.lost = false;
    this.check();
  }
}
