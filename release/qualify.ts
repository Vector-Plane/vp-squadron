// Read-only observation of one development candidate. No acceptance transition.
import { check } from "../dist/policies/files.js";
import {
  command,
  inspectDevelopmentBuild,
  parameters,
  policy,
  version,
} from "./shared.ts";
command(() => {
  const opts = parameters(false);
  check(!opts.release, "Public release is blocked");
  const { meta, artifacts, workbench } = inspectDevelopmentBuild(
    opts.folder,
    opts.sha256,
  );
  const host = {
    os: process.platform,
    arch: process.arch,
    node: process.version,
  };
  const target = host.os + "-" + host.arch;
  const source = meta.source;
  const matrix = policy.matrix.map(
    (row: { os: string; arch: string; formats: string[]; status: string }) => {
      const local = row.os === host.os && row.arch === host.arch;
      check(
        row.status === (local ? "DEVELOPMENT_ONLY" : "NOT_EXECUTED"),
        "Unexpected platform claim",
      );
      return {
        os: row.os,
        arch: row.arch,
        formats: row.formats,
        status: row.status,
        integrity: local ? "MATCH" : "NOT_EXECUTED",
        lifecycle: "NOT_EXECUTED",
      };
    },
  );
  check(
    matrix.filter((row: { integrity: string }) => row.integrity === "MATCH")
      .length === 1,
    "Expected one local platform",
  );
  return {
    apiVersion: "squadron/v3",
    kind: "QualificationReport",
    observedAt: new Date().toISOString(),
    status: "OBSERVED",
    candidateSha256: opts.sha256,
    policySha256: meta.policy,
    version,
    workbench,
    host,
    target,
    artifacts,
    source: {
      revision: source.revision,
      clean: source.clean,
      treeSha256: source.treeSha256,
      lockSha256: source.lockSha256,
      workbenchLockSha256: source.workbenchLockSha256,
      freshness: "UNKNOWN",
    },
    matrix,
    gates: policy.gates.map((id: string) => ({ id, status: "BLOCKED" })),
    signature: meta.signature,
    release: "BLOCKED",
  };
});
