import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rawHash } from "../../config/local.js";
import {
  custody,
  fingerprint,
  permission,
  type Observation,
  type Reading,
} from "./observation.js";

const retained = 1000;

export interface Gap {
  sequence: number;
  skipped: number;
}

// Follows the journal by cursor. Each read opens and closes the database.
export class Feed {
  observation: Observation | null = null;
  events: (Observation["events"][number] | Gap)[] = [];
  failure: string | null = null;
  notice = "";
  checkedAt = 0;
  pending = false;
  readonly #owner: string | null;
  readonly #reader?: ChildProcess;
  #closed = false;
  #seen: string | null = null;
  #trusted: string | null = null;
  #cursor: number | null = null;
  // Last event shown before the data was withheld.
  #left: number | null = null;
  #allowed: string;
  // The rules in force when the current read began.
  #readUnder = "";
  #reading = false;
  #next = 0;
  #changed = () => {};

  constructor(private readonly root: string) {
    this.#allowed = permission(root);
    this.#owner = custody(root);
    if (this.#owner === null) {
      this.#stop("CUSTODY_LOST");
      return;
    }
    this.#reader = fork(
      fileURLToPath(new URL("./worker.js", import.meta.url)),
      [JSON.stringify({ root, pin: rawHash(), owner: this.#owner })],
      { stdio: "ignore", serialization: "advanced" },
    );
    this.#reader.on("message", (m) => {
      const { reading, ms } = m as { reading: Reading; ms: number };
      this.#receive(reading, ms);
    });
    // An exit without an error would otherwise leave the view waiting.
    for (const end of ["error", "exit"])
      this.#reader.on(end, () => this.#stop("READER_STOPPED"));
    this.poll();
  }
  onChange(changed: () => void) {
    this.#changed = changed;
  }
  poll() {
    if (!this.#reader || !this.#recheck() || this.#reading) return;
    const now = Date.now();
    const current = fingerprint(this.root);
    this.checkedAt = now;
    this.pending = current !== this.#seen;
    if (!this.pending || now < this.#next) return;
    this.#seen = current;
    this.#reading = true;
    this.#readUnder = this.#allowed;
    this.#reader.send({ after: this.#cursor });
  }
  #stop(reason: "READER_STOPPED" | "CUSTODY_LOST") {
    if (this.#closed || this.stopped) return;
    this.#withhold();
    this.failure = reason;
    this.pending = false;
    this.#reading = false;
    this.#changed();
  }
  get stopped() {
    return this.failure === "READER_STOPPED" || this.failure === "CUSTODY_LOST";
  }
  #recheck() {
    if (this.#closed || this.stopped) return false;
    if (!this.#owner || custody(this.root) !== this.#owner) {
      this.#stop("CUSTODY_LOST");
      return false;
    }
    const allowed = permission(this.root);
    if (allowed !== this.#allowed) {
      this.#allowed = allowed;
      // Invalidate a pending reply even if the old rules later return.
      this.#readUnder = "";
      this.#withhold();
      this.failure = null;
      this.#seen = null;
      this.#next = 0;
    }
    if (allowed === "UNAVAILABLE") {
      this.failure = "READ_SCOPE_UNAVAILABLE";
      this.pending = false;
      return false;
    }
    return true;
  }
  #withhold() {
    this.#left ??= this.#cursor;
    this.#trusted = null;
    this.observation = null;
    this.events = [];
    this.notice = "";
    this.#cursor = null;
  }
  #receive(reading: Reading, ms: number) {
    if (!this.#reading || this.#closed || this.stopped) return;
    this.#reading = false;
    if ("failure" in reading && reading.failure === "CUSTODY_LOST")
      return this.#stop("CUSTODY_LOST");
    if (!this.#recheck()) {
      if (!this.stopped) this.#changed();
      return;
    }
    const now = Date.now();
    if (this.#readUnder !== this.#allowed) {
      this.poll();
      this.#changed();
      return;
    }
    // The journal can change while it is being read.
    this.checkedAt = now;
    this.pending = fingerprint(this.root) !== this.#seen;
    // Spend at most a fifth of the time reading while a mission is writing.
    this.#next = now + Math.max(1000, ms * 4);
    if ("failure" in reading) {
      this.failure = reading.failure;
      // A newer event might narrow the aggregate scope. Don't retain the
      // previous display across an unverified change while SQLite is busy.
      if (reading.withhold || this.pending || this.#trusted !== this.#seen)
        this.#withhold();
      this.#seen = null;
    } else {
      const { value } = reading;
      const last = this.#cursor ?? this.#left;
      const restarted = last !== null && value.sequence < last;
      const first = value.events[0]?.sequence ?? value.sequence + 1;
      const skipped =
        last === null || restarted ? 0 : Math.max(0, first - 1 - last);
      this.#left = null;
      this.failure = null;
      this.#trusted =
        this.pending || this.#seen === "UNAVAILABLE" ? null : this.#seen;
      this.observation = value;
      if (restarted) this.events = [];
      if (restarted) this.notice = "The journal restarted. ";
      else if (skipped) this.notice = skipped + " events skipped. ";
      const gap = skipped && { sequence: first - 1, skipped };
      this.events = [
        ...this.events,
        ...(gap ? [gap] : []),
        ...value.events,
      ].slice(-retained);
      this.#cursor = value.sequence;
    }
    this.#changed();
  }
  // The reader only reads, so nothing is lost by ending it at once.
  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#changed = () => {};
    this.#withhold();
    if (!this.#reader) return;
    this.#reader.kill("SIGKILL");
    this.#reader.unref();
    if (this.#reader.connected) this.#reader.disconnect();
  }
}
