import { type Data } from "../domain/record.js";
import { check } from "../policies/files.js";
import type { ProjectView } from "../domain/journal.js";
import {
  type PluginContext,
  type PluginManifest,
  type Contribution,
  type Operator,
  type Contract,
  type Checkpoint,
  type ReadAdapter,
} from "./sdk.js";
import { digest } from "../policies/files.js";
import { validateOutput } from "./sdk.js";

export function bind(
  db: ProjectView,
  plugin: PluginManifest,
  instance: string,
  lock: string,
): ReadAdapter {
  const files = db.records.get("discovery/inventory.yaml")?.spec;
  const docs = db.records.get("documentation/locks/components.yaml")?.spec;
  const inputSize = Math.max(
    files?.files?.length ?? 0,
    files?.excluded?.length ?? 0,
    docs?.locks?.length ?? 0,
  );
  const available =
    !!(
      files?.coverage &&
      Array.isArray(files.files) &&
      Array.isArray(files.excluded) &&
      inputSize <= plugin.spec.config.maxRecords
    ) &&
    (!plugin.spec.extensions.some(
      (x) => x.operator === "documentation.coverage",
    ) ||
      Array.isArray(docs?.locks));
  let status: Checkpoint["status"] = "PENDING",
    drained = false;
  const operators: { [K in Operator]: () => Contract[K] } = {
    "inventory.summary": () => {
      const { eligible, parsed, excluded } = files!.coverage;
      check(
        [eligible, parsed, excluded].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ),
        "Invalid record counters",
      );
      return { eligible, parsed, excluded };
    },
    "inventory.consistency": () => ({
      eligibleMatch: files!.files.length === files!.coverage.eligible,
      exclusionsMatch: files!.excluded.length === files!.coverage.excluded,
      referenced: files!.files.every(
        (file: Data) =>
          typeof file.sha256 === "string" && /^[a-f0-9]{64}$/.test(file.sha256),
      ),
    }),
    "documentation.coverage": () => ({
      total: docs!.locks.length,
      verified: docs!.locks.filter((d: Data) => d.status === "VERIFIED").length,
    }),
  };
  return {
    health() {
      return { available: available && !drained };
    },
    invoke(
      ctx: PluginContext,
      extension: Contribution,
      input: Record<string, never>,
    ) {
      const live = () =>
        !drained &&
        available &&
        performance.now() < ctx.deadline &&
        !ctx.signal.aborted;
      check(
        ctx.instance === instance &&
          ctx.plugin === plugin.metadata.id &&
          ctx.version === plugin.metadata.version &&
          plugin.spec.extensions.includes(extension) &&
          status === "PENDING" &&
          live(),
        "Stale or unavailable plugin instance",
      );
      check(
        input &&
          Object.getPrototypeOf(input) === Object.prototype &&
          Object.keys(input).length === 0,
        "Only empty input is accepted",
      );
      const result = operators[extension.operator]();
      validateOutput(result, extension.operator);
      check(
        live() &&
          Buffer.byteLength(JSON.stringify(result)) <=
            plugin.spec.budgets.maxOutputBytes,
        "Plugin limits exceeded",
      );
      status = "COMPLETED";
      return result;
    },
    checkpoint() {
      return { lock, instance, status, effect: "READ", version: 1 };
    },
    restore(snapshot) {
      check(
        snapshot.version === 1 &&
          snapshot.lock === lock &&
          snapshot.effect === "READ" &&
          snapshot.status === "PENDING",
        "Checkpoint cannot resume",
      );
      status = snapshot.status;
    },
    drain() {
      drained = true;
    },
  };
}

export function inputHash(db: ProjectView, ext: Contribution) {
  const key =
    ext.operator === "documentation.coverage"
      ? "documentation/locks/components.yaml"
      : "discovery/inventory.yaml";
  const entry = db.records.get(key);
  check(entry, "Required registry unavailable");
  return digest(
    JSON.stringify([
      entry.metadata.id,
      entry.metadata.version,
      entry.spec.fingerprint,
    ]),
  );
}
