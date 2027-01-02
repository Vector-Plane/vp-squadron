import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomic, digest } from "../policies/files.js";
import type { Entry } from "../domain/record.js";

const maxBytes = 16 * 1024 * 1024;
const hex = /^[0-9a-f]{64}$/;

export const sealOf = (record: Entry, bytes: Buffer) =>
  digest(digest(JSON.stringify(record)) + digest(bytes));

// Remembers which projected bytes were already compared with which journal
// record, so an unchanged file costs one hash instead of a YAML round trip.
// A missing, damaged or unmatched seal falls back to the full comparison.
// Seals share the owner-only custody of the journal and are not authenticated.
// Remove the file to force a complete independent comparison.
export class ProjectionSeals {
  private readonly file: string;
  private seals = new Map<string, string>();
  private changed = false;
  constructor(root: string) {
    this.file = join(root, ".squadron/projection-seals.json");
    try {
      const st = lstatSync(this.file, { throwIfNoEntry: false });
      if (
        !st?.isFile() ||
        st.uid !== process.getuid?.() ||
        st.mode & 0o077 ||
        st.size > maxBytes
      )
        return;
      const stored = JSON.parse(readFileSync(this.file, "utf8"));
      if (stored?.version !== 1 || !Array.isArray(stored.seals)) return;
      for (const [path, seal] of stored.seals)
        if (typeof path === "string" && hex.test(seal))
          this.seals.set(path, seal);
    } catch {
      this.seals = new Map();
    }
  }
  matches(path: string, record: Entry, bytes: Buffer) {
    const known = this.seals.get(path);
    return known !== undefined && known === sealOf(record, bytes);
  }
  add(path: string, record: Entry, bytes: Buffer) {
    this.keep(path, sealOf(record, bytes));
  }
  keep(path: string, seal: string) {
    this.seals.set(path, seal);
    this.changed = true;
  }
  save(validate?: () => void) {
    if (!this.changed) return;
    try {
      atomic(
        this.file,
        JSON.stringify({ version: 1, seals: [...this.seals] }),
        validate,
      );
      this.changed = false;
    } catch {
      // The next complete check can rebuild it. Never fail a verified journal.
    }
  }
}
