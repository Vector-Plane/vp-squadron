import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  contained,
  inspectHost,
  locate,
  scopeState,
  type Launch,
  type Outcome,
} from "../adapters/runner/sandbox.js";
import { privateDirectory } from "../config/local.js";
import type { DeliveryCheck } from "../domain/delivery.js";
import { atomic, digest } from "../policies/files.js";
import { candidateRepository, refuse, type Refusal } from "./candidate.js";
import { CheckCopy } from "./check-copy.js";
import type { CheckSettings, ConfiguredCheck } from "./check-settings.js";
import {
  definitionLimits,
  inspectDefinitions,
  type Notice,
} from "./definitions.js";
import { CandidateRepository, GitDenied, GitFailure } from "./repository.js";

export interface CheckRequest {
  project: string;
  // Of a prepared delivery.
  directory: string;
  commit: string;
  // From the project opt-in only. Never from the commit or from the agent.
  settings: CheckSettings;
  maxOutputBytes: number;
  sensitive: (text: string) => boolean;
  authorized: () => boolean;
  signal?: AbortSignal;
}
export interface CheckRun {
  // INTERRUPTED says nothing about the code. The checks can start again.
  status: "PASSED" | "FAILED" | "INTERRUPTED";
  // In the configured order. Those after an interruption are missing.
  checks: DeliveryCheck[];
  // Control characters in the paths are already escaped.
  notices: Notice[];
  // What the comparison of definitions does not cover.
  limits: string;
}

const definitions = new Set<Notice["kind"]>(["SCRIPTS", "COMMAND_FILE"]);

// Paths inside the sandbox. sandbox.ts mounts Node at tools + "/node".
const tools = "/opt/agent";
const installed = tools + "/dependencies/";
const environment = {
  PATH: tools + ":/usr/bin:/bin",
  CI: "1",
  NO_COLOR: "1",
  npm_config_cache: "/tmp/npm",
  npm_config_offline: "true",
  npm_config_update_notifier: "false",
};

function locateNpm(project: string) {
  try {
    return locate("npm", project);
  } catch {
    return null;
  }
}
// Resolves the first term of a command, or null when it is unavailable.
function program(name: string, npm: Launch | null): string[] | null {
  if (name === "node") return [tools + "/node"];
  if (name === "npm") return npm && npm.command;
  const path = "/usr/bin/" + name;
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.uid === 0 && !(stat.mode & 0o022)
    ? [path]
    : null;
}

// The directory must be the project's own. A link could show anything else.
function dependencyMounts(project: string, names: readonly string[]) {
  const mounts: Launch["mounts"] = [];
  for (const name of names) {
    const path = join(project, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || realpathSync(path) !== path) return null;
    mounts.push([path, installed + name]);
  }
  return mounts;
}

function conclude(outcome: Outcome, changed: () => boolean) {
  if (outcome.ended === "NOT_STARTED") return "NOT_STARTED";
  if (outcome.tree !== "TERMINATED") return "PROCESS_TREE_UNKNOWN";
  if (outcome.ended !== "EXITED") return outcome.ended;
  if (outcome.exit === null || outcome.signal) return "ENDED_BY_SIGNAL";
  if (outcome.exit !== 0) return "NONZERO_EXIT";
  return changed() ? "CHECK_CHANGED_FILES" : null;
}
// These reasons describe the check. Any other one describes this machine.
const verdicts = new Set<string | null>([
  null,
  "DEADLINE",
  "OUTPUT_LIMIT",
  "NONZERO_EXIT",
  "CHECK_CHANGED_FILES",
]);

// Control, invisible and blank characters. A person has to see all of them.
const unsafe =
  /[^\P{C}\n\t]|[\u2028\u2029\u2800]|\p{Default_Ignorable_Code_Point}/gu;
export const escaped = (text: string) =>
  text.replace(unsafe, (c) => "\\u{" + c.codePointAt(0)!.toString(16) + "}");
// Terminal codes inside a value must not hide it from the search.
const terminalCodes =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]+[0-~]|[0-~])/g;
const bare = (text: string) =>
  text
    .replace(terminalCodes, "")
    .replace(/[^\n]\x08/g, "")
    .replace(unsafe, "");
// A path is shown on one line.
const shownPath = (path: string) =>
  escaped(path).replace(/\n/g, "\\n").replace(/\t/g, "\\t");

function storeLog(
  request: CheckRequest,
  id: string,
  outcome: Outcome,
): Pick<DeliveryCheck, "log" | "logDigest"> {
  const { stdout, ended } = outcome;
  const visible = bare(stdout);
  const joined = visible.replaceAll("\n", "");
  const withheld = [stdout, visible, joined].some(request.sensitive);
  const text = withheld
    ? "Output withheld. It can contain a sensitive value.\n"
    : ended === "OUTPUT_LIMIT" && !stdout
      ? "Output not kept. Its first block exceeds the limit.\n"
      : escaped(stdout);
  const file = join(request.directory, "logs", id + ".log");
  atomic(file, text);
  const log = withheld
    ? "WITHHELD"
    : ended === "OUTPUT_LIMIT"
      ? "CUT"
      : "STORED";
  return { log, logDigest: digest(text) };
}

interface Tools {
  repository: CandidateRepository;
  copies: string;
  mounts: Launch["mounts"];
  dependencies: Launch["mounts"];
}
async function runCheck(
  request: CheckRequest,
  { id, command, wallMs }: ConfiguredCheck,
  start: string[],
  { repository, copies, mounts, dependencies }: Tools,
): Promise<DeliveryCheck | Refusal> {
  if (!request.authorized()) return refuse("POLICY_DENIED");
  const copy = CheckCopy.create(
    repository,
    request.commit,
    copies,
    dependencies.map(([, inside]) => [inside.slice(installed.length), inside]),
  );
  let finished = false;
  try {
    if (!request.authorized()) return refuse("POLICY_DENIED");
    const outcome = await contained({
      launch: {
        entry: start[0]!,
        // The sandbox returns only standard output. The shell text is fixed and
        // the configured command arrives as separate arguments.
        command: ["/bin/sh", "-c", 'exec "$@" 2>&1', "sh", ...start],
        mounts: [...mounts, ...dependencies],
      },
      args: command.slice(1),
      environment,
      nestedSandbox: false,
      // No egress: the sandbox has no network at all.
      ...(request.signal && { signal: request.signal }),
      wallMs,
      maxOutputBytes: request.maxOutputBytes,
      workspace: copy,
    });
    if (!request.authorized()) return refuse("POLICY_DENIED");
    finished = outcome.tree === "TERMINATED";
    const reason = conclude(outcome, () => copy.changed());
    return {
      id,
      status: reason === null ? "PASSED" : "FAILED",
      reason,
      commandDigest: digest(JSON.stringify(command)),
      exit: outcome.exit,
      ended: outcome.ended,
      elapsedMs: outcome.elapsedMs,
      ...storeLog(request, id, outcome),
    };
  } finally {
    // A process that may still exist keeps its copy until the next attempt.
    if (finished && request.authorized()) copy.discard();
  }
}

// npm scripts call npm by name, and the sandbox has no other npm.
function npmMounts(npm: Launch | null, directory: string): Launch["mounts"] {
  if (!npm) return [];
  const shim = join(directory, "npm");
  // An earlier attempt can have used another npm.
  rmSync(shim, { force: true });
  const text = `#!/bin/sh\nexec ${npm.command.join(" ")} "$@"\n`;
  writeFileSync(shim, text, { flag: "wx", mode: 0o500 });
  return [...npm.mounts, [shim, tools + "/npm"]];
}

async function run(request: CheckRequest): Promise<CheckRun | Refusal> {
  const { project, directory, commit, settings } = request;
  const { checks } = settings;
  const repository = CandidateRepository.open(
    candidateRepository(directory),
    request.authorized,
  );
  const paths = repository.moved(repository.parent(commit), commit);
  if (!paths?.length) return refuse("CANDIDATE_UNREADABLE");
  const found = inspectDefinitions(repository, commit, paths, checks);
  if (found.dependencies.length)
    return refuse("DEPENDENCIES_CHANGED", {
      paths: found.dependencies.map(shownPath),
    });
  const notices = found.notices.map(({ path, kind }) => ({
    path: shownPath(path),
    kind,
  }));
  // The agent must not choose what a configured command runs.
  const redefined = notices.filter(({ kind }) => definitions.has(kind));
  if (redefined.length)
    return refuse("CHECK_DEFINITION_CHANGED", {
      paths: redefined.map(({ path }) => path),
    });
  const dependencies = dependencyMounts(project, settings.dependencies);
  if (!dependencies) return refuse("DEPENDENCIES_UNSUPPORTED");
  const tracked = settings.dependencies.filter((path) =>
    repository.contains(commit, path),
  );
  if (tracked.length) return refuse("DEPENDENCIES_TRACKED", { paths: tracked });
  const npm = locateNpm(project);
  const starts = checks.map((c) => program(c.command[0]!, npm));
  const missing = checks.filter((_, i) => !starts[i]).map((c) => c.id);
  if (missing.length)
    return refuse("COMMAND_UNAVAILABLE", { detail: missing.join(", ") });
  if (found.unresolved.length)
    return refuse("CHECK_SCRIPT_UNRESOLVED", {
      detail: found.unresolved.map(shownPath).join(", "),
    });

  const copies = join(directory, "checks");
  if (!request.authorized()) return refuse("POLICY_DENIED");
  mkdirSync(copies, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(copies)) {
    const left = join(copies, name);
    if (scopeState(CheckCopy.workspace(left)) !== "ENDED")
      return refuse("CHECK_STILL_RUNNING");
    if (!request.authorized()) return refuse("POLICY_DENIED");
    CheckCopy.discard(left);
  }
  const mounts = npmMounts(npm, directory);
  const declared = checks.filter((c) => c.definedBy).map((c) => c.id);
  const limits = declared.length
    ? `${definitionLimits} The owner answers for the list of files that define: ${declared.join(", ")}.`
    : definitionLimits;
  const results: DeliveryCheck[] = [];
  for (const [i, configured] of checks.entries()) {
    const result = await runCheck(request, configured, starts[i]!, {
      ...{ repository, copies, mounts, dependencies },
    });
    if (result.status === "BLOCKED") return result;
    results.push(result);
    if (!verdicts.has(result.reason))
      return { status: "INTERRUPTED", checks: results, notices, limits };
  }
  const passed = results.every((c) => c.status === "PASSED");
  return {
    status: passed ? "PASSED" : "FAILED",
    checks: results,
    notices,
    limits,
  };
}

// Runs the configured checks on copies of the candidate, one after the other.
// The caller must hold the delivery in CHECKING, so that no second run starts.
export async function runChecks(
  request: CheckRequest,
): Promise<CheckRun | Refusal> {
  if (!request.settings.checks.length) return refuse("CHECKS_NOT_CONFIGURED");
  if (!request.authorized()) return refuse("POLICY_DENIED");
  const host = inspectHost();
  if (!host.sandbox) return refuse("SANDBOX_UNAVAILABLE");
  if (!host.limits) return refuse("LIMITS_UNAVAILABLE");
  privateDirectory(request.directory);
  try {
    return await run(request);
  } catch (error) {
    if (error instanceof GitDenied) return refuse("POLICY_DENIED");
    if (!(error instanceof GitFailure)) throw error;
    return refuse("GIT_FAILED", { detail: error.message });
  }
}
