import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { privateDirectory } from "../../config/local.js";
import { leakedLogin, type AgentSupervision } from "../../domain/execution.js";
import { storable, type Data } from "../../domain/record.js";
import { check, digest } from "../../policies/files.js";
import { isProtectedFile } from "../../policies/protected.js";
import { Egress } from "./egress.js";
import type { Collected } from "./inspection.js";
import type { AgentProgram, Report } from "./programs.js";
import { keepProposal } from "./proposals.js";
import {
  contained,
  type Launch,
  type Limits,
  type Outcome,
} from "./sandbox.js";
import { Worktree, type Review } from "./workspace.js";

// Null if the login cannot be read, so nothing can be compared with it.
export function loginSecrets(program: AgentProgram): string[] | null {
  try {
    return readLogin(program, 0)?.secrets ?? null;
  } catch {
    return null;
  }
}

function readLogin(program: AgentProgram, validUntil: number) {
  const { variable, directory, file } = program.login;
  const custom = process.env[variable];
  const path = join(
    custom && isAbsolute(custom) ? custom : join(homedir(), directory),
    file,
  );
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(
    stat?.isFile() &&
      stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077) &&
      stat.size <= 65536,
    "Unsupported login",
  );
  const login = program.prepareLogin(readFileSync(path, "utf8"), validUntil);
  return (
    login && {
      destination: "/home/agent/" + directory + "/" + file,
      ...login,
    }
  );
}

// Offline and without the login: the installed version must offer every option.
async function inspectProgram(
  program: AgentProgram,
  launch: Launch,
  supervision?: AgentSupervision,
) {
  const common = {
    signal: supervision?.signal,
    beforeSpawn: supervision?.beforeSpawn,
    launch,
    environment: program.environment,
    nestedSandbox: program.nestedSandbox,
    wallMs: 20000,
    maxOutputBytes: 262144,
  };
  const help = await contained({ ...common, args: program.helpArgs });
  if (help.startRefusal) return { refusal: help.startRefusal };
  const version = await contained({ ...common, args: ["--version"] });
  if (version.startRefusal) return { refusal: version.startRefusal };
  if (help.exit !== 0 || version.exit !== 0) return null;
  const offered = new Set(help.stdout.match(/--[a-z][a-z-]*/g));
  return {
    missing: program.requiredFlags.filter((flag) => !offered.has(flag)),
    version: /\d+\.\d+\.\d+/.exec(version.stdout)?.[0] ?? "UNKNOWN",
  };
}

type Login = NonNullable<ReturnType<typeof readLogin>>;

// Everything that can refuse the program itself, before any cost is reserved.
export async function prepare(
  program: AgentProgram,
  launch: Launch,
  wallMs: number,
  supervision?: AgentSupervision,
): Promise<
  | { refusal: string; details?: Data }
  | { refusal: null; version: string; login: Login }
> {
  const inspected = await inspectProgram(program, launch, supervision);
  if (!inspected) return { refusal: "PROGRAM_INSPECTION_FAILED" };
  if (inspected.refusal) return { refusal: inspected.refusal };
  const { missing, version } = inspected;
  if (missing.length)
    return { refusal: "PROGRAM_OPTIONS_MISSING", details: { missing } };
  try {
    supervision?.beforeSpawn();
  } catch {
    return { refusal: "ADMISSION_UNCONFIRMED" };
  }
  try {
    // The margin keeps the program from renewing a login it cannot save.
    const login = readLogin(program, Date.now() + wallMs + 600000);
    return login
      ? { refusal: null, version, login }
      : { refusal: "LOGIN_USES_API_KEY" };
  } catch {
    return { refusal: "LOGIN_MISSING_OR_EXPIRING" };
  }
}

function conclude(
  outcome: Outcome,
  report: Report | null,
  review: Review | null,
  ceiling: number,
  leaked: boolean,
): [status: string, reason: string] {
  if (outcome.ended === "NOT_STARTED") return ["FAILED", "NOT_STARTED"];
  // First, because it ends the consent whatever else is unknown.
  if (review?.violations.includes("CREDENTIAL_IN_FILES"))
    return ["REJECTED", "CREDENTIAL_IN_FILES"];
  if (leaked) return ["REJECTED", "CREDENTIAL_IN_OUTPUT"];
  if (outcome.tree !== "TERMINATED")
    return ["INCONCLUSIVE", "PROCESS_TREE_UNKNOWN"];
  if (outcome.ended !== "EXITED") return ["INCONCLUSIVE", outcome.ended];
  if (!report) return ["INCONCLUSIVE", "NO_FINAL_REPORT"];
  if (!review) return ["INCONCLUSIVE", "WORKTREE_UNREADABLE"];
  if (review.violations.includes("PROTECTED_PATH"))
    return ["REJECTED", "PROTECTED_PATH"];
  if (review.violations.length) return ["REJECTED", review.violations[0]];
  if (report.costMicroUsd !== null && report.costMicroUsd > ceiling)
    return ["REJECTED", "COST_ABOVE_CEILING"];
  if (!report.succeeded) return ["FAILED", "PROGRAM_REPORTED_FAILURE"];
  if (outcome.exit !== 0) return ["INCONCLUSIVE", "UNEXPECTED_EXIT"];
  if (report.costMicroUsd === null) return ["INCONCLUSIVE", "COST_UNKNOWN"];
  return ["REVIEW_REQUIRED", "UNREVIEWED_CHANGE"];
}

// Every changed path counts, so a rename is seen on both of its sides.
function guard(review: Review, extra: string[]) {
  const guarded = (review.files ?? [])
    .map((f) => f.path)
    .filter((path) => isProtectedFile(path, extra));
  const violations = guarded.length
    ? [...review.violations, "PROTECTED_PATH"]
    : review.violations;
  return { guarded, review: { ...review, violations } };
}

// The agent chose the name. Show it in ASCII that no terminal interprets.
export function escaped(path: string) {
  const text = path.replace(
    /[^\x20-\x5b\x5d-\x7e]/gu,
    (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`,
  );
  return storable([text]) ? text.slice(0, 300) : "REDACTED";
}

// Turns the observations into the record. A leaked login withholds the names,
// the models and the diff.
function evaluate(
  outcome: Outcome,
  report: Report | null,
  seen: Review | null,
  protect: string[],
  ceiling: number,
  leaked: boolean,
) {
  const { guarded, review } = seen
    ? guard(seen, protect)
    : { guarded: [], review: null };
  const [status, reason] = conclude(outcome, report, review, ceiling, leaked);
  const files = leaked ? null : (review?.files ?? null);
  const diff = !leaked && review?.diff?.length ? review.diff : null;
  const notStarted = outcome.ended === "NOT_STARTED";
  const cost = notStarted ? 0 : (report?.costMicroUsd ?? null);
  return {
    files,
    diff,
    status,
    reason,
    costBasis: notStarted
      ? "NOT_STARTED"
      : cost === null
        ? "UNKNOWN"
        : "MEASURED",
    costMicroUsd: cost,
    inputTokens: report?.inputTokens ?? null,
    freshInputTokens: report?.usage.freshInputTokens ?? null,
    cacheWriteTokens: report?.usage.cacheWriteTokens ?? null,
    cacheReadTokens: report?.usage.cacheReadTokens ?? null,
    outputTokens: report?.usage.outputTokens ?? null,
    modelsReported: leaked ? [] : (report?.models ?? []),
    modelUsage: leaked ? [] : (report?.modelUsage ?? []),
    failure: notStarted ? null : report ? report.failure : "UNKNOWN",
    violations: review?.violations ?? [],
    // INCOMPLETE: something in the worktree was not read.
    credentialScan: review?.scanned ? "COMPLETE" : "INCOMPLETE",
    // Every path of the reviewed diff, for the operator and for a delivery.
    changedPaths:
      status === "REVIEW_REQUIRED" ? (files ?? []).map((f) => f.path) : null,
    ...(guarded.length && !leaked
      ? { protectedPaths: guarded.slice(0, 50).map(escaped) }
      : {}),
    filesChanged: files?.length ?? null,
    filesDigest: files && digest(JSON.stringify(files)),
    diffDigest: diff && digest(diff),
    diffBytes: diff?.length ?? null,
    ended: outcome.ended,
    exit: outcome.exit,
    signal: outcome.signal,
    processTree: outcome.tree,
    stdoutBytes: outcome.stdoutBytes,
    stdoutDigest: digest(outcome.stdout),
    stderrBytes: outcome.stderrBytes,
    elapsedMs: outcome.elapsedMs,
  };
}

// Changes that no kept diff holds. A copy that was not searched to the end may
// hold the login, so it never counts, and neither does one with a known leak.
function unsaved(
  outcome: Outcome,
  review: Review | null,
  diff: Buffer | null,
  leaked: boolean,
) {
  if (leaked || outcome.ended === "NOT_STARTED") return false;
  if (!review?.scanned) return false;
  if (review.violations.includes("CREDENTIAL_IN_FILES")) return false;
  return (
    review.violations.includes("DIFF_INCOMPLETE") ||
    (!!review.files?.length && !diff)
  );
}

// The result of a run that only advises. A valid one still changes nothing, and
// a refused one leaves only its reason.
function advised(
  result: Execution["result"],
  read: () => Collected,
): Execution["result"] {
  const { status, reason } = result;
  const finished = status === "REVIEW_REQUIRED";
  const kept = {
    ...result,
    ...{ changedPaths: null, diffDigest: null, diffBytes: null },
  };
  // Without a price the cost waits for the operator, but the advice is there.
  if (!finished && reason !== "COST_UNKNOWN") return kept;
  const found = read();
  if ("findings" in found)
    return finished
      ? { ...kept, ...found, reason: "FINDINGS_RECORDED" }
      : { ...kept, ...found };
  return finished
    ? { ...kept, status: "REJECTED", reason: found.refused }
    : { ...kept, findingsRefused: found.refused };
}

interface Call {
  authorize?: () => void;
  run: string;
  model: string;
  ceiling: number;
  wallMs: number;
  maxOutputBytes: number;
  paths: string[];
  // Added by the operator to the built-in protected paths.
  protect: string[];
  prompt: string;
  // Whether the agent was asked to suggest a lesson.
  proposals: boolean;
  root: string;
  directory: string;
  base: string;
  // Accepted diffs to apply to it first.
  accepted?: Buffer[];
  // Files of the revision to give to the agent. Without it, all of them.
  selected?: string[];
  // For a run whose result is not a change of the project. It reads the result
  // from the copy, and no diff is kept.
  collect?: (workspace: string) => Collected;
  supervision?: AgentSupervision;
  limits?: Limits;
}
// What the journal stores, and what only the caller sees.
interface Execution {
  result: Data & { status: string };
  shown: Data;
}

// Runs the program once in its own worktree. It does not touch the journal.
export async function execute(
  program: AgentProgram,
  launch: Launch,
  login: Login,
  call: Call,
): Promise<Execution> {
  const { root, directory } = call;
  // Git and cleanup can catch a denial internally. Never forget one later
  // in the same mission leg, even if the policy subsequently changes back.
  let denied = false;
  const authorize = call.supervision
    ? () => {
        check(!denied, "Worktree authorization lost");
        denied = true;
        check(call.authorize, "Mission authorization required");
        call.authorize();
        denied = false;
      }
    : call.authorize;
  const notStarted = (reason: string): Execution => ({
    result: {
      status: "FAILED",
      reason,
      costBasis: "NOT_STARTED",
      costMicroUsd: 0,
      worktreeRemoved: !Worktree.leftover(directory),
    },
    shown: {},
  });
  const egress = await Egress.open(program.destinations).catch(() => null);
  if (!egress) return notStarted("EGRESS_NOT_OPENED");
  let tree: Worktree;
  try {
    authorize?.();
    privateDirectory(dirname(directory), true);
    // Fails if it is there: a copy never passes from one run to another.
    mkdirSync(directory, { mode: 0o700 });
  } catch {
    await egress.close();
    return notStarted("WORKTREE_NOT_CREATED");
  }
  try {
    tree = Worktree.create(
      root,
      directory,
      call.base,
      call.selected,
      call.accepted,
      authorize,
    );
    authorize?.();
  } catch {
    await egress.close();
    return notStarted(
      Worktree.leftover(directory)
        ? "WORKTREE_NOT_REMOVED"
        : "WORKTREE_NOT_CREATED",
    );
  }
  const outcome = await contained({
    launch,
    args: program.command(call.model, call.ceiling),
    environment: program.environment,
    nestedSandbox: program.nestedSandbox,
    egress,
    signal: call.supervision?.signal,
    beforeSpawn: call.supervision?.beforeSpawn,
    limits: call.limits,
    wallMs: call.wallMs,
    maxOutputBytes: call.maxOutputBytes,
    input: call.prompt,
    workspace: tree,
    login,
  }).finally(() => egress.close());
  // No child existed. Preserve the copy and do not run Git or cleanup
  // under uncertain authority. This reason is ineligible for auto-retry.
  if (outcome.startRefusal) return notStarted(outcome.startRefusal);
  let report: Report | null = null;
  if (outcome.ended === "EXITED")
    try {
      report = program.report(outcome.stdout);
    } catch {
      // Malformed output leaves the result and its cost unknown.
    }
  // The decoded names can hold a value that is escaped in the raw output.
  const said = [
    outcome.stdout,
    ...(report?.models ?? []),
    report?.message ?? "",
  ];
  const leaked = login.secrets.some((s) => said.some((t) => t.includes(s)));
  const finished = outcome.tree === "TERMINATED";
  // Review can restore permissions and stage changes. If the mission loses
  // custody, keep the observed cost but withhold any publishable artifact.
  const mayUseWorkspace = () => {
    if (!call.supervision) return true;
    try {
      authorize?.();
      return true;
    } catch {
      return false;
    }
  };
  let review: Review | null = null;
  if (finished && mayUseWorkspace())
    try {
      review = await tree.review(call.paths, login.secrets);
    } catch {
      // Reported as an unreadable worktree and an incomplete scan.
    }
  const { files, diff, ...seen } = evaluate(
    outcome,
    report,
    review,
    call.protect,
    call.ceiling,
    leaked,
  );
  const { collect } = call;
  const retained = (): Execution => ({
    result: {
      ...seen,
      ...(!leakedLogin(seen) && {
        status: "INCONCLUSIVE",
        reason: "WORKTREE_AUTHORITY_UNCONFIRMED",
      }),
      changedPaths: null,
      diffDigest: null,
      diffBytes: null,
      network: egress.traffic(),
      worktreeRemoved: false,
    },
    shown: {},
  });
  if (collect && !mayUseWorkspace()) return retained();
  const result = collect ? advised(seen, () => collect(tree.path)) : seen;
  const artifact = join(directory, "changes.diff");
  const kept = collect ? null : diff;
  if (kept) {
    if (!mayUseWorkspace()) return retained();
    writeFileSync(artifact, kept, { flag: "wx", mode: 0o600, flush: true });
  }
  // Only from a run that the operator will review.
  if (!mayUseWorkspace()) return retained();
  const lessonProposal =
    call.proposals && result.status === "REVIEW_REQUIRED"
      ? keepProposal(directory, report?.message ?? null)
      : null;
  const cleaned =
    finished &&
    (collect || !unsaved(outcome, review, diff, leaked)) &&
    Worktree.discard(root, directory, authorize);
  if (denied || !mayUseWorkspace()) return retained();
  const unverified =
    cleaned && !review?.scanned && outcome.ended !== "NOT_STARTED";
  return {
    result: {
      ...result,
      ...(unverified ? { copyRemoved: "NOT_VERIFIABLE" } : {}),
      ...(lessonProposal ? { lessonProposal } : {}),
      network: egress.traffic(),
      worktreeRemoved: cleaned,
    },
    shown: {
      // File names come from the agent. Treat them as untrusted data.
      files: files?.slice(0, 200) ?? null,
      diff: kept && artifact,
      nextCall:
        result.costMicroUsd === null
          ? "BLOCKED_UNTIL_SETTLED"
          : "SUBJECT_TO_CEILING",
      ...(unverified
        ? {
            notice:
              "The working copy was deleted with its changes, because it could not be searched to the end for the login",
          }
        : {}),
      ...(cleaned ? {} : { next: "agents clean --id " + call.run }),
    },
  };
}
