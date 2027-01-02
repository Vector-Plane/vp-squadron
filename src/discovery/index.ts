import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { isUtf8 } from "node:buffer";
import { delimiter, isAbsolute, join, posix, resolve } from "node:path";
import ignore from "ignore";
import { boundaries } from "./lifecycle.js";
import { analyze, safeLabel } from "./analyze.js";
import type { ScanBoundary } from "./scan-boundary.js";
import { comparisonRemaining, type CacheTime } from "./cache-age.js";
import { compilerVersion } from "./compiler.js";
import { withoutLongBlanks } from "../policies/condense.js";

const engine = "3.0.0/ast4/ts-" + compilerVersion;
const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const generated =
  /^(?:node_modules|jspm_packages|target|build|dist|vendor|out|coverage|cache|generated|__pycache__|venv|artifacts|logs|(?:.*-)?harness-e2e)$|(?:\.min|\.generated)\./i;
const denied =
  /(?:\.env|\.pem$|\.key$|\.p12$|\.pfx$|id_rsa|id_ed25519|private|confidential|dataset|customer|backup|\.sqlite|\.db$|\.csv$|^data$|^dump|^vault|passwd|keystore|^env\.)/i;
const eligible =
  /\.(?:[cm]?[jt]sx?|html|css|java|py|go|rs|rb|php|kt|scala|cs|cpp|cc|cxx|h|c|sql|vue|svelte|graphql|proto|xml|json|yaml|yml|toml|tf|sh|md|lock|dart|swift|kts|gradle|csproj|fsproj|fs|props|proto|hcl|ml|jl|lua|erl|exs?|zig|hs|pl|cr|clj|edn|r|gemspec|cabal|opam|lockfile|pbxproj)$|^(?:Dockerfile(?:\.[a-z0-9-]+)?|Makefile|go\.(?:mod|sum|work)|Gemfile|Pipfile|CMakeLists\.txt|requirements[\w.-]*\.txt|Package\.resolved|dune-project|\.(?:nvmrc|node-version|java-version|python-version|ruby-version|tool-versions))$/i;
const contentSensitive =
  /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:gh[pousr]_[\w-]{20,}|AKIA[A-Z0-9]{16}|sk-[\w-]{16,})|(?:password|api[_-]?key|token|secret)\s*["']?\s*[:=]\s*["'][^"'\s]{4}/i;

type File = ReturnType<typeof analyze> & { path: string; sha256: string };
type Edge = { from: string; to: string };
interface Snapshot {
  engine: string;
  files: File[];
  architecture: { edges: Edge[] };
}
type Rule = { prefix: string; matcher: ignore.Ignore };

function git(
  root: string,
  args: string[],
  beforeGit?: () => void,
  remaining?: () => number,
) {
  remaining?.();
  beforeGit?.();
  const result = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", beforeGit ? "pipe" : "ignore"],
      env: {
        ...(beforeGit && { LC_ALL: "C" }),
        PATH: (process.env.PATH ?? "")
          .split(delimiter)
          .filter(isAbsolute)
          .join(delimiter),
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      timeout: Math.min(4000, remaining?.() ?? 4000),
      maxBuffer: 4_000_000,
    },
  );
  // The grant can change while Git is running. Do not consume a result
  // or take the unversioned path on an interrupted protected comparison.
  beforeGit?.();
  remaining?.();
  if (beforeGit && (result.error || result.signal || result.status === null))
    throw new Error("Git comparison unavailable");
  return result;
}

// Never recurse into nested products with separate VCS authority or follow links.
export function read(root: string, path: string) {
  const absolute = join(root, path);
  if (realpathSync(absolute) !== absolute) throw new Error("Linked file");
  const fd = openSync(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > 1_048_576)
      throw new Error("Unsafe file");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function graph(files: File[]) {
  const edges: Edge[] = [],
    paths = new Set(files.map((f) => f.path));
  for (const file of files)
    for (const specifier of file.imports) {
      if (!specifier.startsWith(".")) continue;
      const base = posix.join(posix.dirname(file.path), specifier);
      const source = base.replace(/\.[cm]?jsx?$/, "");
      const to = [
        base,
        ...[
          ".ts",
          ".tsx",
          ".js",
          ".jsx",
          ".mts",
          ".cts",
          ".mjs",
          ".cjs",
        ].flatMap((ext) => [source + ext, source + "/index" + ext]),
      ].find((path) => paths.has(path));
      if (to) edges.push({ from: file.path, to });
    }
  return edges;
}

export function hasProjectMarker(dir: string) {
  const stat = (name: string) =>
    lstatSync(join(dir, name), { throwIfNoEntry: false });
  if (stat(".squadron")) return true;
  const runbook = stat("runbook");
  if (!runbook) return false;
  // Never follow a linked runbook to inspect its markers.
  return (
    !runbook.isDirectory() ||
    !!stat("runbook/index.yaml") ||
    !!stat("runbook/manifest.yaml")
  );
}

export type ProjectState = Pick<
  ReturnType<typeof discover>,
  "revision" | "fingerprint"
>;

function repositoryState(
  probe: (args: string[]) => ReturnType<typeof git>,
  protectedRead: boolean,
  trackBranch: boolean,
) {
  const repo = probe(["rev-parse", "--show-toplevel"]);
  const inRepo = repo.status === 0;
  if (
    protectedRead &&
    !inRepo &&
    (repo.status !== 128 ||
      repo.stderr.trim() !==
        "fatal: not a git repository (or any of the parent directories): .git")
  )
    throw new Error("Git repository unavailable");
  const head = inRepo
    ? probe([
        "rev-parse",
        "--verify",
        ...(protectedRead ? ["--quiet"] : []),
        "HEAD",
      ])
    : null;
  const revision = head?.stdout?.trim() ?? "";
  let branch = "";
  if (protectedRead && head) {
    // A newly initialized repository has a symbolic HEAD but no commit.
    if (head.status === 1) {
      const symbolic = probe(["symbolic-ref", "--quiet", "HEAD"]);
      const ref = symbolic.stdout.trim();
      branch = ref;
      if (
        revision ||
        symbolic.status !== 0 ||
        !/^refs\/heads\/[^\s]+$/.test(ref) ||
        probe(["show-ref", "--verify", "--quiet", ref]).status !== 1
      )
        throw new Error("Git revision unavailable");
    } else if (
      head.status !== 0 ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)
    ) {
      throw new Error("Git revision unavailable");
    }
  }
  if (trackBranch && inRepo && revision) {
    const symbolic = probe(["symbolic-ref", "--quiet", "HEAD"]);
    branch = symbolic.stdout.trim();
    if (symbolic.status !== (branch ? 0 : 1))
      throw new Error("Git branch unavailable");
  }
  return { inRepo, revision, branch, top: inRepo ? repo.stdout : "" };
}

export function discover(
  root: string,
  previous?: Snapshot,
  options: {
    skipNestedProjects?: boolean;
    beforeGit?: () => void;
    boundary?: ScanBoundary;
    /** @internal Only for a worker comparison. */
    started?: CacheTime;
  } = {},
) {
  const { boundary, started } = options;
  const remaining =
    boundary && started ? () => comparisonRemaining(started) : undefined;
  remaining?.();
  root = resolve(root);
  if (realpathSync(root) !== root)
    throw new Error("Discovery root must be canonical");
  const probe = (args: string[]) => git(root, args, options.beforeGit, remaining);
  // Git can consult exclusions outside the scanned tree. Keep only the
  // original batches and their decisions, bounded by the entry budget.
  const exclusions: { paths: string[]; ignored: string }[] = [];
  function checkIgnore(paths: string[]) {
    const result = probe(["check-ignore", "--no-index", "--", ...paths]);
    if (
      result.error ||
      (result.status !== 0 && result.status !== 1) ||
      (boundary && result.stderr)
    )
      throw new Error("Unable to verify Git exclusions");
    return result.stdout;
  }
  const initial = repositoryState(probe, !!options.beforeGit, !!boundary);
  const { inRepo, revision } = initial;
  const old = previous?.engine === engine ? previous : undefined;
  const cache = new Map(old?.files.map((f) => [f.path, f]));
  const excluded: { path: string; reason: string }[] = [];
  const files: File[] = [],
    changed: string[] = [];
  let bytes = 0,
    entries = 0;
  function skip(path: string, reason: string) {
    excluded.push({
      path: safeLabel(path) ? path : "redacted-" + hash(path).slice(0, 12),
      reason,
    });
  }
  function walk(prefix: string, parents: Rule[]) {
    remaining?.();
    const dir = resolve(root, prefix);
    if (realpathSync(dir) !== dir)
      throw new Error("Workspace changed during recognition");
    boundary?.directory(dir);
    if (prefix && options.skipNestedProjects && hasProjectMarker(dir))
      return skip(prefix, "nested-project");
    const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    if (prefix && items.some((item) => item.name === ".git"))
      return skip(prefix, "separate-repository");
    if (!inRepo && items.some((item) => item.name === ".git"))
      throw new Error("Git metadata unavailable; check repository trust");
    if ((entries += items.length) > 30000 || prefix.split("/").length > 48)
      throw new Error("Recognition budget exceeded; narrow target");
    const rules = parents.slice();
    for (const name of [".gitignore", ".squadronignore"]) {
      remaining?.();
      if (items.some((item) => item.name === name)) {
        const raw = boundary
          ? boundary.read(join(dir, name))
          : read(root, prefix + name);
        if (!isUtf8(raw)) throw new Error("Invalid ignore file encoding");
        rules.push({ prefix, matcher: ignore().add(raw.toString()) });
      }
    }
    const candidates = items.filter((item) => {
      const { name } = item;
      const path = prefix + name;
      if (
        (name.startsWith(".") &&
          !(
            item.isFile() &&
            /^\.(?:nvmrc|node-version|java-version|python-version|ruby-version|tool-versions|terraform\.lock\.hcl|gitlab-ci\.yml)$/.test(
              name,
            )
          ) &&
          !(item.isDirectory() && !prefix && name === ".github")) ||
        (prefix === ".github/" && name !== "workflows") ||
        (prefix.startsWith(".github/workflows/") && !/\.ya?ml$/i.test(name)) ||
        denied.test(name) ||
        !safeLabel(name) ||
        name.includes(":")
      )
        skip(path, "protected");
      else if (
        generated.test(name) ||
        (!prefix && /^(runbook|evidence)$/i.test(name))
      )
        skip(path, "generated-or-reserved");
      else return true;
      return false;
    });
    const ignored = new Set<string>();
    for (let start = 0; inRepo && start < candidates.length; start += 128) {
      const paths = candidates
        .slice(start, start + 128)
        .map((item) => prefix + item.name);
      const output = checkIgnore(paths);
      if (boundary) exclusions.push({ paths, ignored: output });
      output.split(/\r?\n/).forEach((p) => ignored.add(p));
    }
    for (const item of candidates) {
      remaining?.();
      const path = prefix + item.name;
      const key = path + (item.isDirectory() ? "/" : "");
      if (
        ignored.has(path) ||
        rules.some((rule) =>
          rule.matcher.ignores(key.slice(rule.prefix.length)),
        )
      ) {
        skip(path, "ignored");
        continue;
      }
      if (item.isDirectory()) {
        walk(path + "/", rules);
        continue;
      }
      if (!item.isFile()) {
        skip(path, "link-or-special");
        continue;
      }
      if (!eligible.test(item.name)) {
        skip(path, "unsupported-format");
        continue;
      }
      let raw: Buffer;
      try {
        const absolute = join(root, path);
        const expected = boundary?.file(absolute);
        if ((expected ?? lstatSync(absolute)).size > 1_048_576) {
          skip(path, "oversized");
          continue;
        }
        raw = boundary ? boundary.read(absolute, expected) : read(root, path);
      } catch (error) {
        if (boundary) throw error;
        skip(path, "unreadable-or-linked");
        continue;
      }
      if ((bytes += raw.length) > 64 * 1024 * 1024 || files.length >= 5000)
        throw new Error("Recognition budget exceeded; narrow target");
      if (!isUtf8(raw) || raw.includes(0)) {
        skip(path, "binary");
        continue;
      }
      const text = raw.toString();
      if (contentSensitive.test(withoutLongBlanks(text))) {
        skip(path, "sensitive-pattern");
        continue;
      }
      const sha256 = hash(raw),
        cached = cache.get(path);
      cache.delete(path);
      if (cached?.sha256 === sha256) files.push(cached);
      else {
        changed.push(path);
        files.push({ path, sha256, ...analyze(path, text) });
      }
    }
  }
  walk("", []);
  const removed = [...cache.keys()],
    edges = graph(files);
  const affected = new Set([...changed, ...removed]);
  const reverse = new Map<string, Set<string>>();
  for (const { from, to } of [...edges, ...(old?.architecture.edges ?? [])]) {
    if (!reverse.has(to)) reverse.set(to, new Set());
    reverse.get(to)!.add(from);
  }
  for (const path of affected)
    for (const dependent of reverse.get(path) ?? []) affected.add(dependent);
  const lifecycle = boundaries({ files, excluded });
  const criticalPaths = files
    .filter(
      (f) =>
        f.routes.length ||
        f.signals.includes("identity") ||
        f.signals.includes("tenancy"),
    )
    .map((f) => f.path);
  const count = (what: "symbols" | "routes" | "contracts") =>
    files.reduce((sum, f) => sum + f[what].length, 0);
  if (boundary) {
    for (const batch of exclusions)
      if (checkIgnore(batch.paths) !== batch.ignored)
        throw new Error("Git exclusions changed during recognition");
    const current = repositoryState(probe, !!options.beforeGit, true);
    if (
      current.inRepo !== inRepo ||
      current.top !== initial.top ||
      current.revision !== revision ||
      current.branch !== initial.branch
    )
      throw new Error("Repository changed during recognition");
    remaining?.();
    boundary.confirm();
    remaining?.();
  }
  return {
    engine,
    revision:
      revision && /^[a-f0-9]{40,64}$/.test(revision) ? revision : "UNVERSIONED",
    fingerprint: hash(JSON.stringify(files.map((f) => [f.path, f.sha256]))),
    repository: inRepo
      ? initial.top.trim() === root
        ? "ROOT"
        : "SUBTREE"
      : "NO_GIT",
    classification: lifecycle.classification,
    products: lifecycle.products,
    lifecycle,
    files,
    excluded,
    coverage: {
      eligible: files.length,
      excluded: excluded.length,
      parsed: files.filter((f) => f.analysis === "AST").length,
      unsupported: files.filter((f) => f.analysis === "HASH_ONLY").length,
      symbols: count("symbols"),
      routes: count("routes"),
      contracts: count("contracts"),
    },
    delta: {
      changed,
      removed,
      affected: [...affected],
      reused: files.length - changed.length,
    },
    architecture: {
      view: "AS_IS",
      confidence: "INFERRED",
      nodes: files.map((f) => f.path),
      edges,
      criticalPaths,
      glossaryCandidates: [...new Set(files.flatMap((f) => f.contracts))].slice(
        0,
        100,
      ),
    },
    baseline: {
      status: "NOT_EXECUTED",
      reason: "Build scripts require owner review",
    },
    assumptions: [
      "Static heuristics only",
      "Review ignored and unsupported coverage",
      "Confirm inferred domain, runtime and security boundaries",
    ],
    gate: "REVIEW_REQUIRED",
  };
}
