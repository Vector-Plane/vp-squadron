import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { runDirectory } from "../adapters/runner/index.js";
import { Consent } from "../adapters/runner/consent.js";
import { readOptIn } from "../adapters/runner/authorization.js";
import type { OptIn } from "../adapters/runner/opt-in.js";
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
import { authority, find, gitRefusal, imported, leased } from "./commit.js";
import { landingDirectory, OwnerRepository } from "./owner.js";
import {
  CandidateRepository,
  GitDenied,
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
export function ownerSettings(
  db: Journal,
  home: Homes,
  mission?: string,
): OptIn | Refusal {
  const limits = readOptIn(db, mission);
  if (typeof limits === "string") return refuse(limits);
  const problem = new Consent(home.config, db.root).problem(db, limits.digest);
  if (problem) return refuse(problem, { detail: "Review agents allow" });
  return limits.delivery ? limits : refuse("CHECKS_NOT_CONFIGURED");
}

// What the operator approved, read again on every use. An empty opt-in digest
// matches no delivery.
export function currentBindings(db: Journal, home: Homes, mission: string) {
  if (readiness(db, mission).status !== "APPROVED") return null;
  const settings = ownerSettings(db, home, mission);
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
  allowed: () => boolean,
) {
  const candidate = CandidateRepository.open(candidateRepository(directory), allowed);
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
  const settings = ownerSettings(db, home, mission);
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

  const denied = gitRefusal(db, mission);
  if (denied) return denied;
  const allowed = () => {
    if (gitRefusal(db, mission)) return false;
    const current = authority(db, { mission });
    return (
      current.permitted &&
      current.decision.project === decision.project &&
      current.decision.policyHash === decision.policyHash &&
      current.policy.hash === policy.hash
    );
  };
  const project = inspectProject(root, allowed);
  if (project.status === "BLOCKED") return project;
  if (gitRefusal(db, mission)) return refuse("POLICY_DENIED");
  const owner = new OwnerRepository(root, landingDirectory(directory), allowed);
  const branch = owner.branch();
  if (!branch) return refuse("NO_LOCAL_BRANCH");
  const rule = owner.obstacle(branch.name);
  if (rule) return refuse(rule);
  const person = owner.identity();
  if (!person) return refuse("IDENTITY_MISSING");
  const identity = { ...person, ...now() };
  if (gitRefusal(db, mission)) return refuse("POLICY_DENIED");
  const candidate = prepareCandidate({
    allowed,
    ...{ project: root, directory, diffs, message, identity },
  });
  if (gitRefusal(db, mission)) return refuse("POLICY_DENIED");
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
  const obstacle = ownerObstacle(owner, directory, candidate, allowed);
  if (obstacle) return obstacle;
  const subject: DeliverySubject = {
    mission,
    ...(reverts
      ? { kind: "REVERT", reverts: reverts.delivery, runs: [] }
      : { kind: "CHANGE", runs: candidate.runs }),
    ...{ branchDigest, base, tree, commit },
    treeDigest: treeDigest(candidateRepository(directory), commit, allowed),
    messageDigest: validation.messageDigest,
    identityDigest: digest(JSON.stringify(candidate.identity)),
    intent: String(requestOf(db.records, mission)!.fingerprint),
    optInDigest: settings.digest,
    skillsPolicyDigest: policy.hash,
    policyHash: decision.policyHash,
  };
  return { candidate, message, subject };
}

// Joins the accepted diffs of a finished mission in one exact commit, outside
// the project. The preview builds the same change and keeps nothing.
export function prepareDelivery(
  db: Journal,
  home: Homes,
  request: PrepareRequest,
  verify?: () => void,
) {
  const { mission, execute } = request;
  const name = id(request.id);
  const denied = () => gitRefusal(db, mission);
  if (denied()) return refuse("POLICY_DENIED");
  const plan = () =>
    enforce({ root: db.root, records: db.records }, "mission.plan", mission, {
      mission,
    });
  const verdict = plan();
  const validate = (subject: DeliverySubject) => {
    const binding = currentBindings(db, home, mission);
    if (!binding || binding.intent !== subject.intent)
      return refuse("REQUEST_CHANGED");
    if (binding.optInDigest !== subject.optInDigest)
      return refuse("OPT_IN_CHANGED");
    verify?.();
    db.current();
    const current = plan();
    const { decision, policy, permitted } = authority(db, { mission });
    if (denied() || !permitted) return refuse("POLICY_DENIED");
    if (
      current.project !== verdict.project ||
      decision.project !== verdict.project ||
      current.policyHash !== verdict.policyHash ||
      decision.policyHash !== subject.policyHash ||
      verdict.policyHash !== subject.policyHash ||
      policy.hash !== subject.skillsPolicyDigest
    )
      return refuse("POLICY_CHANGED");
    return null;
  };
  if (db.records.has(deliveryPath(name))) return refuse("DELIVERY_EXISTS");
  const place = execute ? name : "preview-" + randomUUID();
  const destination = deliveryDirectory(home, db.root, place);
  const build = (record: (subject: DeliverySubject) => void) => {
    if (denied()) return refuse("POLICY_DENIED");
    const occupied = () => lstatSync(destination, { throwIfNoEntry: false });
    if (occupied()) return refuse("DELIVERY_EXISTS");
    const parent = privateDirectory(dirname(destination), true);
    // Only this attempt owns the staging tree, including any partial candidates.
    const stage = mkdtempSync(join(parent, ".prepare-"));
    const directory = join(stage, place);
    try {
      const made = assemble(db, home, request, directory);
      if (denied()) return refuse("POLICY_DENIED");
      if (refused(made)) return made;
      const { candidate, message, subject } = made;
      if (execute) {
        if (occupied()) return refuse("DELIVERY_EXISTS");
        const before = validate(subject);
        if (before) return before;
        renameSync(directory, destination);
        // A failed projection can follow a durable journal commit.
        const preserved = (reason: string) =>
          refuse(reason, {
            detail:
              "Candidate preserved at " +
              JSON.stringify(destination) +
              ". Publication stopped before recording delivery " +
              name +
              ". Keep the files and review the journal, consent and policies with the operator before manual reconciliation.",
          });
        try {
          const after = validate(subject);
          if (after) return preserved(after.reason);
        } catch {
          return preserved("AUTHORIZATION_UNCONFIRMED");
        }
        record(subject);
      }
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
      if (error instanceof GitDenied) return refuse("POLICY_DENIED");
      if (!(error instanceof GitFailure)) throw error;
      return refuse("GIT_FAILED", { detail: error.message });
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
  if (!execute) return build(() => {});
  return leased(db, (lease) => {
    verify?.();
    if (denied()) return refuse("POLICY_DENIED");
    if (db.records.has(deliveryPath(name))) return refuse("DELIVERY_EXISTS");
    const current = plan();
    if (
      current.project !== verdict.project ||
      current.policyHash !== verdict.policyHash
    )
      return refuse("POLICY_CHANGED");
    if (denied()) return refuse("POLICY_DENIED");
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
  const denied = gitRefusal(db, delivered.mission);
  if (denied) return denied;
  if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
  const { mission, status, base, commit } = delivered;
  if (status !== "COMMITTED")
    return refuse("DELIVERY_NOT_COMMITTED", { detail: status });
  const reverts = { delivery: name, base, commit };
  return prepareDelivery(db, home, { ...request, mission, reverts });
}
