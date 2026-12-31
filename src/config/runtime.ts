import { availableParallelism, cpus, freemem, totalmem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { enforce, policy } from "../governance/index.js";
import { recorded } from "../maestro/steady.js";
import type { Journal } from "../storage/journal.js";
import { storage } from "./doctor.js";

function measured(read: () => number) {
  try {
    const value = read();
    if (Number.isSafeInteger(value) && value >= 0) return value;
  } catch {
    // Unavailable OS counters do not describe a healthy or an idle host.
  }
  return null;
}

function counters() {
  try {
    return cpus().map(({ times }) => {
      const { user, nice, sys, idle, irq } = times;
      return { busy: user + nice + sys + irq, idle };
    });
  } catch {
    return [];
  }
}

function busyPercent(
  before: ReturnType<typeof counters>,
  after: typeof before,
) {
  if (before.length !== after.length) return null;
  let busy = 0;
  let idle = 0;
  for (const [i, previous] of before.entries()) {
    const work = after[i].busy - previous.busy;
    const rest = after[i].idle - previous.idle;
    if (work < 0 || rest < 0) return null;
    busy += work;
    idle += rest;
  }
  const total = busy + idle;
  return total > 0 ? Math.round((1000 * busy) / total) / 10 : null;
}

function scope(reader: Journal) {
  enforce(reader, "host.read", "runtime status");
  return enforce(reader, "mission.inspect", "journal").policyHash;
}

export async function runtimeStatus(reader: Journal) {
  const initial = scope(reader);
  const start = performance.now();
  const before = counters();
  await delay(250);
  const after = counters();
  const resources = {
    cpuBusyPercent: busyPercent(before, after),
    sampleMs: Math.round(performance.now() - start),
    availableParallelism: measured(availableParallelism),
    totalMemoryBytes: measured(totalmem),
    freeMemoryBytes: measured(freemem),
    freeDiskBytes: measured(() => storage(reader.root).freeBytes),
    battery: "UNKNOWN",
    thermal: "UNKNOWN",
    gpu: "UNKNOWN",
  };
  const { maxParallel } = recorded(reader, () => policy(reader));
  if (initial !== scope(reader)) throw Error("Runtime scope changed");
  return {
    schema: "squadron/v3",
    status: "OBSERVED",
    readOnly: true,
    scope: "local",
    observedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    sequence: reader.seq,
    maxParallel,
    resources,
    daemon: "UNKNOWN",
    provider: "UNKNOWN",
    relay: "UNKNOWN",
    queueDepth: "UNKNOWN",
    lastVerifiedCheckpoint: "UNKNOWN",
  };
}
