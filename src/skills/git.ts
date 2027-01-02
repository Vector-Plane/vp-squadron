import {
  openSync,
  opendirSync,
  closeSync,
  constants,
  existsSync,
  statSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { condensed } from "../policies/condense.js";
import { knownFormat, shown } from "../policies/disclosure.js";
import { check, digest, safe } from "../policies/files.js";
import type { Data } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";
import { decide, SourceDenied } from "../governance/index.js";
import { diffRows, wrappedValue } from "./diff-lines.js";

const binary = "/usr/bin/git";
const machine = {
  PATH: "/usr/bin:/bin",
  LANG: "C",
  HOME: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: "",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
};
const options = [
  "--no-pager",
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
];
function readGit(
  dir: string,
  args: string[],
  input?: number,
  optional = false,
  allowed?: () => boolean,
) {
  check(gitAvailable(), "Approved Git unavailable");
  if (allowed && !allowed()) throw new SourceDenied("Git access changed");
  const result = spawnSync(binary, [...options, ...args], {
    cwd: dir,
    stdio: [input ?? "ignore", "pipe", "pipe"],
    env: machine,
    timeout: 4000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (allowed && !allowed()) throw new SourceDenied("Git access changed");
  check(
    !result.error &&
      (result.status === 0 || (optional && result.status === 1)) &&
      // A successful status may omit unreadable directories and only warn.
      (args[0] !== "status" || result.stderr?.length === 0) &&
      !result.signal &&
      result.stdout &&
      isUtf8(result.stdout),
    "Git inspection unavailable or exceeded safe limits",
  );
  return result.stdout.toString();
}
export function gitAvailable() {
  return (
    existsSync(binary) &&
    realpathSync(binary) === binary &&
    statSync(binary).isFile() &&
    statSync(binary).uid === statSync("/").uid &&
    (statSync(binary).mode & 0o022) === 0
  );
}
const privateValue =
  /(?:\b(?:password|secret|token|api[-_]?key|access[-_]?key|authorization)\b\s*["']?\s*[:=]\s*["']?[^\s"'{}]{3,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+[\w./+-]+|\b(?:gh[pousr]_|sk-|AKIA)[a-z0-9_-]{12,}|:\/\/[^ /]+:[^ /]+@)/i;
const unsafePath =
  /(?:^|\/)(?:\.|node_modules(?:\/|$)|runbook(?:\/|$))|secret|passwd|password|credential|account[-_]?key|token|\.pem$|\.p12$|\.key$|\.pfx$|\.jks$/i;
const verbs = new Set(
  "add adjust align allow apply avoid block build bump cache capture change check clean clarify close collect compare complete configure consolidate correct create decode define delete deny deploy detect disable document drop enable encode enforce ensure expand expose extend extract fail filter fix follow format generate guard handle hide honor implement improve include increase initialize inspect integrate introduce isolate keep limit link load log maintain make map merge migrate move normalize open optimize parse persist pin plan prepare preserve prevent process protect provide publish read record recover reduce refactor refresh register reject release remove rename render repair replace report require reset resolve restore restrict retain return reuse review revert route run sanitize save scope separate set show simplify skip split stage stop store support sync test tighten track translate trim update upgrade use validate verify warn write".split(
    " ",
  ),
);
const types = new Set(
  "feat fix refactor perf docs style chore build ci revert".split(" "),
);
const code =
  /\.(?:[cm]?[jt]sx?|java|cs|php|scala|dart|groovy|cc|cpp|cxx|hpp|vue|svelte)$/i;
// A constructor call that ends its line, given only names, holds no value even
// when a keyword receives it. Arguments may span several diff lines.
const construction =
  /^[\w-]+\s*["']?\s*[:=]\s*new\s+[A-Za-z_][\w.]*(?:<[A-Za-z_., \t]{0,200}>)?\((?:[A-Za-z_., \t]|\r?\n[ +-]){0,400}\)[;,)\]} \t]*\r?\n/;
const everyPrivateValue = new RegExp(privateValue, "gi");
function refusedAt(text: string, file = "") {
  const known = text.search(knownFormat);
  const short = condensed(text);
  for (const match of short.text.matchAll(everyPrivateValue)) {
    const index = short.at(match.index);
    if (known >= 0 && known < index) break;
    if (!code.test(file) || !construction.test(text.slice(index, index + 1000)))
      return index;
  }
  return known;
}
// The same rules, only for a match that ends in the text after `below`. The
// joined text has no long run of spaces, so no place in it moves.
const crosses = (text: string, below: number, file: string) =>
  [...condensed(text).text.matchAll(everyPrivateValue)].some(
    ({ index, 0: found }) =>
      index < below &&
      index + found.length > below &&
      (!code.test(file) || !construction.test(text.slice(index) + "\n")),
  );
// Where a value starts, or the line of its name when the value is below it.
function sensitiveIn(text: string, file = "") {
  const index = refusedAt(text, file);
  if (index >= 0) return { index, side: null };
  const wrapped = wrappedValue(text, (joined, below) =>
    crosses(joined, below, file),
  );
  return { index: wrapped?.row.offset ?? -1, side: wrapped?.side ?? null };
}
const lineAt = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;
// A context line belongs to both versions. `side` says which one was read.
function locate(part: string, index: number, side: "old" | "new" | null) {
  const at: { line: number | null; side: "old" | "new" } = {
    line: null,
    side: "new",
  };
  for (const row of diffRows(part)) {
    if (row.offset > index) break;
    at.line = null;
    if (row.mark === null) continue;
    at.side = side ?? (row.mark === "-" ? "old" : "new");
    at.line = row[at.side];
  }
  return at;
}
// Content lines always carry a prefix, so only real headers split the diff.
export function restricted(diff: string) {
  for (const part of diff.split(/(?<![^\n])(?=diff --git )/)) {
    const file = /^diff --git a\/(\S+) b\/\1\n/.exec(part)?.[1] ?? "unknown";
    const { index, side } = sensitiveIn(part, file);
    if (index >= 0) {
      const at = locate(part, index, side);
      return { file: shown(file, (name) => privateValue.test(name)), ...at };
    }
  }
  return null;
}
export interface GitRules {
  maxSubject: number;
  scopes: string[] | null;
  signoff: boolean;
  attributionConflict: boolean;
  types: string[] | null;
}
export const defaults: GitRules = {
  maxSubject: 72,
  scopes: null,
  signoff: false,
  attributionConflict: false,
  types: null,
};
function trailers(text: string, path?: string, allowed?: () => boolean) {
  // A real message file is parsed using Git porcelain with isolated Git config.
  // In-memory drafts have no file. Accept only an unambiguous terminal block.
  if (!path) {
    const block = text.trimEnd().split(/\n\n+/);
    return block.length > 1 &&
      block
        .at(-1)!
        .split("\n")
        .every((v) => /^[a-z][a-z-]+:\s+\S/i.test(v))
      ? block.at(-1)!
      : "";
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const parsed = readGit(
      "/",
      ["interpret-trailers", "--parse", "--no-divider"],
      fd,
      false,
      allowed,
    );
    check(
      readFileSync(path, "utf8").normalize("NFKC").replace(/\r\n/g, "\n") ===
        text,
      "Message changed during validation",
    );
    return parsed;
  } finally {
    closeSync(fd);
  }
}
export function validateMessage(
  bytes: Buffer,
  rules: GitRules = defaults,
  path?: string,
  allowed?: () => boolean,
) {
  check(
    bytes.length > 0 && bytes.length <= 16384 && isUtf8(bytes),
    "Commit message must be bounded UTF-8",
  );
  const raw = bytes.toString(),
    text = raw.normalize("NFKC").replace(/\r\n/g, "\n");
  const [subject, second] = text.split("\n");
  const errors: string[] = [];
  const reject = (key: string) => {
    if (!errors.includes(key)) errors.push(key);
  };
  if (
    /[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/u.test(text) ||
    /[\t ]$/m.test(text)
  )
    reject("unsafe-format");
  if (/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(text))
    reject("emoji");
  if (/[\r\n]/.test(raw.split("\n")[0].replace(/\r$/, "")) || second)
    reject("blank-line");
  const parsed = subject.match(
    /^([a-z][a-z0-9-]*)(?:\(([a-z0-9][a-z0-9._/-]{0,49})\))?(!)?: ([A-Za-z][a-z]+) ([^\s].*)$/,
  );
  if (!parsed) reject("conventional-header");
  else {
    const [, type, scope, , verb, object] = parsed;
    if (!types.has(type) || (rules.types && !rules.types.includes(type)))
      reject("type");
    if (
      scope &&
      (scope.includes("..") ||
        scope.includes("//") ||
        (rules.scopes && !rules.scopes.includes(scope)))
    )
      reject("scope");
    if (
      !verbs.has(verb.toLowerCase()) ||
      /[.!?]$/.test(object) ||
      /[^ -~]/.test(subject)
    )
      reject("english-imperative");
  }
  if ([...subject].length > rules.maxSubject) reject("subject-limit");
  const sensitive = sensitiveIn(text).index;
  if (sensitive >= 0) reject("sensitive-content");
  if (
    /(?:^|[\s(])(?:#\d+|[A-Z][A-Z0-9]+-\d+|(?:fix(?:es)?|close[sd]?|resolve[sd]?|refs?|issues?)\s*(?::\s*)?(?:#|https?:\/\/|\d))/im.test(
      text.replace(
        /\bGPT-\d+(?:\.\d+)?(?= (?:support|adapter|model|integration)\b)/gi,
        "GPT",
      ),
    ) ||
    /https?:\/\//i.test(text)
  )
    reject("unverified-work-item");
  const footer = trailers(text, path, allowed);
  const combined = (text + "\n" + footer)
    .replace(/\p{Cf}|[*_`~]/gu, "")
    .replace(/[\p{Pd}]/gu, "-");
  if (
    /\bco[\s-]*author(?:ed)?[\s-]*by\b/i.test(
      combined.replace(
        /\b(?:literal token|literal string|literal trailer) co-authored-by:(?=[.!?]?\s*$)/gim,
        "",
      ),
    )
  )
    reject("no-coauthor");
  // Check generic credit trailers even when the model or assistant is unknown.
  // It looks from the last line break, or empty lines would be read many times.
  const genericCredit =
    /(?:^|\n)[^\S\n]*(?:(?:ai|model|llm)[- ]+)?(?:generated|written|assisted|created|produced|powered|co-created|developed|authored)[- ]+(?:by|with|using)\s*[:=]|\b(?:ai|llm)[ -]+(?:assisted|generated|authored)\b/i;
  const model =
    /\b(?:claude|codex|chatgpt|gemini|copilot|cursor|gpt[\w.-]*|openai|anthropic|deepseek|windsurf|ai|llm|artificial intelligence|language model|coding agent|model assistant)\b/i;
  const credit =
    /\b(?:generated|written|created|implemented|composed|produced|developed|authored|powered|assisted|coded|drafted|prepared|made|built|suggested|edited|reviewed|contributed)\s+(?:automatically\s+)?(?:by|using|via|with)\b|\b(?:special )?(?:thanks to|courtesy of|assistance from|help from)\b|\b(?:credit|generator|assistant|author|reviewed-by|signed-off-by|model|pair-programmed-with)\s*[:=]/gi;
  if (genericCredit.test(combined)) reject("no-promotional-credit");
  for (const part of combined.split(/\n\s*\n/)) {
    for (const m of part.matchAll(credit)) {
      const tail = part.slice(m.index + m[0].length);
      // A statement about adapter output is distinct from credit for the change.
      if (
        /\bgenerated by$/i.test(m[0]) &&
        /\S/.test(part.slice(0, m.index)) &&
        /^\s+(?:the )?[\w.-]+ (?:adapter|parser|client|driver|gateway|connector|endpoint|api)\b/i.test(
          tail,
        )
      )
        continue;
      if (
        /^(?:created|generated) by$/i.test(m[0]) &&
        /\b(?:files|artifacts|logs|metadata|responses|entries)\s+$/i.test(
          part.slice(0, m.index),
        ) &&
        /^\s+\w+(?: Code)?[.!?]?\s*$/i.test(tail)
      )
        continue;
      if (model.test(tail)) reject("no-promotional-credit");
    }
    const who = part.search(model);
    if (
      who >= 0 &&
      /^(?:[\w.-]+(?: (?:code|agent|assistant))?)\s+(?:automatically )?(?:generated|authored|wrote|created|produced|implemented|assisted with)\s+(?:this|the|my|our)\s+(?:change|patch|code|commit|message|work|update|implementation)\b/i.test(
        part.slice(who),
      )
    )
      reject("no-promotional-credit");
  }
  const signoff =
    /^Signed-off-by: [^<>\s](?:[^<>\r\n]*[^<>\s])? <[^<>\s@]+@[^<>\s@]+>$/i;
  const dco = text
    .split("\n")
    .filter((line) => /^\s*signed[\s-]*off[\s-]*by\b/i.test(line));
  const parsedDco = footer
    .split("\n")
    .filter((line) => /^signed-off-by:/i.test(line));
  if (
    dco.length !== parsedDco.length ||
    [...dco, ...parsedDco].some((line) => !signoff.test(line))
  )
    reject("malformed-signoff");
  if (rules.signoff && (!dco.length || !parsedDco.length))
    reject("missing-signoff");
  if (rules.attributionConflict) reject("obligations-conflict");
  return {
    status: errors.length ? "BLOCKED" : "VALID",
    scope: "message-only",
    violations: errors,
    ...(sensitive < 0 ? {} : { sensitiveLine: lineAt(text, sensitive) }),
    messageDigest: digest(bytes),
    subjectLength: [...subject].length,
  };
}
export function messageFile(root: string, file: string) {
  check(
    typeof file === "string" &&
      /^[\w./-]{1,160}$/.test(file) &&
      !unsafePath.test(file) &&
      !file.startsWith("/"),
    "Use a relative non-sensitive message file outside hidden folders",
  );
  const path = safe(root, file);
  check(
    statSync(path).isFile() && statSync(path).size <= 16384,
    "Invalid message file",
  );
  return readFileSync(path);
}
// Read the complete staged tree without git write-tree, which would write objects.
// Both Git listings are NUL-delimited with the same path ordering.
export function treeDigest(
  root: string,
  commit?: string,
  allowed?: () => boolean,
) {
  const listing = readGit(
    root,
    commit
      ? ["ls-tree", "-r", "-z", "--full-tree", commit]
      : ["ls-files", "--stage", "-z", "--"],
    undefined,
    false,
    allowed,
  );
  const rows = listing
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const match = commit
        ? /^(\d{6}) (?:blob|commit) ([a-f0-9]{40,64})\t([\s\S]+)$/.exec(line)
        : /^(\d{6}) ([a-f0-9]{40,64}) 0\t([\s\S]+)$/.exec(line);
      check(match, "Ambiguous tree entry");
      return match.slice(1);
    });
  return digest(JSON.stringify(rows));
}
function checkedGit(root: string, allowed: () => boolean, planning = false) {
  check(gitAvailable(), "No approved Git executable");
  const repo = safe(root, ".git");
  check(
    existsSync(repo) && statSync(repo).isDirectory(),
    "Select the authorized Git root. Linked worktrees require manual review",
  );
  for (const key of [
    "index",
    "objects",
    "objects/info/alternates",
    "config",
    "HEAD",
  ])
    safe(root, ".git/" + key);
  check(
    !existsSync(safe(root, ".git/objects/info/alternates")),
    "External object stores require review",
  );
  if (planning)
    check(!existsSync(safe(root, ".git/commondir")), "Shared Git directory");
  const git = (...a: string[]) => readGit(root, a, undefined, false, allowed);
  const dynamic = readGit(
    root,
    [
      "config",
      "--local",
      "--no-includes",
      "--name-only",
      "--get-regexp",
      "^(filter\\.|include|core\\.worktree|extensions\\.|submodule\\.|diff\\..*\\.command|remote\\..*\\.promisor|core\\.attributesfile)" +
        (planning ? "|^core\\.excludesfile$" : ""),
    ],
    undefined,
    true,
    allowed,
  );
  check(
    !dynamic &&
      realpathSync(git("rev-parse", "--show-toplevel").trim()) === root,
    "External or dynamic Git configuration requires review",
  );
  return git;
}

// Count registrations, not live writers. Asking Git to classify prunable
// checkouts could inspect paths outside the project's authorized root.
function worktreeRegistrations(root: string) {
  const path = safe(root, ".git/worktrees");
  let count = 1;
  if (!existsSync(path)) return count;
  const directory = opendirSync(path);
  try {
    for (let row = directory.readSync(); row; row = directory.readSync()) {
      check(row.isDirectory() && count < 256, "Review worktree metadata");
      count++;
    }
  } finally {
    directory.closeSync();
  }
  return count;
}

// Advisory only. A future checkout command must acquire its own lease and
// revalidate the source and destination immediately before any mutation.
export function worktreePlan(root: string, allowed: () => boolean) {
  const git = checkedGit(root, allowed, true);
  const baseline = () => {
    for (const key of [
      "index.lock",
      "HEAD.lock",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "BISECT_START",
    ])
      check(!existsSync(safe(root, ".git/" + key)), "Git operation pending");
    const ref = readGit(
      root,
      ["symbolic-ref", "-q", "HEAD"],
      undefined,
      true,
      allowed,
    ).trim();
    const head = readGit(
      root,
      ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      undefined,
      true,
      allowed,
    ).trim();
    check(!head || /^[0-9a-f]{40}$/.test(head), "Unsupported Git revision");
    return { ref, head, worktrees: worktreeRegistrations(root) };
  };
  const before = baseline();
  const index = git("ls-files", "--stage", "-v", "-z", "--");
  for (const entry of index.split("\0")) {
    if (!entry) continue;
    // Unsupported gitlinks, skip-worktree and assume-unchanged entries
    // cannot establish a complete local observation.
    check(/^[HM] (100644|100755|120000) /.test(entry), "Review Git index");
  }
  const rows = git(
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=all",
    "--",
  );
  let staged = 0,
    unstaged = 0,
    untracked = 0,
    unmerged = 0;
  for (const row of rows.split("\0")) {
    if (!row) continue;
    const xy = row.slice(0, 2);
    if (xy === "??") untracked++;
    else if (xy.includes("U") || xy === "AA" || xy === "DD") unmerged++;
    else {
      check(/^[ MADT]{2}$/.test(xy) && xy !== "  ", "Unknown Git status");
      if (xy[0] !== " ") staged++;
      if (xy[1] !== " ") unstaged++;
    }
  }
  check(
    index === git("ls-files", "--stage", "-v", "-z", "--") &&
      JSON.stringify(before) === JSON.stringify(baseline()),
    "Git baseline changed",
  );
  const reasons: string[] = [];
  if (!before.head) reasons.push("UNBORN");
  if (!before.ref.startsWith("refs/heads/")) reasons.push("NO_LOCAL_BRANCH");
  if (unmerged) reasons.push("CONFLICT");
  if (staged || unstaged || untracked) reasons.push("DIRTY_BASE");
  return {
    status: reasons.length ? "BLOCKED" : "PLANNED",
    readOnly: true,
    authority: "NONE",
    registrationScope: "LOCAL_METADATA_ONLY",
    observedAt: new Date().toISOString(),
    head: before.head || "UNBORN",
    branchRefDigest: before.ref ? digest(before.ref) : null,
    worktrees: before.worktrees,
    staged,
    unstaged,
    untracked,
    unmerged,
    reasons,
    next: reasons.length ? "RECONCILE_BASELINE" : "REQUEST_ISOLATION_REVIEW",
  };
}

function indexState(root: string, allowed: () => boolean) {
  const git = checkedGit(root, allowed);
  const ref = readGit(
    root,
    ["symbolic-ref", "-q", "--short", "HEAD"],
    undefined,
    true,
    allowed,
  ).trim();
  const branch =
    /^[a-zA-Z0-9._/-]{1,80}$/.test(ref) && !unsafePath.test(ref)
      ? ref
      : ref
        ? "REDACTED"
        : "DETACHED";
  const head =
    readGit(
      root,
      ["rev-parse", "--verify", "--quiet", "HEAD"],
      undefined,
      true,
      allowed,
    ).trim() || "UNBORN";
  const flags = [
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=none",
    "--submodule=short",
    "--no-renames",
  ];
  const list = (s: string) => s.split("\0").filter(Boolean);
  const staged = list(
    git("diff", "--cached", ...flags, "--name-only", "-z", "--"),
  );
  const unstaged = list(
    git("diff", ...flags, "--ignore-submodules=all", "--name-only", "-z", "--"),
  );
  const untracked = list(
    git(
      "ls-files",
      "--others",
      "--exclude-standard",
      "--directory",
      "-z",
      "--",
    ),
  );
  const unmerged = list(git("ls-files", "-u", "-z", "--"));
  const facts = {
    branch,
    head,
    staged: staged.length,
    unstaged: unstaged.length,
    untracked: untracked.length,
    unmerged: unmerged.length,
  };
  if (
    unmerged.length ||
    !staged.length ||
    staged.length > 100 ||
    staged.some(
      (p) =>
        // Product source, unlike the private runbook/ data directories.
        unsafePath.test(p.replace(/^src\/runbook\//, "src/")) ||
        !/^[a-zA-Z0-9_/-][a-zA-Z0-9_./-]{0,159}$/.test(p),
    )
  )
    return {
      ...facts,
      eligible: false,
      reason: unmerged.length
        ? "unmerged"
        : !staged.length
          ? "empty-index"
          : "restricted-path-or-limit",
    };
  const raw = git(
    "diff",
    "--cached",
    ...flags,
    "--raw",
    "--no-abbrev",
    "-z",
    "--",
  );
  if (
    raw
      .split("\0")
      .some((line) =>
        /^:\d{6} (?:120000|160000)|^:(?:120000|160000)/.test(line),
      )
  )
    return { ...facts, eligible: false, reason: "link-or-submodule" };
  const diff = git(
    "diff",
    "--cached",
    ...flags,
    "--full-index",
    "--no-color",
    "--",
  );
  const sensitiveAt = restricted(diff);
  if (!diff || sensitiveAt || /^Binary files /m.test(diff))
    return {
      ...facts,
      eligible: false,
      reason: "restricted-or-binary-diff",
      ...(sensitiveAt ? { sensitiveAt } : {}),
    };
  const docs = staged.every((p) => /\.md$|^docs\//i.test(p));
  const single = staged.length === 1 ? staged[0].split("/").at(-1)! : undefined;
  const proposed = docs
    ? "docs: update documentation"
    : single && single.length <= 35
      ? "chore: update " + single
      : "chore: update project files";
  const tree = treeDigest(root, undefined, allowed);
  // Without renames every raw entry is a header and one path.
  const fields = list(raw);
  const files = staged.map((path, i) => ({
    path,
    change: fields[i * 2].at(-1),
  }));
  return {
    ...facts,
    files,
    eligible: true,
    treeDigest: tree,
    stagedDigest: digest(JSON.stringify({ raw, diff, head, ref, tree })),
    proposed,
    docs,
  };
}
export function gitAccess(
  db: Journal,
  action: string,
  expected?: Pick<ReturnType<typeof decide>, "project" | "policyHash">,
) {
  const validation = action === "git validate-message";
  const capability = validation ? "git.validate" : "git.read";
  const resource = validation ? "project" : "repository";
  const binding =
    expected ??
    decide({ root: db.root, records: db.records }, capability, resource);
  return () => {
    try {
      db.current();
      const view = { root: db.root, records: db.records };
      return [
        decide(view, capability, resource),
        decide(view, "skill.read", "project"),
      ].every(
        (decision) =>
          decision.decision === "ALLOW" &&
          decision.project === binding.project &&
          decision.policyHash === binding.policyHash,
      );
    } catch {
      return false;
    }
  };
}

export function inspectGit(
  db: Journal,
  action: string,
  options: Data,
  rules: GitRules,
  allowed = gitAccess(db, action),
) {
  if (!allowed()) throw new SourceDenied("Git access denied");
  const result = inspect(db, action, options, rules, allowed);
  if (!allowed()) throw new SourceDenied("Git access changed");
  return result;
}

function inspect(
  db: Journal,
  action: string,
  options: Data,
  rules: GitRules,
  allowed: () => boolean,
) {
  const message = options.file ? messageFile(db.root, options.file) : undefined;
  if (action === "git validate-message") {
    check(message, "Specify --file");
    return validateMessage(
      message,
      rules,
      safe(db.root, options.file),
      allowed,
    );
  }
  const state = indexState(db.root, allowed);
  if (action === "git status") {
    return { status: "OBSERVED", ...state, proposed: undefined };
  }
  if (!state.eligible || !("proposed" in state) || !state.proposed)
    return { status: "BLOCKED", ...state };
  const candidate = message ?? Buffer.from(state.proposed + "\n");
  const validation = validateMessage(
    candidate,
    rules,
    message ? safe(db.root, options.file) : undefined,
    allowed,
  );
  if (
    state.docs &&
    !candidate.toString().startsWith("docs:") &&
    !candidate.toString().startsWith("docs(")
  ) {
    validation.status = "BLOCKED";
    validation.violations.push("docs-only-diff");
  }
  const { proposed, ...facts } = state;
  const receipt = {
    ...facts,
    ...validation,
    scope: "staged-and-message",
    policyDigest: digest(JSON.stringify(rules)),
  };
  if (action === "git commit-message")
    return {
      ...receipt,
      status: validation.status === "VALID" ? "PREPARED" : "BLOCKED",
      proposal:
        !message && validation.status === "VALID" ? proposed : undefined,
      review:
        "Check semantic accuracy and genuine signoff before authorization",
    };
  check(action === "git commit", "Unsupported Git action");
  const prior = db.records.get(
    "skills/git/plans/" + digest(String(options.task ?? "default")) + ".yaml",
  )?.spec;
  const reason = !prior
    ? "Prepare and record a message first"
    : prior.stagedDigest !== state.stagedDigest
      ? "Staged diff changed"
      : prior.messageDigest !== validation.messageDigest
        ? "Message bytes changed"
        : prior.policyDigest !== receipt.policyDigest
          ? "Policy changed"
          : validation.status !== "VALID"
            ? "Final validation failed"
            : "No trusted human authorization adapter installed";
  return {
    ...receipt,
    status: "BLOCKED",
    reason,
    authority: decide(db, "git.commit", "repository"),
    effects: [],
  };
}

// Return only digests and references. A host must preserve existing hooks, DCO
// and identity. A changed result is a reconciliation incident, never a rewrite.
export function postCommit(
  root: string,
  expected: string,
  base: string,
  rules: GitRules,
  approvedTree: string,
  allowed: () => boolean,
) {
  const head = readGit(
    root,
    ["rev-parse", "--verify", "HEAD"],
    undefined,
    false,
    allowed,
  ).trim();
  if (head === base)
    return {
      status: "BLOCKED",
      reason: "No changed HEAD. Check effects manually.",
    };
  const raw = readGit(
    root,
    ["cat-file", "commit", head],
    undefined,
    false,
    allowed,
  );
  const split = raw.indexOf("\n\n");
  check(split > 0, "Malformed Git object");
  const message = Buffer.from(raw.slice(split + 2));
  const inspected = validateMessage(message, rules, undefined, allowed);
  const parents = raw
    .slice(0, split)
    .split("\n")
    .filter((line) => line.startsWith("parent "));
  const lineage =
    base === "UNBORN"
      ? parents.length === 0
      : parents.length === 1 && parents[0] === "parent " + base;
  const tree = treeDigest(root, head, allowed);
  const matchesTree = tree === approvedTree;
  if (!allowed()) throw new SourceDenied("Git access changed");
  return {
    head,
    treeDigest: tree,
    matchesTree,
    messageDigest: inspected.messageDigest,
    violations: inspected.violations,
    lineage,
    status:
      lineage &&
      matchesTree &&
      inspected.status === "VALID" &&
      inspected.messageDigest === expected
        ? "OBSERVED"
        : "BLOCKED",
  };
}
