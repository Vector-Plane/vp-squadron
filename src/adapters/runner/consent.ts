import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Ajv } from "ajv";
import { privateDirectory } from "../../config/local.js";
import { atomic, check, digest } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";

const maxBytes = 4 * 1024 * 1024;
const hex = { type: "string", pattern: "^[0-9a-f]{64}$" };
const wellFormed = new Ajv({ strict: true }).compile<Held>({
  type: "object",
  additionalProperties: false,
  required: [
    "version",
    "root",
    "journal",
    "optInDigest",
    "point",
    "next",
    "runs",
  ],
  properties: {
    version: { const: 1 },
    root: { type: "string" },
    journal: hex,
    optInDigest: hex,
    point: {
      type: "object",
      additionalProperties: false,
      required: ["sequence", "digest"],
      properties: { sequence: { type: "integer", minimum: 1 }, digest: hex },
    },
    next: { type: ["string", "null"] },
    runs: {
      type: "object",
      additionalProperties: { type: "integer", minimum: 0 },
    },
  },
});
interface Held {
  version: 1;
  root: string;
  journal: string;
  optInDigest: string;
  // The journal must still contain this event.
  point: { sequence: number; digest: string };
  // Mark of a journal change that was about to be written. Without it in the
  // journal, the change was interrupted or undone, and the record is in doubt.
  next: string | null;
  // Last recorded cost of each run, including runs the journal has lost.
  // A lower correction replaces a higher value.
  runs: Record<string, number>;
}
export interface Movement {
  key: string;
  mark: string;
  microUsd: number;
}

// Operator consent and known spending, outside the project. An older copy of
// the journal can replace the project state but not this record.
export class Consent {
  readonly #folder: string;
  readonly #file: string;
  constructor(
    private readonly config: string,
    private readonly root: string,
  ) {
    this.#folder = join(config, "agent-consent");
    this.#file = join(this.#folder, digest(root) + ".json");
  }
  #read(path: string): Held | null {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    privateDirectory(this.#folder);
    // It could hold spending of this project, so doubt stops every project.
    const refusal = "Unreadable agent consent record. Review " + path;
    check(
      stat.isFile() &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        stat.size <= maxBytes,
      refusal,
    );
    let held: unknown = null;
    try {
      held = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // Refused by the next check.
    }
    check(wellFormed(held), refusal);
    return held;
  }
  #write(held: Held) {
    atomic(this.#file, JSON.stringify(held) + "\n");
  }
  #contained(db: Journal, held: Held) {
    const { sequence, digest: head } = held.point;
    return (
      db.events[sequence - 1]?.spec.digest === head &&
      (held.next === null ||
        db.events
          .slice(sequence)
          .some((e) => e.spec.record.spec.ledgerMark === held.next))
    );
  }
  // Without a record there is nothing that the journal could contradict.
  historyKept(db: Journal) {
    const held = this.#read(this.#file);
    return !held || this.#contained(db, held);
  }
  problem(db: Journal, optInDigest: string) {
    const held = this.#read(this.#file);
    if (!held || held.optInDigest !== optInDigest || held.root !== this.root)
      return "OPERATOR_CONSENT_MISSING";
    return this.#contained(db, held) ? null : "JOURNAL_HISTORY_CHANGED";
  }
  // Copies of one journal at other paths share what is known about its runs.
  known(db: Journal) {
    const runs = new Map<string, number>();
    if (!existsSync(this.#folder)) return runs;
    for (const name of readdirSync(this.#folder)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const held = this.#read(join(this.#folder, name));
      if (!held) continue;
      if (held.root === this.root || held.journal === db.events[0].spec.digest)
        for (const [key, cost] of Object.entries(held.runs))
          runs.set(key, Math.max(cost, runs.get(key) ?? 0));
    }
    return runs;
  }
  // Call under the writer lease. Known runs are kept.
  grant(db: Journal, optInDigest: string, runs: Map<string, number>) {
    privateDirectory(this.config, true);
    privateDirectory(this.#folder, true);
    this.#write({
      version: 1,
      root: this.root,
      journal: db.events[0].spec.digest,
      optInDigest,
      point: { sequence: db.seq, digest: db.events.at(-1)!.spec.digest },
      next: null,
      runs: Object.fromEntries(runs),
    });
  }
  // Call under the writer lease. The intent is stored first, so an interruption
  // before the commit leaves a mark that the journal does not contain.
  around(db: Journal, move: Movement, commit: () => void) {
    const held = this.#read(this.#file);
    if (!held) return commit();
    const kept = this.#contained(db, held);
    const head = () => ({
      sequence: db.seq,
      digest: db.events.at(-1)!.spec.digest as string,
    });
    const runs = { ...held.runs, [move.key]: move.microUsd };
    this.#write(
      kept
        ? { ...held, runs, point: head(), next: move.mark }
        : { ...held, runs },
    );
    commit();
    if (kept) this.#write({ ...held, runs, point: head(), next: null });
  }
}
