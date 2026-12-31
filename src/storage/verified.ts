import { createHash, type Hash } from "node:crypto";
import { digest } from "../policies/files.js";
import type { Entry } from "../domain/record.js";

type Records = Map<string, Entry>;
type Advance = (tail: Entry[], records: Records, prefix: Entry[]) => Records;

// Entries are shared between readers, so none of them may change one.
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

const absorb = (hash: Hash, seq: unknown, body: string) =>
  hash.update(seq + ":" + body.length + ":").update(body);

// The history one long-lived process has already validated. Every opening reads
// all stored bytes again. Only a history with exactly the same bytes skips the
// validation, and anything else is validated from the first event. The digest
// stays in this process, so no file can claim that a journal was checked.
export class VerifiedHistory {
  events: Entry[] = [];
  records: Records = new Map();
  private count = 0;
  // Over every stored byte up to count, still open for the events that follow.
  private known = createHash("sha256");
  private readonly files = new Map<string, { record: Entry; bytes: string }>();

  open(
    read: () => Iterable<Record<string, unknown>>,
    advance: Advance,
  ): { events: Entry[]; records: Records } {
    const hash = createHash("sha256");
    const tail: Entry[] = [];
    let n = 0;
    let intact = !this.count;
    for (const row of read()) {
      const body = String(row.body);
      absorb(hash, row.seq, body);
      if (++n > this.count) tail.push(JSON.parse(body));
      else if (n === this.count) {
        intact = hash.copy().digest().equals(this.known.copy().digest());
        if (!intact) break;
      }
    }
    if (!intact) {
      this.events = [];
      this.records = new Map();
      this.count = 0;
      this.known = createHash("sha256");
      this.files.clear();
      return this.open(read, advance);
    }
    if (tail.length) {
      this.records = advance(freeze(tail), this.records, this.events);
      this.append(tail);
      this.count = n;
      this.known = hash;
    }
    return { events: [...this.events], records: new Map(this.records) };
  }
  // One by one, since the arguments of a single call have a limit.
  private append(tail: Entry[]) {
    for (const event of tail) this.events.push(event);
  }
  // The events that another reader with the given history finds after it. They
  // are kept here too when that history is this one, so there is one copy.
  follow(
    rows: Iterable<Record<string, unknown>>,
    history: { events: Entry[]; records: Records },
    advance: Advance,
  ) {
    const { events, records } = history;
    const tail: Entry[] = [];
    const from = this.count - events.length;
    // Hash only the suffix beyond the shared prefix. A late malformed page
    // must leave the previously validated digest intact.
    const hash = this.known.copy();
    for (const row of rows) {
      const own = this.events[events.length + tail.length];
      const body = String(row.body);
      if (tail.length >= from) absorb(hash, row.seq, body);
      tail.push(
        own && JSON.stringify(own) === row.body
          ? own
          : freeze<Entry>(JSON.parse(body)),
      );
    }
    const next = advance(tail, records, events);
    const last = from ? tail[from - 1] : events.at(-1);
    if (from >= 0 && last === this.events.at(-1)) {
      // Computed from the kept records. The reader can be a writer whose own
      // records may still change.
      const fresh = tail.slice(from);
      this.records = advance(fresh, this.records, this.events);
      this.known = hash;
      this.append(fresh);
      this.count = this.events.length;
    }
    return { tail, records: next };
  }
  // Whether a projected file still has the bytes compared with this record.
  matches(path: string, record: Entry, bytes: Buffer) {
    const file = this.files.get(path);
    return file?.record === record && file.bytes === digest(bytes);
  }
  add(path: string, record: Entry, bytes: Buffer) {
    this.files.set(path, { record, bytes: digest(bytes) });
  }
}
const histories = new Map<string, VerifiedHistory>();
export const verifiedHistory = (root: string) => histories.get(root);
// Only the supervisor opens the same journal again and again.
export function keepVerified(root: string) {
  if (!histories.has(root)) histories.set(root, new VerifiedHistory());
}
