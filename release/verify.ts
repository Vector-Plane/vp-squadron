import { command, parameters, inspectCandidate, policy } from "./shared.ts";
command(() => {
  const opts = parameters(false);
  inspectCandidate(opts.folder, opts.sha256);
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
