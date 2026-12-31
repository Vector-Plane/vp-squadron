import { lstatSync, statfsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { check, safe } from "../policies/files.js";
import { journalCustody } from "../storage/custody.js";
import { isInterrupted } from "../storage/interrupted.js";
import type { Journal } from "../storage/journal.js";
import { importCustody } from "../storage/quarantine.js";

// One commit can write a 16 MB event to the database, its rollback journal and
// two runbook files.
const reserveBytes = 64 * 1024 * 1024;
const reasons = {
  JOURNAL_REPLACED: {
    reads: false,
    message: "The project journal was replaced or removed.",
    next: "Stop this service, run squadron recovery inspect, then start it again.",
  },
  OWNER_UNCONFIRMED: {
    reads: false,
    message: "Could not confirm that you own the project journal.",
    next: "Restore owner-only permissions on .squadron and its files, then run squadron recovery inspect.",
  },
  WRITE_INTERRUPTED: {
    reads: false,
    message: "A write stopped before it finished, so nothing is shown.",
    next: "This service returns to the last complete record within seconds. If this continues, run squadron runbook reconcile and follow its answer.",
  },
  JOURNAL_UNAVAILABLE: {
    reads: false,
    message: "The project journal cannot be read.",
    next: "It may be busy for a moment. If this continues, stop this service and run squadron recovery inspect.",
  },
  STORAGE_LOW: {
    reads: true,
    message: "Less than 64 MiB of disk space is free. Actions are off.",
    next: "Free some space. Actions return on their own.",
  },
} as const;
export type Reason = keyof typeof reasons;
export type Mode =
  | { status: "READY"; reads: true }
  | { status: "STOPPING"; reads: false; message: string; next: string }
  | {
      status: "DEGRADED";
      reason: Reason;
      reads: boolean;
      message: string;
      next: string;
    };
export interface Signals {
  stopping: boolean;
  custody: "HELD" | "REPLACED" | "UNCONFIRMED";
  readable: boolean;
  interrupted?: boolean;
  freeBytes: number;
}
export function observeMode(signals: Signals): Mode {
  if (signals.stopping)
    return {
      status: "STOPPING",
      reads: false,
      message: "The operator is stopping this service.",
      next: "A mission that is already running finishes first.",
    };
  const reason: Reason | null =
    signals.custody === "REPLACED"
      ? "JOURNAL_REPLACED"
      : signals.custody === "UNCONFIRMED"
        ? "OWNER_UNCONFIRMED"
        : signals.interrupted
          ? "WRITE_INTERRUPTED"
          : !signals.readable
            ? "JOURNAL_UNAVAILABLE"
            : signals.freeBytes < reserveBytes
              ? "STORAGE_LOW"
              : null;
  return reason
    ? { status: "DEGRADED", reason, ...reasons[reason] }
    : { status: "READY", reads: true };
}

// Watches the journal behind one running service. The service keeps its SQLite
// connection open, so only the path can show a replaced or damaged file.
export class ServiceMonitor {
  stopping = false;
  private readonly custody: string;
  private replaced = false;
  private damaged = false;
  private last?: { at: number; mode: Mode };
  constructor(private readonly root: string) {
    this.custody = journalCustody(root);
  }
  verifyOwner = () =>
    check(
      !this.replaced && journalCustody(this.root) === this.custody,
      "Changed local journal",
    );
  observe(db: Journal, acting = false): Mode {
    let custody = this.holds();
    let readable = false,
      interrupted = false,
      freeBytes = 0;
    if (custody === "HELD" && !this.stopping)
      try {
        const known = this.probe(db, acting);
        if (!known) {
          this.replaced = true;
          custody = "REPLACED";
        }
        const disk = statfsSync(safe(this.root, ".squadron"));
        freeBytes = disk.bavail * disk.bsize;
        readable = true;
      } catch (error) {
        // Everything else is reported as an unavailable journal.
        interrupted = isInterrupted(error);
      }
    const mode = observeMode({
      stopping: this.stopping,
      custody,
      readable,
      interrupted,
      freeBytes,
    });
    this.last = { at: performance.now(), mode };
    return mode;
  }
  // For callers without a session, which must not cause a probe per request.
  recent(db: Journal): Mode {
    return !this.stopping &&
      this.last &&
      performance.now() - this.last.at < 1000
      ? this.last.mode
      : this.observe(db);
  }
  // A replaced journal stays refused until the service starts again.
  private holds(): Signals["custody"] {
    if (this.replaced) return "REPLACED";
    try {
      const file = safe(this.root, ".squadron/state.sqlite");
      this.replaced =
        !lstatSync(file, { throwIfNoEntry: false }) ||
        journalCustody(this.root) !== this.custody;
      if (this.replaced) return "REPLACED";
      return importCustody(this.root) ? "UNCONFIRMED" : "HELD";
    } catch {
      return "UNCONFIRMED";
    }
  }
  // Opens the file by path, with a cold cache. Read-only, because callers
  // without a session get here too, and a writer would make SQLite undo an
  // interrupted write without a check. It never creates the file.
  // Returns whether the history that this service has read is still there.
  private probe(db: Journal, acting: boolean) {
    const path = safe(this.root, ".squadron/state.sqlite");
    const file = new DatabaseSync(path, {
      readOnly: true,
      timeout: 1000,
      enableDoubleQuotedStringLiterals: false,
    });
    try {
      file.exec("PRAGMA trusted_schema=OFF");
      if (acting || this.damaged) {
        this.damaged = true;
        check(
          file.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok",
          "Damaged journal",
        );
        this.damaged = false;
      }
      const row = file
        .prepare("SELECT body FROM events WHERE seq=?")
        .get(db.seq);
      return (
        !!row &&
        JSON.parse(String(row.body)).spec.digest ===
          db.events.at(-1)?.spec.digest
      );
    } finally {
      file.close();
    }
  }
}

// Keeps answering until every session has read that the operator is stopping
// the service. The browser asks every six seconds.
export class Farewell {
  private pending?: Set<string>;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly finish: () => void) {}
  begin(sessions: Iterable<string>) {
    this.pending = new Set(sessions);
    this.timer = setTimeout(() => this.end(), 7000);
    this.review();
  }
  told(session: string) {
    this.pending?.delete(session);
    this.review();
  }
  end() {
    clearTimeout(this.timer);
    this.pending = undefined;
    this.finish();
  }
  private review() {
    if (this.pending?.size === 0) this.end();
  }
}
