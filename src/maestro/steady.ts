import type { Journal } from "../storage/journal.js";

type View = Pick<Journal, "seq" | "snapshot">;
const tries = 5;

// Follows what other processes recorded meanwhile. It refuses a journal that no
// longer continues the history in memory.
const follow = (db: View) => db.snapshot(() => undefined);

// A reading of the records in memory. It stays true at the sequence it names
// while a mission keeps recording.
export function recorded<T>(db: View, read: () => T): T {
  const found = read();
  follow(db);
  return found;
}

// A reading that also looks outside the journal, as at a process, Git or a
// settings file. It counts only if no event was recorded meanwhile, so it
// never joins two moments. Null means that the project kept recording.
export function steady<T>(db: View, read: () => T): T | null {
  for (let left = tries; left > 0; left--) {
    const { seq } = db;
    const found = read();
    follow(db);
    if (db.seq === seq) return found;
  }
  return null;
}

export const recording = (db: Pick<Journal, "seq">, mission: string) => ({
  ...{ status: "BLOCKED", reason: "PROJECT_RECORDING", mission },
  sequence: db.seq,
  next: "Another process is recording in this project right now. Wait a moment and repeat",
});
