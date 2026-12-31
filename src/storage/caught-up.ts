import { setTimeout as wait } from "node:timers/promises";
import type { Journal } from "./journal.js";

// The file check that comes before a command decides anything. Another process
// can write while this one waits for the store, and its YAML files appear just
// after its commit. New events mean another look. Without them, a file may be
// late only if the last event was recent. Nothing of the command has run yet,
// so nothing is repeated.
const lateMs = 2000;
export async function caughtUp(db: Journal) {
  const end = performance.now() + 10000;
  const last = Date.parse(db.events.at(-1)?.metadata.createdAt ?? "");
  const recent = Math.abs(Date.now() - last) < lateMs;
  let until: number | undefined;
  for (;;) {
    try {
      return db.project();
    } catch (error) {
      const { seq } = db;
      db.follow();
      const now = performance.now();
      if (db.seq > seq) until = now + lateMs;
      until ??= recent ? now + lateMs : now;
      if (now >= Math.min(until, end)) throw error;
      await wait(25);
    }
  }
}
