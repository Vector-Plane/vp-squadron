import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { runDirectory } from "../adapters/runner/index.js";
import { Consent } from "../adapters/runner/consent.js";
import { optIn, type OptIn } from "../adapters/runner/opt-in.js";
import { readiness, requestOf } from "../assurance/history.js";
import { privateDirectory, type homes } from "../config/local.js";
import {
  deliveries,
  deliveryPath,
  prepared,
  unsettled,
  type DeliverySubject,
} from "../domain/delivery.js";
import { runPath } from "../domain/execution.js";
import { audit, enforce } from "../governance/index.js";
import type { Graph, Task } from "../graph/index.js";
import { acceptedInputs } from "../maestro/inputs.js";
import { digest, id, safe } from "../policies/files.js";
import { isProtectedFile } from "../policies/protected.js";
import {
  messageFile,
  restricted,
  treeDigest,
  validateMessage,
} from "../skills/git.js";
import type { Journal } from "../storage/journal.js";
import {
  candidateRepository,
  inspectProject,
  prepareCandidate,
  refuse,
  type AcceptedDiff,
  type Candidate,
  type DeliveredCommit,
  type Refusal,
} from "./candidate.js";
import { authority, find, imported, leased } from "./commit.js";
import { landingDirectory, OwnerRepository } from "./owner.js";
import {
  CandidateRepository,
  GitFailure,
  type Identity,
} from "./repository.js";

export type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;
// Outside every project. The name of the project is not in the path.
export const deliveryDirectory = (home: Homes, root: string, name: string) =>
  join(home.data, "deliveries", digest(root).slice(0, 16), id(name));

const refused = (value: object): value is Refusal =>
  "status" in value && value.status === "BLOCKED";

// The owner settings that apply now, or the reason that nothing may use them.
export function ownerSettings(db: Journal, home: Homes): OptIn | Refusal {
  const limits = optIn(db.root);
  if (typeof limits === "string") return refuse(limits);
  const problem = new Consent(home.config, db.root).problem(db, limits.digest);
  if (problem) return refuse(problem, { detail: "Review agents allow" });
  return limits.delivery ? limits : refuse("CHECKS_NOT_CONFIGURED");
}

// What the operator approved, read again on every use. An empty opt-in digest
// matches no delivery.
export function currentBindings(db: Journal, home: Homes, mission: string) {
  if (readiness(db, mission).status !== "APPROVED") return null;
  const settings = ownerSettings(db, home);
  return {
    intent: String(requestOf(db.records, mission)!.fingerprint),
    optInDigest: refused(settings) ? "" : settings.digest,
  };
}

// The exact diffs that the operator accepted in this mission, dependencies
// first. The same gate decides what a dependent agent task starts from.
function acceptedDiffs(
  db: Journal,
  home: Homes,
  mission: string,
  protect: string[],
): AcceptedDiff[] | Refusal {
  const get = (key: string) =>
    db.records.get("missions/" + mission + "/" + key + ".yaml")?.spec;
  if (get("mission")?.state !== "FINISHED")
    return refuse("MISSION_NOT_FINISHED");
  const graph = get("dag") as Graph;
  const everything = { depends: graph.tasks.map((t) => t.id) } as Task;
  const inputs = acceptedInputs(db, mission, graph, everything);
  if (typeof inputs === "string") return refuse(inputs);
  const diffs: AcceptedDiff[] = [];
  for (const { run, diffDigest } of inputs) {
    const spec = db.records.get(runPath(run))!.spec;
    const paths: string[] = spec.changedPaths ?? [];
    const guarded = paths.filter((path) => isProtectedFile(path, protect));
    if (guarded.length)
      return refuse("PROTECTED_PATH", { run, paths: guarded });
    const directory = runDirectory(home.data, db.root, run);
    const file = join(directory, "changes.diff");
    if (!existsSync(file)) return refuse("ARTIFACT_MISSING", { run });
    if (statSync(file).size > 32 * 1024 * 1024)
      return refuse("DIFF_TOO_LARGE", { run });
    const diff = readFileSync(safe(directory, file));
    diffs.push({ run, base: spec.baseRevision, diffDigest, paths, diff });
  }
  return diffs;
}

function now(): Pick<Identity, "seconds" | "offset"> {
  const date = new Date();
  const minutes = -date.getTimezoneOffset();
  const two = (value: number) => String(Math.trunc(value)).padStart(2, "0");
  const size = Math.abs(minutes);
  return {
    seconds: Math.floor(date.getTime() / 1000),
    offset: (minutes < 0 ? "-" : "+") + two(size / 60) + two(size % 60),
  };
}

// Reasons that belong to the project of the owner, found before the checks run.
function ownerObstacle(
  owner: OwnerRepository,
  directory: string,
  { base, commit }: Candidate,
) {
  const candidate = CandidateRepository.open(candidateRepository(directory));
  const paths = owner
    .states(candidate.touchedFiles(base, commit))
    .filter((f) => f.disk !== "BASE" || f.index !== "BASE")
    .map((f) => f.path);
  return paths.length ? refuse("OWNER_CHANGES", { paths }) : null;
}

export interface PrepareRequest {
  mission: string;
  id: string;
  // Reviewed file of the operator with the complete commit message. Only a
  // revert has a message of its own.
  file?: string;
  // The delivered commit to take back, in place of the accepted diffs.
  reverts?: DeliveredCommit;
  execute: boolean;
}
interface Assembly {
  candidate: Candidate;
  message: string;
  subject: DeliverySubject;
}

const revertMessage = (commit: string) =>
  "revert: remove the change of commit " +
  commit.slice(0, 12) +
  "\n\nThis takes back the files of commit " +
  commit +
  ".\n";

// Builds the commit in `directory`. The caller removes it after a refusal.
function assemble(
  db: Journal,
  home: Homes,
  { mission, file, reverts }: PrepareRequest,
  directory: string,
): Assembly | Refusal {
  const { root } = db;
  const ready = readiness(db, mission);
  if (ready.status !== "APPROVED")
    return refuse("REQUEST_NOT_APPROVED", { detail: String(ready.reason) });
  if (deliveries(db.records).some((d) => unsettled(d.delivery)))
    return refuse("OTHER_DELIVERY_OPEN");
  const settings = ownerSettings(db, home);
  if (refused(settings)) return settings;
  const { decision, policy, permitted } = authority(db, { mission });
  if (!permitted) return refuse("POLICY_DENIED");
  const written =
    reverts && file === undefined
      ? revertMessage(reverts.commit)
      : messageFile(root, file!).toString("utf8");
  const message = written.endsWith("\n") ? written : written + "\n";
  const validation = validateMessage(Buffer.from(message), policy.git);
  if (validation.status !== "VALID")
    return refuse("MESSAGE_REFUSED", {
      detail: validation.violations.join(", "),
    });
  const diffs = reverts ?? acceptedDiffs(db, home, mission, settings.protect);
  if (refused(diffs)) return diffs;

  const project = inspectProject(root);
  if (project.status === "BLOCKED") return project;
  const owner = new OwnerRepository(root, landingDirectory(directory));
  const branch = owner.branch();
  if (!branch) return refuse("NO_LOCAL_BRANCH");
  const rule = owner.obstacle(branch.name);
  if (rule) return refuse(rule);
  const person = owner.identity();
  if (!person) return refuse("IDENTITY_MISSING");
  const identity = { ...person, ...now() };
  const candidate = prepareCandidate({
    ...{ project: root, directory, diffs, message, identity },
  });
  if (candidate.status === "BLOCKED") {
    if (!reverts) return candidate;
    // The only diff starts from the delivered commit, not from an agent run.
    const { reason, paths, detail } = candidate;
    return refuse(reason === "BASE_CHANGED" ? "CONFLICT" : reason, {
      ...(paths && { paths }),
      ...(detail && { detail }),
    });
  }
  const { base, tree, commit, branchDigest, diff } = candidate;
  // The owner can have protected a path after it was delivered.
  const guarded = candidate.paths.filter((path) =>
    isProtectedFile(path, settings.protect),
  );
  if (guarded.length) return refuse("PROTECTED_PATH", { paths: guarded });
  // Another branch or commit appeared while the candidate was being built.
  if (branchDigest !== digest(branch.name) || base !== branch.commit)
    return refuse("REPOSITORY_CHANGING");
  // The operator has to be able to read every byte that is confirmed.
  if (!isUtf8(diff)) return refuse("TEXT_NOT_UTF8");
  // A value split over two diffs shows only here.
  const found = restricted(diff.toString("utf8"));
  if (found)
    return refuse("SENSITIVE_CONTENT", {
      paths: [found.file],
      detail: "line " + (found.line ?? "unknown") + ", " + found.side,
    });
  const obstacle = ownerObstacle(owner, directory, candidate);
  if (obstacle) return obstacle;
  const subject: DeliverySubject = {
    mission,
    ...(reverts
      ? { kind: "REVERT", reverts: reverts.delivery, runs: [] }
      : { kind: "CHANGE", runs: candidate.runs }),
    ...{ branchDigest, base, tree, commit },
    treeDigest: treeDigest(candidateRepository(directory), commit),
    messageDigest: validation.messageDigest,
    identityDigest: digest(JSON.stringify(candidate.identity)),
    intent: String(requestOf(db.records, mission)!.fingerprint),
    optInDigest: settings.digest,
    skillsPolicyDigest: policy.hash,
    policyHash: decision.policyHash,
  };
  return { candidate, message, subject };
}

// A process that dies before the record leaves a directory that no delivery
// names. The caller holds the lease, so nothing is preparing one. Only names
// generated for this mission count, with a candidate alone inside.
const abandoned = /^-[0-9a-f]{8}(\.[0-9a-f-]{36}\.partial)?$/;
function removeAbandoned(db: Journal, parent: string, mission: string) {
  if (!existsSync(privateDirectory(parent))) return;
  for (const entry of readdirSync(parent)) {
    if (!entry.startsWith(mission)) continue;
    if (!abandoned.test(entry.slice(mission.length))) continue;
    if (db.records.has(deliveryPath(entry))) continue;
    const path = join(parent, entry);
    const { uid, mode } = lstatSync(path);
    // The type and permissions of a directory that only its owner can use.
    if (uid !== process.getuid?.() || (mode & 0o170077) !== 0o040000) continue;
    if (readdirSync(path).some((name) => name !== "repository")) continue;
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  }
}

// Joins the accepted diffs of a finished mission in one exact commit, outside
// the project. The preview builds the same change and keeps nothing.
export function prepareDelivery(
  db: Journal,
  home: Homes,
  request: PrepareRequest,
) {
  const { mission, execute } = request;
  const name = id(request.id);
  const verdict = enforce(db, "mission.plan", mission, { mission });
  if (db.records.has(deliveryPath(name))) return refuse("DELIVERY_EXISTS");
  const place = execute ? name : "preview-" + randomUUID();
  const directory = deliveryDirectory(home, db.root, place);
  // Without a record, only an interrupted preparation can have left it.
  const clear = () => rmSync(directory, { recursive: true, force: true });
  const build = (record: (subject: DeliverySubject) => void) => {
    let kept = false;
    clear();
    try {
      const made = assemble(db, home, request, directory);
      if (refused(made)) return made;
      const { candidate, message, subject } = made;
      record(subject);
      kept = execute;
      return {
        status: execute ? ("PREPARED" as const) : ("PREVIEW" as const),
        id: name,
        mission,
        ...(subject.reverts
          ? { reverts: subject.reverts }
          : { runs: candidate.runs }),
        paths: candidate.paths,
        base: candidate.base,
        // The date is part of the commit, so a preview cannot name it.
        ...(execute ? { commit: candidate.commit } : {}),
        author: candidate.identity,
        message,
        applied: false,
        next: execute
          ? "delivery check --id " + name + " --execute"
          : "Repeat with --execute",
      };
    } catch (error) {
      if (!(error instanceof GitFailure)) throw error;
      return refuse("GIT_FAILED", { detail: error.message });
    } finally {
      if (!kept) clear();
    }
  };
  if (!execute) return build(() => {});
  return leased(db, (lease) => {
    if (db.records.has(deliveryPath(name))) return refuse("DELIVERY_EXISTS");
    removeAbandoned(db, dirname(directory), mission);
    return build((subject) =>
      db.commit(
        [
          audit(db, verdict),
          db.change(
            deliveryPath(name),
            "Operation",
            "delivery-" + name,
            prepared(subject, lease.fence),
            "DELIVERY_PREPARED",
          ),
        ],
        lease,
      ),
    );
  });
}

// Prepares a second commit that takes the first one back. The history keeps
// both, and every later step is the same as for any delivery.
export function revertDelivery(
  db: Journal,
  home: Homes,
  {
    reverts: name,
    ...request
  }: Pick<PrepareRequest, "id" | "file" | "execute"> & { reverts: string },
) {
  const delivered = find(db, name);
  if (!delivered) return refuse("DELIVERY_MISSING");
  if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
  const { mission, status, base, commit } = delivered;
  if (status !== "COMMITTED")
    return refuse("DELIVERY_NOT_COMMITTED", { detail: status });
  const reverts = { delivery: name, base, commit };
  return prepareDelivery(db, home, { ...request, mission, reverts });
}
