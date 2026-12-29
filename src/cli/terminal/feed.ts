import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rawHash } from "../../config/local.js";
import {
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
  readonly #reader: ChildProcess;
  #seen: string | null = null;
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
    this.#reader = fork(
      fileURLToPath(new URL("./worker.js", import.meta.url)),
      [JSON.stringify({ root, pin: rawHash() })],
      { stdio: "ignore", serialization: "advanced" },
    );
    this.#reader.on("message", (m) => {
      const { reading, ms } = m as { reading: Reading; ms: number };
      this.#receive(reading, ms);
    });
    // An exit without an error would otherwise leave the view waiting.
    for (const end of ["error", "exit"])
      this.#reader.on(end, () => {
        this.#withhold();
        this.failure = "READER_STOPPED";
        this.#changed();
      });
    this.poll();
  }
  onChange(changed: () => void) {
    this.#changed = changed;
  }
  poll() {
    if (this.failure === "READER_STOPPED") return;
    this.#recheck();
    if (this.#reading) return;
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
  #recheck() {
    const allowed = permission(this.root);
    if (allowed === this.#allowed) return;
    this.#allowed = allowed;
    this.#withhold();
    this.failure = null;
    this.#seen = null;
    this.#next = 0;
  }
  #withhold() {
    this.#left ??= this.#cursor;
    this.observation = null;
    this.events = [];
    this.notice = "";
    this.#cursor = null;
  }
  #receive(reading: Reading, ms: number) {
    const now = Date.now();
    this.#reading = false;
    this.#recheck();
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
      this.#seen = null;
      if (reading.withhold) this.#withhold();
    } else {
      const { value } = reading;
      const last = this.#cursor ?? this.#left;
      const restarted = last !== null && value.sequence < last;
      const first = value.events[0]?.sequence ?? value.sequence + 1;
      const skipped =
        last === null || restarted ? 0 : Math.max(0, first - 1 - last);
      this.#left = null;
      this.failure = null;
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
    this.#changed = () => {};
    this.#reader.kill("SIGKILL");
    this.#reader.unref();
    if (this.#reader.connected) this.#reader.disconnect();
  }
}
