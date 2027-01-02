import { parentPort, workerData } from "node:worker_threads";
import { currentSettings, rawHash } from "../config/local.js";
import { checkComparison } from "../governance/index.js";
import { check } from "../policies/files.js";
import { limits } from "../profiles/index.js";
import { bindProfile } from "../profiles/limits.js";
import { ScanBoundary } from "./scan-boundary.js";
import { comparisonRemaining } from "./cache-age.js";
import { discover, type ProjectState } from "./index.js";

const { root, pin, project, policyHash } = workerData as {
  root: string;
  pin: string | null;
  project: string;
  policyHash: string;
};
const settings = currentSettings();
bindProfile(() => {
  check(rawHash() === pin, "Configuration changed");
  return settings ? limits(settings) : null;
});

const authorize = () => checkComparison(root, project, policyHash);
const port = parentPort;
check(port, "Project comparison requires a worker");
port.on("message", (started: unknown) => {
  let state: ProjectState | null = null;
  try {
    check(
      started !== null &&
        typeof started === "object" &&
        "activeMs" in started &&
        typeof started.activeMs === "number" &&
        Number.isFinite(started.activeMs) &&
        started.activeMs >= 0 &&
        "wallMs" in started &&
        typeof started.wallMs === "number" &&
        Number.isSafeInteger(started.wallMs) &&
        started.wallMs > 0,
      "Invalid comparison start",
    );
    const start = { activeMs: started.activeMs, wallMs: started.wallMs };
    comparisonRemaining(start);
    authorize();
    const { revision, fingerprint } = discover(root, undefined, {
      beforeGit: authorize,
      boundary: new ScanBoundary(),
      started: start,
    });
    comparisonRemaining(start);
    authorize();
    comparisonRemaining(start);
    state = { revision, fingerprint };
  } catch {
    // Do not send scanner errors, file contents or paths to the parent.
  }
  port.postMessage({ state });
});
