// Private Linux alpha. Keep the project's package.json byte-identical for
// runtimePin(). npm includes a working README even with a files allowlist,
// so never run the release pack step in the user's source directory.
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readBounded, limit } from "../dist/distribution/archive.js";
import { check, safe } from "../dist/policies/files.js";

// Preserve the reviewed npm entrypoints without inheriting host permission bits.
const executables = new Set([
  "dist/cli/index.js",
  "node_modules/typescript/bin/tsc",
  "node_modules/typescript/bin/tsserver",
  "node_modules/semver/bin/semver.js",
  "node_modules/yaml/bin.mjs",
]);

const required = new Set([
  "package.json",
  "LICENSE.md",
  "SQUADRON.md",
  "site/guide.css",
  "site/guide.js",
  "apps/control-center/center.css",
  "apps/control-center/center.js",
  "apps/control-center/index.html",
  "packages/workbench-kit/mark.png",
  "packages/workbench-kit/LICENSE.md",
  "apps/workbench/NOTICES.md",
  "examples/sample-config/illustrations.yaml",
  "examples/sample-runbook/guide.yaml",
  "templates/exchange/inventory.yaml",
  // Runtime profiles are reviewed individually. Keep private overrides out.
  "config/blueprints/catalog.schema.json",
  "config/blueprints/catalog.yaml",
  "config/blueprints/intent.schema.json",
  "config/detectors/languages.yaml",
  "config/governance/conformance.yaml",
  "config/governance/policy.yaml",
  "config/operations/default.yaml",
  "config/operations/profiles.yaml",
  "config/plugins/trust.yaml",
  "config/policies/documentation.yaml",
  "config/policies/foundry.yaml",
  "config/policies/local.yaml",
  "config/profiles/specialists.yaml",
  "config/routing/default.yaml",
  "config/skills/catalog.json",
  "config/skills/defaults.yaml",
  "config/squadron.defaults.yaml",
  "config/technologies/catalog.yaml",
  "config/ui/academy.yaml",
  "config/ui/agile.yaml",
  "config/ui/architecture.yaml",
  "config/ui/docs.yaml",
  "config/ui/engineering-lab.yaml",
  "config/ui/exchange.yaml",
  "config/ui/finops.yaml",
  "config/ui/git.yaml",
  "config/ui/infrastructure.yaml",
  "config/ui/knowledge.yaml",
  "config/ui/observatory.yaml",
  "config/ui/overview.yaml",
  "config/ui/pipeline.yaml",
  "config/ui/replay.yaml",
  "config/ui/sentinel.yaml",
  "config/ui/settings.yaml",
  "config/ui/sharing.yaml",
  "config/ui/squad-room.yaml",
]);

// Each key is a source subtree. Patterns match files relative to that root.
const inputs = new Map([
  ["dist", /^(?:[\w-]+\/)*[\w-]+\.(?:js|d\.ts)$/],
  ["schemas", /^[\w.-]+\.schema\.json$/],
  ["skills", /^(?:[\w-]+\/)+(?:SKILL\.md|skill\.yaml)$/],
  [
    "plugins/official",
    /^[\w.-]+\/(?:CHANGELOG\.md|README\.md|operators\.yaml|plugin\.yaml)$/,
  ],
  [
    "templates/plugin",
    /^(?:CHANGELOG\.md|README\.md|operators\.yaml|plugin\.yaml)$/,
  ],
  ["templates/skill", /^impact-notes\/(?:SKILL\.md|skill\.yaml)$/],
  ["templates/foundry", /^(?:[\w-]+\/)*[\w.-]+\.tmpl$/],
  [
    "templates/harness-e2e",
    /^(?:package(?:-lock)?\.json|tsconfig\.json|README\.md|config\/catalog\.yaml|src\/[\w-]+\.ts)$/,
  ],
  [
    "examples/sample-runbook",
    /^(?:overview|start|architecture|modules|specifications|decisions|progress|coverage|recovery|releases)\.yaml$/,
  ],
  [
    "apps/workbench/out",
    /^(?:[\w.-]+\/)*(?:[\w.-]+\.(?:css|html|js|png|woff2)|(?:index|__next\.[\w.-]+)\.txt)$/,
  ],
]);

function approved(name: string) {
  if (required.has(name)) return true;
  // These are executable modules used by the CLI, independent of project records.
  if (/^dist\/(?:runbook|specs)\/index\.(?:js|d\.ts)$/.test(name)) return true;
  if (/(^|\/)(?:docs|specs|adrs|runbook|\.\w+)(\/|$)/i.test(name)) return false;
  for (const [prefix, pattern] of inputs)
    if (name.startsWith(prefix + "/"))
      return pattern.test(name.slice(prefix.length + 1));
  return false;
}

export function checkContents(files: Map<string, Buffer>) {
  for (const name of [
    ...required,
    ...executables,
    "dist/specs/index.js",
    "dist/runbook/index.js",
    "templates/harness-e2e/README.md",
    "templates/harness-e2e/package-lock.json",
  ])
    check(files.has(name), "Missing operational package asset");
  for (const name of files.keys())
    check(
      name.startsWith("node_modules/") || approved(name),
      "Unexpected first-party package content",
    );
}

export function stageInputs(root: string, scratch: string, web: boolean) {
  const folder = join(scratch, "input");
  mkdirSync(folder, { mode: 0o700 });
  let remaining = limit;
  let count = 0;
  function copy(name: string) {
    const dest = join(folder, name);
    const bytes = readBounded(safe(root, name), remaining);
    remaining -= bytes.length;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes, { flag: "wx" });
    chmodSync(dest, executables.has(name) ? 0o755 : 0o644);
  }
  function visit(path: string, dependency: boolean) {
    check(path.split("/").length < 20, "Excessive input depth");
    for (const member of readdirSync(safe(root, path), {
      withFileTypes: true,
    })) {
      check(++count <= 8192, "Excessive input count");
      const name = path + "/" + member.name;
      if (member.isDirectory()) visit(name, dependency);
      else {
        check(member.isFile(), "Unexpected special packaging input");
        if (dependency || (!required.has(name) && approved(name))) copy(name);
      }
    }
  }
  for (const name of required) copy(name);
  for (const name of inputs.keys()) {
    if (web || name !== "apps/workbench/out") visit(name, false);
  }
  // Same flat, locked dependency layout required by archive() and inventory().
  const lock = JSON.parse(
    readBounded(safe(root, "package-lock.json"), 4 << 20).toString(),
  );
  for (const [path, info] of Object.entries<{ dev?: boolean }>(lock.packages)) {
    if (!path || info.dev) continue;
    check(
      /^node_modules\/[a-z0-9][a-z0-9_.-]*$/.test(path),
      "Review runtime dependency layout",
    );
    visit(path, true);
  }
  return folder;
}
