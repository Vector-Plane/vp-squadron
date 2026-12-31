import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { lazySchema } from "../../policies/schema.js";
import { privateDirectory } from "../../config/local.js";
import { leakedLogin } from "../../domain/execution.js";
import { atomic, check, digest, id } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import {
  bases,
  maxMicroUsd,
  newer,
  notMetered,
  windows,
  type Entries,
  type Entry,
  type Quota,
} from "./usage.js";

// Holds for every project of this operator until agents limit changes it.
const defaultLimitMicroUsd = 5_000_000;
const maxBytes = 4 * 1024 * 1024;

const hex = { type: "string", pattern: "^[0-9a-f]{64}$" };
const text = { type: ["string", "null"], maxLength: 200 };
const micro = { type: "integer", minimum: 0, maximum: maxMicroUsd };
const count = { type: ["integer", "null"], minimum: 0 };
const object = (properties: Record<string, object>) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const point = object({
  sequence: { type: "integer", minimum: 1 },
  digest: hex,
});
const next = { type: ["string", "null"] };
const runs = {
  type: "object",
  additionalProperties: object({
    run: text,
    agent: text,
    mission: text,
    task: text,
    origin: text,
    revision: { type: "integer", minimum: 0 },
    basis: { enum: [...bases] },
    microUsd: micro,
    reservedMicroUsd: micro,
    capped: { type: "boolean" },
    owner: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["pid", "start"],
      properties: {
        pid: { type: "integer", minimum: 1 },
        start: { type: "string" },
      },
    },
    at: text,
    tokenCount: count,
    elapsedMs: count,
    failure: text,
  }),
};
const unions = { unions: true };
// Written by the first builds: one number for each run.
const wellFormedFirst = lazySchema<
  Omit<Held, "version" | "runs"> & { runs: Record<string, number> }
>(
  object({
    version: { const: 1 },
    root: { type: "string" },
    journal: hex,
    optInDigest: hex,
    point,
    next,
    runs: {
      type: "object",
      additionalProperties: { type: "integer", minimum: 0 },
    },
  }),
  unions,
);
const wellFormed = lazySchema<Held>(
  object({
    version: { const: 2 },
    root: { type: "string" },
    journal: hex,
    optInDigest: { ...hex, type: ["string", "null"] },
    point,
    next,
    runs,
  }),
  unions,
);
const wellFormedLimit = lazySchema<Limit>(
  object({
    version: { const: 1 },
    limitMicroUsd: { type: ["integer", "null"], minimum: 0 },
    runs,
    quotas: {
      type: "array",
      items: object({
        agent: { enum: ["claude", "codex"] },
        window: { enum: Object.keys(windows) },
        calls: { type: "integer", minimum: 1 },
      }),
    },
  }),
  unions,
);

interface Held {
  version: 2;
  root: string;
  journal: string;
  // null: only spending is known here. The operator gave no consent, or a run
  // exposed the login and ended it.
  optInDigest: string | null;
  // The journal must still contain this event.
  point: { sequence: number; digest: string };
  // Mark of a journal change that was about to be written. Without it in the
  // journal, the change was interrupted or undone, and the record is in doubt.
  next: string | null;
  // Every known run of the project, including runs the journal has lost.
  runs: Record<string, Entry>;
}
interface Limit {
  version: 1;
  limitMicroUsd: number | null;
  // Costs that no project holds, declared by the operator.
  runs: Record<string, Entry>;
  quotas: Quota[];
}
export interface Movement {
  key: string;
  mark: string;
  entry: Entry;
  // The run exposed the login, so the operator has to consent again.
  revoke: boolean;
}
export const genesis = (db: Journal): string => db.events[0].spec.digest;
// Runs of the very first builds have no key of their own.
export const unnamed = (journal: string, run: string) =>
  "run:" + journal + ":" + run;
// The run ID or the key that an operator names. Only that exact key has colons.
export function runName(value: string) {
  const [, journal, run] = /^run:([0-9a-f]{64}):(.*)$/.exec(value) ?? [];
  return journal ? unnamed(journal, id(run!)) : id(value);
}

// What the private record keeps. Never the work of an editor chat: an earlier
// build would refuse the whole file and stop every project.
const kept = (
  entries: Entries,
  before: Record<string, Entry> = {},
  after: Record<string, Entry> = {},
) =>
  Object.fromEntries(
    Object.entries({
      ...before,
      ...Object.fromEntries(entries),
      ...after,
    }).filter(([key]) => entries.get(key)?.basis !== notMetered),
  );

function upgrade(held: Parameters<typeof wellFormedFirst>[0]): Held {
  check(wellFormedFirst(held), "Unreadable agent consent record");
  const entries = Object.entries(held.runs).map(([key, value]) => {
    const microUsd = Math.min(value, maxMicroUsd);
    const entry: Entry = {
      run: key.startsWith("run:") ? key.slice(4) : null,
      agent: null,
      mission: null,
      task: null,
      origin: null,
      revision: 0,
      basis: "UNRECORDED",
      microUsd,
      reservedMicroUsd: microUsd,
      capped: true,
      owner: null,
      at: null,
      tokenCount: null,
      elapsedMs: null,
      failure: null,
    };
    return [entry.run ? unnamed(held.journal, entry.run) : key, entry] as const;
  });
  return { ...held, version: 2, runs: Object.fromEntries(entries) };
}

// Everything the operator record knows, over all projects.
class Book {
  readonly entries: Entries = new Map();
  constructor(
    private readonly held: Held[],
    readonly limit: Limit,
  ) {
    for (const { runs } of [...held, limit])
      for (const [key, entry] of Object.entries(runs))
        this.entries.set(key, newer(this.entries.get(key), entry));
  }
  get limitMicroUsd() {
    return this.limit.limitMicroUsd ?? defaultLimitMicroUsd;
  }
  // The spending of one project: what is recorded for its path, for copies of
  // its journal, and for runs that this journal once reserved.
  project(root: string, journal: string): Entries {
    const keys = this.held
      .filter((h) => h.root === root || h.journal === journal)
      .flatMap((h) => Object.keys(h.runs));
    for (const [key, { origin }] of this.entries)
      if (origin === journal) keys.push(key);
    return new Map(keys.map((key) => [key, this.entries.get(key)!]));
  }
}

// The listening server, or null while another process holds the address.
const occupy = (address: string) =>
  new Promise<Server | null>((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(null) : reject(error),
    );
    server.listen(address, () => resolve(server));
  });

// Operator consent, spending and limit, outside the project. An older copy of
// the journal can replace the project state but not this record.
export class Consent {
  readonly #folder: string;
  readonly #file: string;
  readonly #limit: string;
  constructor(
    private readonly config: string,
    private readonly root: string,
  ) {
    this.#folder = join(config, "agent-consent");
    this.#file = join(this.#folder, digest(root) + ".json");
    this.#limit = join(config, "agent-limit.json");
  }
  // It could hold spending, so doubt about one file stops every project.
  #json<T>(path: string, accept: (value: unknown) => T | null): T | null {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    const refusal = "Unreadable agent consent record. Review " + path;
    check(
      stat.isFile() &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        stat.size <= maxBytes,
      refusal,
    );
    let value: T | null = null;
    try {
      value = accept(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // Refused by the next check.
    }
    check(value !== null, refusal);
    return value;
  }
  #read(path: string): Held | null {
    if (lstatSync(path, { throwIfNoEntry: false }))
      privateDirectory(this.#folder);
    return this.#json(path, (value) =>
      wellFormed(value) ? value : upgrade(value),
    );
  }
  #store(path: string, value: object) {
    const data = JSON.stringify(value) + "\n";
    check(
      Buffer.byteLength(data) <= maxBytes,
      "Agent spending record is full. Review " + path,
    );
    privateDirectory(this.config, true);
    if (path !== this.#limit) privateDirectory(this.#folder, true);
    atomic(path, data);
  }
  #write(held: Held) {
    this.#store(this.#file, held);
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
    if (
      held?.optInDigest === null &&
      [...db.records.values()].some(({ spec }) => leakedLogin(spec))
    )
      return "LOGIN_LEAKED";
    if (!held || held.optInDigest !== optInDigest || held.root !== this.root)
      return "OPERATOR_CONSENT_MISSING";
    return this.#contained(db, held) ? null : "JOURNAL_HISTORY_CHANGED";
  }
  book() {
    const names = lstatSync(this.#folder, { throwIfNoEntry: false })
      ? readdirSync(this.#folder).filter((n) => /^[0-9a-f]{64}\.json$/.test(n))
      : [];
    const limit = this.#json(this.#limit, (value) =>
      wellFormedLimit(value) ? value : null,
    );
    return new Book(
      names
        .map((name) => this.#read(join(this.#folder, name)))
        .filter((held) => held !== null),
      limit ?? { version: 1, limitMicroUsd: null, runs: {}, quotas: [] },
    );
  }
  // One writer at a time over all projects. The kernel releases the address
  // with the process, so a crash leaves no stale lock. Take the writer lease of
  // the journal first, and renew it here while waiting.
  async exclusive<T>(work: () => T, renew: () => void = () => {}): Promise<T> {
    check(process.platform === "linux", "Agent spending needs Linux");
    const address = "\0squadron-agent-spending-" + digest(this.config);
    const until = performance.now() + 20000;
    let guard: Server | null;
    while (!(guard = await occupy(address))) {
      check(
        performance.now() < until,
        "Agent spending record busy. Another agent command holds it",
      );
      renew();
      await wait(10 + Math.random() * 40);
    }
    try {
      renew();
      return work();
    } finally {
      await new Promise((done) => guard.close(done));
    }
  }
  // Call the following under exclusive(). Known runs are always kept.
  grant(db: Journal, optInDigest: string, entries: Entries) {
    this.#write({ ...this.#fresh(db, entries), optInDigest });
  }
  // Does not need the journal, so a busy writer cannot delay it.
  revoke() {
    const held = this.#read(this.#file);
    if (held) this.#write({ ...held, optInDigest: null });
  }
  #fresh(db: Journal, entries: Entries): Held {
    return {
      version: 2,
      root: this.root,
      journal: genesis(db),
      optInDigest: null,
      point: { sequence: db.seq, digest: db.events.at(-1)!.spec.digest },
      next: null,
      runs: kept(entries),
    };
  }
  // The intent is stored first, so an interruption before the commit leaves a
  // mark that the journal does not contain.
  around(db: Journal, entries: Entries, move: Movement, commit: () => void) {
    check(move.entry.basis !== notMetered, "Chat work has no cost to keep");
    const held = this.#read(this.#file) ?? this.#fresh(db, entries);
    const contained = this.#contained(db, held);
    if (move.revoke) held.optInDigest = null;
    const save = (entry: Entry, next: string | null) => {
      const { point } = this.#fresh(db, entries);
      this.#write({
        ...held,
        ...(contained ? { point, next } : {}),
        runs: kept(entries, held.runs, { [move.key]: entry }),
      });
    };
    // Only a confirmed reservation can have started a program.
    const first = !entries.has(move.key);
    save(first ? { ...move.entry, basis: "INTENT" } : move.entry, move.mark);
    commit();
    save(move.entry, null);
  }
  // For a run that the journal does not hold.
  amend(db: Journal, entries: Entries, key: string, entry: Entry) {
    const held = this.#read(this.#file) ?? this.#fresh(db, entries);
    this.#write({ ...held, runs: kept(entries, held.runs, { [key]: entry }) });
  }
  setLimit(change: Partial<Omit<Limit, "version">>) {
    this.#store(this.#limit, { ...this.book().limit, ...change });
  }
}
