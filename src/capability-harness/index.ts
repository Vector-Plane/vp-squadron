import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { compiler } from "../discovery/compiler.js";
import { discover } from "../discovery/index.js";

// Synthetic, versioned calibration input. No repository content enters the trial.
const task = {
  id: "inventory-v1",
  file: "entry.ts",
  input:
    "export interface Flight { altitude:number }\nexport function ascend(f:Flight) { return f.altitude + 1 }",
  expected: ["contract:Flight", "symbol:ascend"],
};

// A fixed, deterministic grader external to the analyzer. It cannot confer human
// review or model credentials. Precision and recall share an exact set oracle.
function grade(snapshot: ReturnType<typeof discover>) {
  const labels = new Set(
    snapshot.files.flatMap((file) => [
      ...file.symbols.map((v) => "symbol:" + v),
      ...file.contracts.map((v) => "contract:" + v),
    ]),
  );
  return (
    task.expected.filter((label) => labels.has(label)).length /
    new Set([...task.expected, ...labels]).size
  );
}

export function calibrate() {
  const directory = mkdtempSync(join(tmpdir(), "vp-qualification-"));
  try {
    writeFileSync(join(directory, task.file), task.input, {
      mode: 0o600,
      flag: "wx",
    });
    // Load the parser first, so the latency covers only the inventory.
    const { version } = compiler();
    const started = performance.now();
    const first = discover(directory);
    const elapsed = performance.now() - started;
    const quality = grade(first);
    const resume = discover(directory, first);
    const recovery =
      resume.delta.reused === 1 && first.fingerprint === resume.fingerprint
        ? grade(resume)
        : 0;
    const metrics = {
      quality,
      domainFit: 1,
      reliability: quality === 1 ? 1 : 0,
      latencyMs: elapsed,
      cost: 0,
      recovery,
      compatibility: first.coverage.parsed === 1 ? 1 : 0,
    };
    return {
      id: "local-ast",
      grade:
        Math.min(quality, recovery, metrics.compatibility) === 1
          ? "G0"
          : "UNKNOWN",
      host: "node",
      runtime: process.version,
      model: "NOT_APPLICABLE",
      version,
      domain: "typescript",
      task: task.id,
      measuredAt: new Date().toISOString(),
      samples: 1,
      metrics,
      evaluation: "fixed-symbol-oracle-v1",
      scope:
        "Single synthetic AST inventory and incremental state reuse; cost is provider fee only",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
