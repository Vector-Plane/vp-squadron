import type { ConfiguredCheck } from "./check-settings.js";
import type { CandidateRepository } from "./repository.js";
import { CommandReader } from "./scripts.js";

// A changed file that can alter what a check does. SCRIPTS and COMMAND_FILE
// define the command itself. The others make its result say less, so the
// operator must see them.
export interface Notice {
  path: string;
  kind: "COMMAND_FILE" | "SCRIPTS" | "CONFIGURATION" | "TESTS";
}

// Part of every result, so that the preview can show it.
export const definitionLimits =
  "Only files named in the configured commands and in their package.json scripts, and the recipe file of tools such as make, are protected. Files that those files import, code in node -e, patterns and the settings of other tools can change. The list of settings files is not complete.";

const manifest = /(?:^|\/)package\.json$/;
const lockfile =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|bun\.lockb|[^/]+\.lock|go\.(?:mod|sum)|requirements[^/]*\.txt)$/i;
// Common names only. A tool can read a file that is not listed here.
const configuration = new RegExp(
  "(?:^|/)(?:" +
    [
      "[^/]*\\.(?:config|conf|setup)\\.[^/]+",
      "[jt]sconfig[^/]*\\.json",
      "(?:gnu)?makefile|justfile|rakefile|gemfile|cmakelists\\.txt|pom\\.xml",
      "(?:gulpfile|gruntfile|vagrantfile|dockerfile)(?:\\.[^/]+)?",
      "taskfile[^/]*\\.ya?ml",
      "(?:conftest|setup|noxfile)\\.py",
      "(?:biome|turbo|nx|lerna|deno|babel)\\.jsonc?",
      "[^/]+\\.(?:toml|ini|cfg|mk|just|cmake|rake|gradle|gradle\\.kts)",
    ].join("|") +
    ")$",
  "i",
);
const tests =
  /(?:^|\/)(?:tests?|specs?|__tests__|e2e|fixtures)\/|[._-](?:test|spec)\.[^/]+$/i;

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "bundleDependencies",
  "bundledDependencies",
  "overrides",
  "resolutions",
  "pnpm",
  "workspaces",
  "packageManager",
];

// Null when the file is absent or is not a JSON object.
function fields(data: Buffer | null, names: string[]) {
  if (!data) return null;
  try {
    const value = JSON.parse(data.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    return JSON.stringify(names.map((name) => value[name] ?? null));
  } catch {
    return null;
  }
}

// Compares the commit with its parent. The installed dependencies belong to the
// parent, so a change of their definition cannot be checked with them.
export function inspectDefinitions(
  repository: CandidateRepository,
  commit: string,
  paths: readonly string[],
  checks: readonly ConfiguredCheck[],
): { dependencies: string[]; notices: Notice[]; unresolved: string[] } {
  const parent = repository.parent(commit);
  const changed = (path: string, names: string[]) => {
    const [before, after] = [parent, commit].map((revision) =>
      fields(repository.read(revision, path), names),
    );
    return before === null || after === null || before !== after;
  };
  // Read from the parent, because the commit cannot redefine a script.
  const commands = new CommandReader(
    repository.read(parent, "package.json"),
    repository.modes(parent),
    checks,
  );
  const notices = paths.flatMap((path): Notice[] => {
    if (commands.names(path)) return [{ path, kind: "COMMAND_FILE" }];
    if (manifest.test(path) && changed(path, ["scripts"]))
      return [{ path, kind: "SCRIPTS" }];
    if (manifest.test(path) || configuration.test(path))
      return [{ path, kind: "CONFIGURATION" }];
    return tests.test(path) ? [{ path, kind: "TESTS" }] : [];
  });
  const dependencies = paths.filter(
    (path) =>
      lockfile.test(path) ||
      (manifest.test(path) && changed(path, dependencyFields)),
  );
  return { dependencies, notices, unresolved: [...commands.unresolved] };
}
