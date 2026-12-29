#!/usr/bin/env node
import { diagnostic, jsonOutput } from "./output.js";
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "recovery" && args[1] === "inspect") {
    const { inspect } = await import("../recovery/inspect.js");
    return inspect(args.slice(2));
  }
  if (args[0] === "recovery" && args[1] === "watch") {
    const { watch } = await import("../recovery/watch.js");
    return watch(args.slice(2));
  }
  const flags = args.slice(
    0,
    args.includes("--") ? args.indexOf("--") : args.length,
  );
  if (flags.includes("--help") || flags.includes("-h")) {
    const { help } = await import("./help.js");
    console.log(help(process.stdout.isTTY ? process.stdout.columns : 0));
    return;
  }
  if (args.length === 1 && ["--version", "-V", "version"].includes(args[0])) {
    const { version } = await import("../config/version.js");
    console.log(version);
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
  "CONTENT_NOT_OPENED",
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
    if (result !== undefined) console.log(jsonOutput(result));
    if (unsuccessful(result)) process.exitCode = 2;
  })
  .catch((e) => {
    console.error(JSON.stringify({ error: diagnostic(e) }));
    process.exitCode = 1;
  });
