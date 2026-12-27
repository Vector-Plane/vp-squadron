import type { Journal } from "../storage/journal.js";
import { load, type Data } from "../domain/record.js";
import { allowedInput } from "../governance/index.js";
import { check, digest } from "../policies/files.js";
import { validateMessage } from "./git.js";
import type { Package } from "./registry.js";

// The reference labels come from the caller's isolated versioned catalog.
// Neither the dataset nor the benchmark assigns competency or changes a lock.
export function evaluate(
  root: Journal,
  packages: Package[],
  file?: string,
  prior?: Data,
) {
  const summary = {
    runtime: process.versions.node,
    host: process.platform,
    packageCount: packages.length,
    schemas: "VALID",
    status: "OBSERVED",
    model: null,
    qualification: "UNKNOWN",
    independentReview: "BLOCKED",
    promotion: "BLOCKED",
  };
  if (!file)
    return {
      ...summary,
      samples: 0,
      behavior: "NOT_EXECUTED",
      reason:
        "Supply a versioned, non-sensitive evaluation dataset with independent reference labels.",
    };
  const data = load(allowedInput(root, file));
  check(
    data.version === 1 &&
      data.skill === "squadron.git.message-validation" &&
      Array.isArray(data.samples) &&
      data.samples.length > 0 &&
      data.samples.length <= 32 &&
      typeof data.reference === "string" &&
      data.reference.length > 0,
    "Use a version 1 labeled guard dataset",
  );
  const start = performance.now();
  const rows: {
    index: number;
    expected: string;
    observed: string;
    ms: number;
    inputDigest: string;
  }[] = [];
  for (const sample of data.samples) {
    check(
      typeof sample.message === "string" &&
        ["VALID", "BLOCKED"].includes(sample.expected) &&
        Buffer.byteLength(sample.message) <= 512,
      "Invalid evaluation sample",
    );
    const before = performance.now();
    check(before - start < 20000, "Evaluation budget exceeded");
    const result = validateMessage(Buffer.from(sample.message));
    rows.push({
      index: rows.length,
      expected: sample.expected,
      observed: result.status,
      ms: performance.now() - before,
      inputDigest: result.messageDigest,
    });
  }
  const fp = rows.filter(
    (r) => r.expected === "VALID" && r.observed === "BLOCKED",
  ).length;
  const fn = rows.filter(
    (r) => r.expected === "BLOCKED" && r.observed === "VALID",
  ).length;
  const dataset = digest(JSON.stringify(data));
  const accuracy = (rows.length - fp - fn) / rows.length;
  const baseline =
    prior?.dataset === dataset && typeof prior.accuracy === "number"
      ? prior.accuracy
      : null;
  return {
    ...summary,
    skill: data.skill,
    dataset,
    rows,
    ms: performance.now() - start,
    samples: rows.length,
    falseRejections: fp,
    falseAcceptances: fn,
    accuracy,
    baseline,
    regressed: baseline === null ? null : baseline > accuracy,
    status: fn || fp ? "FAILED" : "OBSERVED",
    limits:
      "Caller-supplied labels have no trusted evaluator identity. No model, recovery or token-cost result.",
  };
}
