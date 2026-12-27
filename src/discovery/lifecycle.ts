import { posix } from "node:path";
import { check } from "../policies/files.js";

const product =
  /^(package\.json|pubspec\.yaml|pyproject\.toml|requirements\.txt|Pipfile|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|[\w.-]+\.(?:csproj|fsproj)|composer\.json|Gemfile|Package\.swift|CMakeLists\.txt|mix\.exs|Project\.toml|build\.zig|dune-project|shard\.yml|stack\.yaml|deps\.edn)$/i;
const lock =
  /(?:\.lock(?:\.hcl|\.json)?|lock\.ya?ml|package-lock\.json|go\.sum|package\.resolved|gradle\.lockfile)$/i;
const metadata =
  /^(?:README(?:\.md|\.txt)?|AGENTS\.md|LICENSE(?:\.md|\.txt)?|(?:foundry|web-api|flutter|cli)\.yaml)$/i;
const starter = /^(?:CHANGELOG\.md|CONTRIBUTING\.md|SECURITY\.md|CODEOWNERS)$/i;
const implementation =
  /\.(?:[cm]?[jt]sx?|html|dart|java|py|go|rs|rb|php|kt|swift|scala|cs|cpp|cc|cxx|c|sql|vue|svelte|tf|exs?|zig|hs|jl|lua|pl|clj|erl|fs|ml|proto|graphql|r|hcl|sh|cr)$/i;
type Input = {
  files: { path: string; workspace?: boolean }[];
  excluded: { path: string; reason: string }[];
};
export function boundaries(
  { files, excluded }: Input,
  migration?: { legacy: string; target: string },
) {
  const manifests = files
    .filter((f) => product.test(posix.basename(f.path)))
    .map((f) => f.path);
  const lockfiles = files
    .filter((f) => lock.test(posix.basename(f.path)))
    .map((f) => f.path);
  const products = [...new Set(manifests.map((p) => posix.dirname(p)))].sort();
  const roots = new Set([".", ...products]);
  const ownership = new Map<string, string[]>();
  const owner = (path: string) => {
    let dir = posix.dirname(path);
    while (dir !== "." && !roots.has(dir)) dir = posix.dirname(dir);
    return dir;
  };
  const add = (path: string) => {
    const root = owner(path),
      group = ownership.get(root) ?? [];
    group.push(path);
    ownership.set(root, group);
  };
  for (const f of files) add(f.path);
  const uncertain = excluded.filter(
    (e) =>
      !["generated-or-reserved"].includes(e.reason) &&
      !/(^|\/)(\.git|\.gitignore|\.squadron|\.squadronignore|\.editorconfig)$/.test(
        e.path,
      ),
  );
  for (const e of uncertain) add(e.path);
  const sourceRoots = new Set(
    files.filter((f) => implementation.test(f.path)).map((f) => owner(f.path)),
  );
  const components = [...roots].map((component) => {
    const paths = ownership.get(component) ?? [];
    const meaningful = paths.filter(
      (path) => !metadata.test(posix.basename(path)),
    );
    const source = sourceRoots.has(component);
    if (source)
      return {
        component,
        classification: "BROWNFIELD",
        reason:
          "Implementation or contract file present. Maturity and runtime behavior require review.",
      };
    if (!meaningful.length)
      return {
        component,
        classification: "GREENFIELD",
        reason: paths.length
          ? "Only project guidance or Foundry inputs detected. Preserve existing files."
          : "No product content detected.",
      };
    return {
      component,
      classification: "UNKNOWN",
      reason: meaningful.every((p) => starter.test(posix.basename(p)))
        ? "Administrative files only. Confirm project scope."
        : "Existing assets, exclusions or manifests without recognized implementation. Confirm scope.",
    };
  });
  const multiple =
    products.length > 1 ||
    files.some(
      (f) => f.workspace || /^(?:pnpm-workspace\.yaml|go\.work)$/.test(f.path),
    );
  if (migration)
    check(
      migration.legacy !== migration.target &&
        roots.has(migration.legacy) &&
        roots.has(migration.target),
      "Migration requires distinct observed legacy and target boundaries",
    );
  const global = migration
    ? {
        classification: "MIGRATION",
        reason: "Explicit legacy and target boundaries supplied",
        migration,
      }
    : multiple
      ? {
          classification: "MONOREPO",
          reason:
            "Multiple product manifests or workspace metadata. Confirm boundaries before edits.",
        }
      : (components.find((c) => c.component === products[0]) ?? components[0]);
  return {
    classification: global.classification,
    reason: global.reason,
    ...(migration ? { migration } : {}),
    components,
    products,
    manifests,
    lockfiles,
    instructions: files
      .filter((f) => posix.basename(f.path) === "AGENTS.md")
      .map((f) => f.path),
    assets: uncertain.map((e) => e.path),
  };
}
