#!/usr/bin/env node
import { help } from "./help.js";
async function main() {
  const args = process.argv.slice(2);
  const flags = args.slice(
    0,
    args.includes("--") ? args.indexOf("--") : args.length,
  );
  if (flags.includes("--help") || flags.includes("-h")) {
    console.log(help);
    return;
  }
  if (args.length === 1 && ["--version", "-V", "version"].includes(args[0])) {
    console.log("3.0.0");
    return;
  }
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 14)
    throw Error("Select Node 24.14 or later in the 24.x LTS line.");
  if (
    !args.length &&
    (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI)
  )
    return {
      status: "BLOCKED",
      reason:
        "Use squadron --help or setup --non-interactive --config FILE.yaml [--execute]",
    };
  return (await import("./commands.js")).main();
}
const unsuccessfulStates = new Set([
  "BLOCKED",
  "DENY",
  "DENIED",
  "REQUIRE_APPROVAL",
  "REJECTED",
  "QUARANTINED",
  "INVALID",
  "VIOLATED",
  "NOT_EXECUTED",
  "INCONCLUSIVE",
  "FAILED",
]);

// Reports communicate their gate in decision. Validation returns a separate
// approval field, which does not describe structural validation success.
function unsuccessful(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const status =
    ("status" in value ? value.status : undefined) ??
    ("state" in value ? value.state : undefined);
  if (typeof status === "string") return unsuccessfulStates.has(status);
  if ("decision" in value && "progress" in value && "coverage" in value) {
    return value.decision !== "PASSED";
  }
  return false;
}

process.umask(0o077);
main()
  .then((result) => {
    if (result !== undefined) console.log(JSON.stringify(result, null, 2));
    if (unsuccessful(result)) process.exitCode = 2;
  })
  .catch((e) => {
    console.error(
      JSON.stringify({
        error: e instanceof Error ? e.message : "Operation failed",
      }),
    );
    process.exitCode = 1;
  });
