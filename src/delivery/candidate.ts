import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { location, privateDirectory } from "../config/local.js";
import { check, digest, id, outsideProjects } from "../policies/files.js";
import { SourceDenied } from "../governance/index.js";
import { worktreePlan } from "../skills/git.js";
import {
  CandidateRepository,
  GitFailure,
  objectId,
  type Identity,
  type TreeChange,
} from "./repository.js";

export interface AcceptedDiff {
  run: string;
  // The project commit from which the run started.
  base: string;
  diffDigest: string;
  // Every path the diff changes, as recorded with the acceptance.
  paths: readonly string[];
  diff: Buffer;
}
// A commit that an earlier delivery added to its parent.
export interface DeliveredCommit {
  delivery: string;
  base: string;
  commit: string;
}
export interface CandidateRequest {
  allowed: () => boolean;
  project: string;
  // Final location, outside every project. Its name is the delivery ID.
  directory: string;
  // In dependency order. A later diff may build on an earlier one. For a
  // delivered commit, the one diff that takes it back.
  diffs: readonly AcceptedDiff[] | DeliveredCommit;
  // Complete, with the final line break.
  message: string;
  identity: Identity;
}
export interface Candidate {
  status: "PREPARED";
  branchDigest: string;
  base: string;
  tree: string;
  commit: string;
  // As the commit holds it. Show and digest this one.
  identity: Identity;
  runs: { run: string; diffDigest: string }[];
  paths: string[];
  // The whole change against the base.
  diff: Buffer;
}
export interface Refusal {
  status: "BLOCKED";
  reason: string;
  run?: string;
  paths?: string[];
  detail?: string;
}
type Composition = Omit<
  Candidate,
  "status" | "branchDigest" | "commit" | "identity"
>;

export const refuse = (
  reason: string,
  more: Partial<Refusal> = {},
): Refusal => ({
  ...more,
  status: "BLOCKED",
  reason,
});
const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

// The limit of the diff that an agent run records.
const maxDiffBytes = 16 * 1024 * 1024;
// False for a lone surrogate, which Git would receive as another character.
const wellFormed = (value: string) => Buffer.from(value).toString() === value;
const control = /[\x00-\x1f\x7f]/;
// Git drops these characters from both ends of a name and of an email. Doing it
// first keeps the preview and the commit equal: "John Jr." becomes "John Jr".
const edges = /^[ .,:;<>"'\\]+|[ .,:;<>"'\\]+$/g;
function person(value: string) {
  if (!wellFormed(value) || control.test(value)) return null;
  const name = value.replace(edges, "");
  return name && !/[<>]/.test(name) ? name : null;
}
function readIdentity(raw: Identity): Identity | null {
  const { seconds, offset } = raw;
  const name = person(raw.name),
    email = person(raw.email);
  return name &&
    email &&
    Number.isSafeInteger(seconds) &&
    seconds >= 0 &&
    /^[+-](?:0\d|1[0-4])[0-5]\d$/.test(offset)
    ? { name, email, seconds, offset }
    : null;
}

// Refuses what comes from outside before any Git command sees it.
function inspectRequest(
  message: string,
  diffs: readonly AcceptedDiff[],
): Refusal | null {
  if (!diffs.length) return refuse("NO_ACCEPTED_DIFF");
  const invalid = diffs.find((d) => !objectId(d.base));
  if (invalid) return refuse("DIFF_BASE_INVALID", { run: invalid.run });
  if (diffs.reduce((sum, d) => sum + d.diff.length, 0) > maxDiffBytes)
    return refuse("DIFF_TOO_LARGE");
  return wellFormed(message) &&
    message.trim() &&
    message.endsWith("\n") &&
    !message.includes("\0")
    ? null
    : refuse("INVALID_MESSAGE");
}

const protectedPath = (path: string) => {
  const parts = path.split("/");
  return (
    parts[0] === "runbook" ||
    parts.some((p) => !p || p.startsWith(".") || p === "node_modules")
  );
};

// Everything that can be refused before the diff is applied.
function inspectDiff(
  repository: CandidateRepository,
  base: string,
  accepted: AcceptedDiff,
): Refusal | null {
  const { run, paths, diff } = accepted;
  if (digest(diff) !== accepted.diffDigest)
    return refuse("DIFF_DIGEST_MISMATCH", { run });
  const touched = repository.touched(diff);
  if (!touched) return refuse("DIFF_UNREADABLE", { run });
  const names = touched.map((t) => t.path);
  const guarded = [...new Set([...names, ...paths])].filter(protectedPath);
  if (guarded.length) return refuse("PROTECTED_PATH", { run, paths: guarded });
  if (!same(names, paths)) return refuse("DIFF_PATHS_MISMATCH", { run });
  const binary = touched.filter((t) => t.binary).map((t) => t.path);
  if (binary.length)
    return refuse("BINARY_NOT_SUPPORTED", { run, paths: binary });
  if (accepted.base === base) return null;
  const moved = repository.moved(accepted.base, base);
  if (!moved) return refuse("DIFF_BASE_UNAVAILABLE", { run });
  const changed = moved.filter((path) => paths.includes(path));
  return changed.length
    ? refuse("BASE_CHANGED", { run, paths: changed })
    : null;
}

function inspectModes(run: string, changes: TreeChange[]): Refusal | null {
  const having = (test: (change: TreeChange) => boolean) =>
    changes.filter(test).map((c) => c.path);
  const either = (mode: string) =>
    having((c) => c.oldMode === mode || c.newMode === mode);
  const links = either("120000");
  if (links.length) return refuse("SYMBOLIC_LINK", { run, paths: links });
  const modules = either("160000");
  if (modules.length) return refuse("SUBMODULE", { run, paths: modules });
  const modes = having(
    ({ oldMode, newMode }) =>
      newMode !== "000000" &&
      newMode !== (oldMode === "000000" ? "100644" : oldMode),
  );
  return modes.length
    ? refuse("FILE_MODE_CHANGED", { run, paths: modes })
    : null;
}

// From the delivered commit back to its parent, with the same rules as a diff
// of an agent: it applies only where the files are still as delivered.
function inverse(
  repository: CandidateRepository,
  { delivery, base, commit }: DeliveredCommit,
): AcceptedDiff {
  repository.load(base);
  const diff = repository.diff(commit);
  const paths = repository.changes(commit).map((c) => c.path);
  const diffDigest = digest(diff);
  return { run: delivery, base: commit, diffDigest, paths, diff };
}

// Applies each diff and generates it again. Equal bytes prove that every file
// was exactly as the agent saw it. Text that merely fits is refused.
function compose(
  repository: CandidateRepository,
  base: string,
  diffs: readonly AcceptedDiff[],
): Composition | Refusal {
  const start = repository.load(base);
  let tree = start;
  const seen = new Set<string>();
  for (const accepted of diffs) {
    const { run, paths, diff, diffDigest } = accepted;
    const refusal = inspectDiff(repository, base, accepted);
    if (refusal) return refusal;
    const applied = repository.apply(diff);
    const modes = applied && inspectModes(run, repository.changes(tree));
    if (modes) return modes;
    if (!applied || digest(repository.diff(tree)) !== diffDigest) {
      const shared = paths.filter((path) => seen.has(path));
      return shared.length
        ? refuse("CONFLICT", { run, paths: shared })
        : refuse("DIFF_NOT_REPRODUCED", { run, paths: [...paths] });
    }
    tree = repository.writeTree();
    for (const path of paths) seen.add(path);
  }
  if (tree === start) return refuse("NO_CHANGE");
  return {
    base,
    tree,
    runs: diffs.map(({ run, diffDigest }) => ({ run, diffDigest })),
    paths: repository.changes(start).map((c) => c.path),
    diff: repository.diff(start),
  };
}

// Existing read-only inspection. Local changes alone do not stop a delivery.
export function inspectProject(project: string, allowed: () => boolean) {
  try {
    const { head, branchRefDigest, reasons } = worktreePlan(project, allowed);
    if (!allowed()) return refuse("POLICY_DENIED");
    const reason = reasons.find((r) => r !== "DIRTY_BASE");
    if (reason) return refuse(reason);
    check(branchRefDigest, "No local branch");
    return { status: "OBSERVED" as const, head, branchDigest: branchRefDigest };
  } catch (error) {
    if (error instanceof SourceDenied) return refuse("POLICY_DENIED");
    const detail = error instanceof Error ? error.message : String(error);
    return refuse("REPOSITORY_UNSUPPORTED", { detail });
  }
}

// The only place that names the repository inside a delivery directory.
export const candidateRepository = (directory: string) =>
  join(directory, "repository");

const attempt = /^\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.partial$/;

// Builds the exact commit outside the project. The caller holds the journal
// lease. The final directory appears only when the candidate is complete. Each
// attempt has its own name because Git can outlive an interrupted process.
export function prepareCandidate(
  request: CandidateRequest,
): Candidate | Refusal {
  const { project, directory, message } = request;
  const undone = "commit" in request.diffs ? request.diffs : null;
  const accepted = "commit" in request.diffs ? [] : request.diffs;
  const name = id(basename(directory));
  // Such a name would be removed as the remainder of an interrupted attempt.
  check(!name.endsWith(".partial"), "Invalid ID");
  const invalid = !undone && inspectRequest(message, accepted);
  if (invalid) return invalid;
  const identity = readIdentity(request.identity);
  if (!identity) return refuse("INVALID_IDENTITY");
  outsideProjects(location(dirname(directory)));
  const parent = privateDirectory(dirname(directory), true);
  if (existsSync(directory)) return refuse("DELIVERY_EXISTS");
  for (const entry of readdirSync(parent))
    if (entry.startsWith(name) && attempt.test(entry.slice(name.length)))
      rmSync(join(parent, entry), { recursive: true, maxRetries: 3 });
  const source = inspectProject(project, request.allowed);
  if (source.status === "BLOCKED") return source;

  const partial = join(parent, name + "." + randomUUID() + ".partial");
  mkdirSync(partial, { mode: 0o700 });
  try {
    const repository = CandidateRepository.create(
      candidateRepository(partial),
      join(project, ".git/objects"),
      request.allowed,
    );
    const diffs = undone ? [inverse(repository, undone)] : accepted;
    const refusal = undone && inspectRequest(message, diffs);
    if (refusal) return refusal;
    const composed = compose(repository, source.head, diffs);
    if ("status" in composed) return composed;
    const { base, tree } = composed;
    const commit = repository.commit(tree, base, message, identity);
    renameSync(partial, directory);
    const { branchDigest } = source;
    return { ...composed, status: "PREPARED", branchDigest, commit, identity };
  } catch (error) {
    // A missing project object, or a Git limit reached. Nothing was published.
    if (!(error instanceof GitFailure)) throw error;
    return refuse("GIT_FAILED", { detail: error.message });
  } finally {
    rmSync(partial, { recursive: true, force: true, maxRetries: 3 });
  }
}
