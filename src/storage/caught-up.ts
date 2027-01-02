import { setTimeout as wait } from "node:timers/promises";
import type { Journal } from "./journal.js";

// The file check that comes before a command decides anything. Another process
// can write while this one waits for the store, and its YAML files appear just
// after its commit. New events mean another look. Without them, a file may be
// late only if the last event was recent. Nothing of the command has run yet,
// so nothing is repeated.
const lateMs = 2000;
export async function caughtUp(db: Journal, compare = () => db.project()) {
  const end = performance.now() + 10000;
  const last = Date.parse(db.events.at(-1)?.metadata.createdAt ?? "");
  const recent = Math.abs(Date.now() - last) < lateMs;
  let until: number | undefined;
  let changedCuts = 0;
  for (;;) {
    try {
      return compare();
    } catch (error) {
      const { seq } = db;
      if (db.readOnly && performance.now() >= end) throw error;
      db.followProjection(error, changedCuts < 4);
      const now = performance.now();
      if (db.seq > seq) {
        // A hot writer must not make a reader chase an unbounded tail.
        // Late publication at the same cut keeps its normal grace period.
        changedCuts++;
        until = now + lateMs;
      }
      until ??= recent ? now + lateMs : now;
      const deadline = Math.min(until, end);
      if (now >= deadline) throw error;
      await wait(25);
      // A suspended reader must not start another walk after its budget.
      if (db.readOnly && performance.now() >= deadline) throw error;
    }
  }
}
