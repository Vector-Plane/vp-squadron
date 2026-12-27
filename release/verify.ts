import { archive } from "../dist/distribution/archive.js";
import { digest, safe, check } from "../dist/policies/files.js";
import { readFileSync } from "node:fs";
import { command, parameters, verify, names, policy } from "./shared.ts";
command(() => {
  const opts = parameters(false);
  const meta = verify(opts.folder, opts.sha256);
  const { release } = archive(
    opts.folder,
    names.npm,
    digest(readFileSync(safe(opts.folder, names.npm))),
  );
  check(
    release.tree === meta.npm.tree && release.sha256 === meta.npm.sha256,
    "Unexpected npm archive identity",
  );
  if (opts.release)
    throw Error(
      "Public release is blocked. Review signatures, platform tests and independent gates",
    );
  return {
    status: "MATCH",
    scope: "local artifact bytes and npm archive structure",
    signature: "UNSIGNED",
    release: "BLOCKED",
    gates: policy.gates,
  };
});
