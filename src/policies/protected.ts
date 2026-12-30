// Files that steer the controls around an agent. An agent result that changes
// one of them is refused, whatever paths its task allows. The list is closed:
// the operator can add paths in the opt-in and nothing can remove one.
const names = new Set([
  // Ownership and governance.
  "codeowners",
  "squadron.md",
  // Instructions that agent programs load by themselves.
  "agent.md",
  "agents.md",
  "agents.override.md",
  "claude.md",
  "claude.local.md",
  "gemini.md",
  // Pipelines and hooks that run code on another machine or at commit time.
  "jenkinsfile",
  "appveyor.yml",
  "appveyor.yaml",
  "azure-pipelines.yml",
  "azure-pipelines.yaml",
  "bitbucket-pipelines.yml",
  "buildspec.yml",
  "buildspec.yaml",
  "cloudbuild.yaml",
  "cloudbuild.yml",
  "githooks",
  "git-hooks",
  // Installed code.
  "node_modules",
]);
// Hook settings, and editor settings that can start tasks.
const forms = /^lefthook(?:-local)?\.(?:ya?ml|toml|json)$|\.code-workspace$/;
const locks =
  /[.-]lock(?:b|file)?(?:\.(?:json|ya?ml|hcl))?$|^(?:npm-shrinkwrap\.json|go\.sum|package\.resolved)$/;

// The parts of a path as a file system that ignores case, Unicode form,
// invisible characters or trailing dots could read them.
const parts = (path: string) =>
  path
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC")
    .split(/[\\/]/)
    .map((part) => part.replace(/(?<=.)(?::.*|[. ]+)$/u, ""));

// `extra` holds the paths that the operator added, each with its contents.
export function isProtected(path: string, extra: readonly string[] = []) {
  const found = parts(path);
  return (
    found[0] === "runbook" ||
    // Covers .git, .github, .squadron, .claude, .husky and similar.
    found.some(
      (p) =>
        p.startsWith(".") || names.has(p) || locks.test(p) || forms.test(p),
    ) ||
    extra.some((entry) => parts(entry).every((p, i) => p === found[i]))
  );
}

// For a changed file. A folder with a file named HEAD can be a whole Git
// repository without a .git name, and Git runs commands from its settings.
export const isProtectedFile = (path: string, extra: readonly string[]) =>
  isProtected(path, extra) || parts(path).at(-1) === "head";
