import { posix } from "node:path";
import type { ConfiguredCheck } from "./check-settings.js";
import { shellCommands } from "./shell-words.js";

// Only the forms below are accepted. Any other one is reported as unresolved,
// because a wrong reading would let the commit replace what a check runs.
const maxDepth = 8;
const managers = new Set(["npm", "pnpm", "yarn"]);
const managerFlags = new Set(["-s", "--silent", "--if-present"]);
const runVerbs = new Set(["run", "run-script"]);
const nameVerbs = new Set(["test", "start", "stop", "restart"]);

const nodeFlags = new Set([
  ...["--test", "--test-only", "--check", "-c", "--no-warnings"],
  ...["--enable-source-maps", "--expose-gc", "--trace-warnings"],
  ...["--trace-uncaught", "--throw-deprecation", "--experimental-strip-types"],
  ...["--experimental-vm-modules", "--experimental-test-coverage"],
]);
const nodeText = new Set(["-e", "--eval", "-p", "--print"]);
const nodeCode = new Set([
  ...["-r", "--require", "--import", "--loader", "--experimental-loader"],
  ...["--env-file", "--env-file-if-exists"],
]);
const nodeValues = new Set([
  ...["--input-type", "--max-old-space-size", "--conditions", "-C"],
  ...["--test-reporter", "--test-concurrency", "--test-timeout"],
  ...["--test-name-pattern", "--test-skip-pattern", "--test-shard"],
]);

const variables =
  /^(?:NODE_ENV|BABEL_ENV|CI|NO_COLOR|FORCE_COLOR|TZ|LANG|LC_ALL)=/;
const prefixes = new Set(["env", "cross-env"]);
const wrappers = new Set(["c8", "nyc", "npx"]);
const interpreters = new Set([
  ...["sh", "bash", "dash", "python", "python3"],
  ...["tsx", "ts-node"],
]);
const pythonTools = /^(?:pytest|unittest|mypy|ruff|black|flake8|pylint)$/;
const tools = new Set([
  ...["echo", "true", "false", "exit", "test", "mkdir", "rm", "rimraf"],
  ...["tsc", "eslint", "prettier", "biome", "stylelint", "jest", "vitest"],
  ...["mocha", "ava", "tap", "tape", "jasmine", "playwright", "karma"],
  ...["vite", "rollup", "webpack", "esbuild", "tsup", "swc", "babel"],
  ...["pytest", "mypy", "ruff", "black", "flake8", "pylint", "shellcheck"],
]);
const compilers = new Set(["go", "cargo"]);
const compilerVerbs = /^(?:test|vet|build|check|clippy|fmt)$/;
// The file in which each of these tools finds what to run.
const recipeFiles: Record<string, RegExp> = {
  make: /(?:^|\/)(?:(?:gnu)?makefile|[^/]+\.mk)$/i,
  just: /(?:^|\/)(?:justfile|[^/]+\.just)$/i,
  gulp: /(?:^|\/)gulpfile\.[^/]+(?:\/.+)?$/i,
  grunt: /(?:^|\/)gruntfile\.[^/]+(?:\/.+)?$/i,
  rake: /(?:^|\/)(?:rakefile(?:\.rb)?|[^/]+\.rake)$/i,
  task: /(?:^|\/)taskfile[^/]*\.ya?ml$/i,
  cmake: /(?:^|\/)(?:cmakelists\.txt|[^/]+\.cmake)$/i,
  ctest: /(?:^|\/)(?:cmakelists\.txt|[^/]+\.cmake)$/i,
  mvn: /(?:^|\/)pom\.xml$/i,
  gradle: /(?:^|\/)[^/]+\.gradle(?:\.kts)?$/i,
  tox: /(?:^|\/)tox\.ini$/i,
  nox: /(?:^|\/)noxfile\.py$/i,
};

// The owner cannot replace the reading of these with a list.
const readable = new Set([
  ...["node", ...managers, ...prefixes, ...wrappers, ...interpreters],
  ...[...tools, ...compilers, ...Object.keys(recipeFiles)],
]);

const pattern = /[*?[\]]/;
// Options whose value is code or settings that a tool loads.
const loading =
  /^(?:-[cfpr]|--(?:config|project|require|import|(?:experimental-)?loader|preload|(?:test-?)?(?:reporters?|runner|environment)|plugins?|parser|format(?:ter)?|rulesdir|resolver|transform|(?:global-?)?(?:setup|teardown)[\w-]*|file|makefile|justfile|gulpfile|gruntfile))$/i;

// Relative to the project root, where every check starts.
const located = (word: string) => posix.normalize(word).replace(/\/$/, "");
const withoutExtension = (path: string) => path.replace(/\.[^./]+$/, "");

// Whether the shell could replace this pattern with a file that a tool loads.
function expandsToCode(word: string, previous = "") {
  if (!word.startsWith("-")) return loading.test(previous);
  const [option] = word.split("=");
  return (
    !option!.startsWith("--") || pattern.test(option!) || loading.test(option!)
  );
}

export class CommandReader {
  readonly unresolved = new Set<string>();
  // Code that a command starts, and other words that can name a file.
  private readonly started = new Set<string>();
  private readonly cited = new Set<string>();
  private readonly recipes = new Set<RegExp>();
  private readonly seen = new Set<string>();
  private readonly scripts: Map<string, string>;
  // Symbolic links of the project.
  private readonly links: string[];

  // The manifest and the mode of every file, from the parent commit.
  constructor(
    manifest: Buffer | null,
    modes: ReadonlyMap<string, string>,
    checks: readonly ConfiguredCheck[],
  ) {
    this.scripts = scriptsOf(manifest);
    this.links = [...modes.keys()].filter((p) => modes.get(p) === "120000");
    for (const { id, command, definedBy } of checks) {
      this.#cite(definedBy ?? []);
      // A directory or a wrong name would protect nothing.
      if (definedBy?.some((path) => !modes.get(path)?.startsWith("100")))
        this.unresolved.add(id);
      const accepted = definedBy && !readable.has(command[0]!);
      if (accepted) this.#cite(command.slice(1));
      else if (!this.#command(command, 0)) this.unresolved.add(id);
    }
    for (const link of this.links)
      if (this.names(link)) this.unresolved.add(link);
  }

  // Whether a configured command names this file. Files that it imports are
  // not known here.
  names(path: string) {
    const bare = withoutExtension(path);
    if ([path, bare].some((p) => this.cited.has(p) || this.started.has(p)))
      return true;
    if ([...this.recipes].some((recipe) => recipe.test(path))) return true;
    // Node can start a directory through its index or its package.json.
    return [...this.started].some((start) => path.startsWith(start + "/"));
  }

  #command(words: readonly string[], depth: number): boolean {
    const [first, ...rest] = words;
    if (!first) return false;
    // Another variable, such as NODE_OPTIONS, could load code.
    if (/^\w+=/.test(first))
      return variables.test(first) && this.#command(rest, depth);
    if (first.includes("/")) return this.#path(first, rest, depth);
    if (managers.has(first)) return this.#manager(rest, depth);
    if (first === "node") return this.#node(rest, depth);
    if (prefixes.has(first))
      return variables.test(rest[0] ?? "") && this.#command(rest, depth);
    if (wrappers.has(first)) {
      const own = first === "npx" && rest[0] === "--no-install" ? 1 : 0;
      return this.#command(rest.slice(own), depth);
    }
    if (interpreters.has(first)) return this.#interpreter(first, rest);
    if (compilers.has(first) && !compilerVerbs.test(rest[0] ?? ""))
      return false;
    const recipe = Object.hasOwn(recipeFiles, first) && recipeFiles[first];
    if (recipe) this.recipes.add(recipe);
    else if (!tools.has(first) && !compilers.has(first)) return false;
    return this.#cite(rest);
  }
  #path(first: string, rest: string[], depth: number) {
    const path = located(first);
    const installed = /^(?:node_modules\/\.bin|\/usr\/bin)\/([^/]+)$/.exec(
      path,
    );
    if (installed) return this.#command([installed[1]!, ...rest], depth);
    return this.#start(path) && this.#cite(rest);
  }
  // A change behind a link has another path, so the comparison would miss it.
  #follow(word: string) {
    word.split("/").forEach((_, i, parts) => {
      const path = located(parts.slice(0, i + 1).join("/"));
      if (this.links.includes(path)) this.unresolved.add(path);
    });
    return located(word);
  }
  #start(word: string) {
    const path = this.#follow(word);
    if (/^(?:$|\.$|\.\.|\/|-)/.test(path) || pattern.test(path)) return false;
    this.started.add(path);
    return true;
  }
  #cite(words: readonly string[]) {
    for (const [i, word] of words.entries()) {
      if (pattern.test(word) && expandsToCode(word, words[i - 1])) return false;
      const value = word.slice(word.indexOf("=") + 1);
      // An option can also have its value attached, such as -r./setup.
      for (const part of [word, value, word.replace(/^-\w/, "")])
        if (part) this.cited.add(this.#follow(part));
    }
    return true;
  }

  #interpreter(name: string, [first, ...rest]: string[]) {
    if (first === "-m" && name.startsWith("python"))
      // Python prefers a module of the project to the installed one.
      return (
        pythonTools.test(rest[0] ?? "") &&
        this.#start(rest[0]!) &&
        this.#cite(rest.slice(1))
      );
    return !!first && this.#start(first) && this.#cite(rest);
  }
  #manager(words: string[], depth: number) {
    const stop = words.indexOf("--");
    const own = stop < 0 ? words : words.slice(0, stop);
    const flags = own.filter((word) => word.startsWith("-"));
    if (!flags.every((flag) => managerFlags.has(flag))) return false;
    const [verb = "", ...rest] = own.filter((word) => !word.startsWith("-"));
    const name = runVerbs.has(verb)
      ? rest.shift()
      : nameVerbs.has(verb)
        ? verb
        : undefined;
    if (!name) return false;
    const given = [...rest, ...(stop < 0 ? [] : words.slice(stop + 1))];
    return this.#cite(given) && this.#script(name, depth + 1);
  }
  #node(words: string[], depth: number) {
    let ready = false;
    let test = false;
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      if (!word.startsWith("-")) {
        const rest = words.slice(i);
        if (ready) return this.#cite(rest);
        return this.#start(word) && this.#cite(rest.slice(1));
      }
      if (nodeFlags.has(word)) {
        test ||= word === "--test";
        ready ||= test;
        continue;
      }
      const equals = word.indexOf("=");
      const option = equals < 0 ? word : word.slice(0, equals);
      const value = equals < 0 ? words[++i] : word.slice(equals + 1);
      if (!value) return false;
      if (option === "--run") {
        const given = words.slice(i + 1);
        return this.#cite(given) && this.#script(value, depth + 1);
      }
      if (nodeText.has(option)) ready = true;
      else if (nodeCode.has(option)) {
        // A package name has no path and belongs to the dependencies.
        if (!this.#start(value)) return false;
      } else if (!nodeValues.has(option)) return false;
      else if (!this.#cite([option, value])) return false;
    }
    return ready;
  }

  #script(name: string, depth: number): boolean {
    if (this.seen.has(name)) return true;
    this.seen.add(name);
    if (!this.scripts.has(name) || depth > maxDepth) return false;
    for (const part of ["pre" + name, name, "post" + name]) {
      const body = this.scripts.get(part);
      if (body === undefined) continue;
      const commands = shellCommands(body);
      if (!commands?.every((words) => this.#command(words, depth)))
        this.unresolved.add(part);
    }
    return true;
  }
}

function scriptsOf(manifest: Buffer | null) {
  try {
    const { scripts } = JSON.parse(manifest!.toString("utf8"));
    const entries = Object.entries(scripts ?? {});
    return new Map(
      entries.filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  } catch {
    return new Map<string, string>();
  }
}
