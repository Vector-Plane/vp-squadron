import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
} from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { scopeState, started } from "../adapters/runner/sandbox.js";
import {
  typedInTerminal,
  Unconfirmed,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import { importedThrough } from "../domain/continuity.js";
import {
  advance,
  confirmationCode,
  deliveries,
  deliveryPath,
  grantPath,
  unsettled,
  type Delivery,
  type DeliverySubject,
} from "../domain/delivery.js";
import type { Data } from "../domain/record.js";
import { audit, decide, readsGit } from "../governance/index.js";
import { digest, id } from "../policies/files.js";
import { validateMessage } from "../skills/git.js";
import { localPolicy } from "../skills/registry.js";
import type { Change, Journal } from "../storage/journal.js";
import {
  candidateRepository,
  inspectProject,
  refuse,
  type Refusal,
} from "./candidate.js";
import { CheckCopy, remove } from "./check-copy.js";
import { landingDirectory, OwnerRepository, type FileStatus } from "./owner.js";
import {
  CandidateRepository,
  GitDenied,
  GitFailure,
  GitInterrupted,
} from "./repository.js";

type Bindings = Pick<DeliverySubject, "intent" | "optInDigest">;
export interface CommitRequest {
  id: string;
  // Of the prepared delivery.
  directory: string;
  // Everything the operator has to see, read again when it is called.
  screen: () => Screen | Refusal;
  confirmation?: Confirmation;
  // Read again when it is called. Null when the request is not approved now.
  current: () => Bindings | null;
}
export type CommitResult =
  | Refusal
  | { status: "COMMITTED"; commit: string; recovered: boolean }
  | { status: "STALE"; reason: string }
  | { status: "NEEDS_DECISION"; reason: string; files: FileStatus[] };
export interface Reconciliation {
  status: "PREVIEW";
  // COMMITTED: only the record is missing. RESUMABLE: the same commit can still
  // be finished. UNDECIDED: something else is in the way.
  observed: "COMMITTED" | "RESUMABLE" | "UNDECIDED";
  reason: string | null;
  files: FileStatus[];
}

const leaseMs = 30000;
const lockWaitMs = 10000;

// A reserved grant survives a loss of visibility. Only a later observation
// may establish what reached the owner.
const pending = (reason = "GIT_READ_DENIED"): CommitResult => ({
  status: "NEEDS_DECISION",
  reason,
  files: [],
});

// The prepared files. They are MISSING when they are lost, damaged or made for
// another path of the project, and UNREADABLE when nothing can be said now. What
// the owner already has never depends on them.
function prepared(
  directory: string,
  { base, commit }: Delivery,
  allowed: () => boolean,
) {
  const path = candidateRepository(directory);
  try {
    accessSync(join(path, ".git/objects"), constants.R_OK | constants.X_OK);
    const candidate = CandidateRepository.open(path, allowed);
    return { candidate, files: candidate.touchedFiles(base, commit) };
  } catch (error) {
    if (error instanceof GitDenied) throw error;
    if (error instanceof GitInterrupted) return "UNREADABLE";
    if (error instanceof GitFailure) return "MISSING";
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? "MISSING" : "UNREADABLE";
  }
}

// One delivery on its way into the branch of the owner.
class Landing {
  #applying = false;
  readonly owner: OwnerRepository;
  // Null when the prepared files cannot be used. The reason says why.
  readonly source: Exclude<ReturnType<typeof prepared>, string> | null;
  readonly unusable: "ARTIFACT_MISSING" | "ARTIFACT_UNREADABLE";
  constructor(
    readonly db: Journal,
    readonly name: string,
    directory: string,
    public delivery: Delivery,
    readonly lease?: ReturnType<Journal["lease"]>,
  ) {
    const allowed = () =>
      this.#applying
        ? canLand(db, this.delivery)
        : !gitRefusal(db, this.delivery.mission);
    this.owner = new OwnerRepository(db.root, landingDirectory(directory), allowed);
    const found = prepared(directory, delivery, allowed);
    this.source = typeof found === "string" ? null : found;
    this.unusable =
      found === "UNREADABLE" ? "ARTIFACT_UNREADABLE" : "ARTIFACT_MISSING";
  }

  #record(next: Delivery, grant: string, result: Data, before: Change[] = []) {
    const { db, name } = this;
    const prior = db.records.get(grantPath(name))?.spec;
    // Only a typed code reserves. A grant of an earlier build has no such field.
    const typed =
      next.status === "COMMITTING" || prior?.confirmation
        ? typedInTerminal
        : {};
    const { mission, commit, policyHash } = next;
    const approval = {
      grantId: "delivery-" + name,
      delivery: name,
      status: grant,
      action: "git.commit",
      mission,
      commit,
      payloadHash: next.confirm,
      policyHash,
      singleUse: true,
      principal: "local-operator",
      basis: "LOCAL_CONFIRMATION",
      ...typed,
      independent: false,
      result,
    };
    const changes = [
      ...before,
      db.change(
        grantPath(name),
        "Approval",
        "approval-" + digest("delivery-" + name),
        approval,
        "COMMIT_" + grant,
      ),
      db.change(
        deliveryPath(name),
        "Operation",
        "delivery-" + name,
        next,
        "DELIVERY_" + next.status,
      ),
    ];
    db.commit(changes, this.lease);
    this.delivery = next;
  }
  // Written before the first change to the repository.
  reserve(decision: Change) {
    const runner = { pid: process.pid, start: started(process.pid) ?? "" };
    const fence = this.lease!.fence;
    const next = advance(this.delivery, "COMMITTING", { runner, fence });
    this.#record(next, "RESERVED", { reason: null }, [decision]);
  }
  committed(recovered: boolean): CommitResult {
    const { commit } = this.delivery;
    const fence = this.lease!.fence;
    const next = advance(this.delivery, "COMMITTED", { fence });
    this.#record(next, "OBSERVED", { commit, recovered });
    return { status: "COMMITTED", commit, recovered };
  }
  undecided(reason: string): CommitResult {
    if (gitRefusal(this.db, this.delivery.mission)) return pending();
    let files: FileStatus[];
    try {
      files = this.report();
    } catch (error) {
      if (error instanceof GitDenied) return pending();
      throw error;
    }
    if (gitRefusal(this.db, this.delivery.mission)) return pending();
    if (this.delivery.status === "COMMITTING") {
      const fence = this.lease!.fence;
      const next = advance(this.delivery, "NEEDS_DECISION", { fence });
      this.#record(next, "RESERVED", { reason });
    }
    return { status: "NEEDS_DECISION", reason, files };
  }
  abandoned(): { status: "DISCARDED" } {
    const fence = this.lease!.fence;
    const next = advance(this.delivery, "DISCARDED", { fence });
    this.#record(next, "BLOCKED", { reason: "ABANDONED_BY_OPERATOR" });
    return { status: "DISCARDED" };
  }
  // Hashing a file can run a filter of the project, so it needs a project that
  // passed inspection.
  private fileStates() {
    return this.owner.states(this.source?.files ?? []);
  }
  // For the operator. Empty when the repository cannot be read safely now. A
  // failure here must not hide what the record already says.
  report(): FileStatus[] {
    const allowed = () => !gitRefusal(this.db, this.delivery.mission);
    if (!allowed()) throw new GitDenied();
    const project = inspectProject(this.db.root, allowed);
    if (project.status === "BLOCKED") {
      if (project.reason === "POLICY_DENIED" || !allowed()) throw new GitDenied();
      return [];
    }
    try {
      return this.fileStates();
    } catch (error) {
      if (!(error instanceof GitFailure)) throw error;
      return [];
    }
  }

  landed() {
    return this.owner.contains(this.delivery.commit);
  }
  // Every reason not to touch the repository now. After an interruption, files
  // that this same delivery wrote are not in the way.
  obstacle(resuming: boolean): { reason: string; stale: boolean } | null {
    if (!this.source) return { reason: this.unusable, stale: false };
    const { base, branchDigest } = this.delivery;
    const project = inspectProject(this.db.root, () => !gitRefusal(this.db, this.delivery.mission));
    if (project.status === "BLOCKED")
      return { reason: project.reason, stale: false };
    const branch = this.owner.branch();
    if (!branch || digest(branch.name) !== branchDigest)
      return { reason: "BRANCH_CHANGED", stale: true };
    if (branch.commit !== base) return { reason: "BASE_MOVED", stale: true };
    const rule = this.owner.obstacle(branch.name);
    if (rule) return { reason: rule, stale: false };
    const clear = ({ disk, index }: FileStatus) =>
      (disk === "BASE" && index === "BASE") ||
      (resuming &&
        (disk === "CANDIDATE" || (disk === "MISSING" && index === "BASE")) &&
        index !== "OTHER");
    return this.fileStates().every(clear)
      ? null
      : { reason: "OWNER_CHANGES", stale: false };
  }

  // Each step can repeat. The result is always the same commit.
  finish(resuming: boolean): CommitResult {
    this.#applying = true;
    const { base, commit, branchDigest } = this.delivery;
    const { db, owner, source } = this;
    const unresolved = () =>
      pending(
        gitRefusal(db, this.delivery.mission)
          ? "GIT_READ_DENIED"
          : "AUTHORIZATION_UNCONFIRMED",
      );
    const denied = () => {
      db.heartbeat(this.lease!);
      return !canLand(db, this.delivery);
    };
    if (denied()) return unresolved();
    if (!source) return this.undecided(this.unusable);
    const { candidate, files } = source;
    try {
      const pack = candidate.pack(base, commit);
      if (denied()) return unresolved();
      owner.receive(pack);
      if (denied()) return unresolved();
      const obstacle = this.obstacle(resuming);
      if (denied()) return unresolved();
      if (obstacle) return this.undecided(obstacle.reason);
      if (!owner.land(base, commit, files))
        return this.undecided(
          owner.locked() ? "INDEX_LOCKED" : "OWNER_CHANGES",
        );
      if (denied()) return unresolved();
      // Read as the owner reads it, before the branch says that all is done.
      if (this.fileStates().some(({ index }) => index !== "CANDIDATE"))
        return this.undecided("INDEX_NOT_OBSERVED");
      const branch = owner.branch();
      if (!branch || digest(branch.name) !== branchDigest)
        return this.undecided("BRANCH_CHANGED");
      if (denied()) return unresolved();
      if (!owner.advance(branch.name, base, commit) && !this.landed())
        return this.undecided(
          owner.branch()?.commit === base ? "BRANCH_LOCKED" : "BASE_MOVED",
        );
      if (denied()) return unresolved();
      if (!this.landed()) return this.undecided("COMMIT_NOT_OBSERVED");
    } catch (error) {
      if (error instanceof GitDenied || !canLand(db, this.delivery))
        return unresolved();
      if (error instanceof GitFailure) return this.undecided("GIT_FAILED");
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Delivery ${this.name} has started and is not finished. Run delivery reconcile --id ${this.name}. Cause: ${detail}`,
        { cause: error },
      );
    }
    return denied() ? unresolved() : this.committed(resuming);
  }
}

export function find(db: Journal, name: string): Delivery | null {
  const record = db.records.get(deliveryPath(name));
  return record?.kind === "Operation" ? (record.spec as Delivery) : null;
}
// The source of an imported copy can have made this commit already.
export function imported(db: Journal, name: string) {
  const path = deliveryPath(name);
  const last = db.events.findLast((e) => e.spec.path === path);
  return !!last && last.spec.sequence <= importedThrough(db.events);
}
// Why the approval of this delivery can no longer be given, or null.
export function grantRefusal(db: Journal, name: string) {
  const grant = db.records.get(grantPath(name))?.spec;
  if (!grant) return null;
  return grant.status === "REVOKED" ? "APPROVAL_REVOKED" : "GRANT_SPENT";
}
export const projectOf = (db: Journal) =>
  String(db.records.get("manifest.yaml")?.spec.project);

export const gitRefusal = (db: Journal, mission: string) =>
  readsGit(db, mission)
    ? null
    : refuse("POLICY_DENIED", { detail: "The policy denies git.read" });

// A policy can forbid the commit. It can never replace the typed code.
export function authority(db: Journal, { mission }: { mission: string }) {
  const view = { root: db.root, records: db.records };
  const decision = decide(view, "git.commit", "repository", { mission });
  const policy = localPolicy(db, { mission });
  const permitted =
    decision.decision === "REQUIRE_APPROVAL" &&
    !policy.deny.has("git.commit") &&
    !policy.git.attributionConflict;
  return { decision, policy, permitted };
}

// The reservation consumes the typed grant. Its original binding remains
// authoritative throughout landing and recovery.
function canLand(db: Journal, delivery: Delivery) {
  try {
    db.current();
    const { decision, policy, permitted } = authority(db, delivery);
    return (
      permitted &&
      decision.policyHash === delivery.policyHash &&
      policy.hash === delivery.skillsPolicyDigest &&
      delivery.confirm === confirmationCode(decision.project, delivery) &&
      !gitRefusal(db, delivery.mission)
    );
  } catch {
    return false;
  }
}

// Compares the record with the commit and with the settings of this moment.
function changedBinding(
  { db, delivery }: Landing,
  candidate: CandidateRepository,
  request: Pick<CommitRequest, "current">,
) {
  const { base, commit } = delivery;
  const { decision, policy } = authority(db, delivery);
  if (
    candidate.parent(commit) !== base ||
    candidate.tree(commit) !== delivery.tree
  )
    return "CANDIDATE_CHANGED";
  const message = validateMessage(candidate.message(commit), policy.git);
  if (
    message.status !== "VALID" ||
    message.messageDigest !== delivery.messageDigest
  )
    return "MESSAGE_REFUSED";
  if (
    decision.policyHash !== delivery.policyHash ||
    policy.hash !== delivery.skillsPolicyDigest
  )
    return "POLICY_CHANGED";
  const current = request.current();
  if (!current || current.intent !== delivery.intent) return "REQUEST_CHANGED";
  return current.optInDigest === delivery.optInDigest ? null : "OPT_IN_CHANGED";
}

function begin(
  db: Journal,
  request: CommitRequest,
  lease: ReturnType<Journal["lease"]>,
): CommitResult | Unconfirmed {
  const delivery = find(db, request.id);
  if (!delivery) return refuse("DELIVERY_MISSING");
  const denied = () => gitRefusal(db, delivery.mission);
  if (denied()) return refuse("POLICY_DENIED");
  if (delivery.status !== "READY")
    return refuse("DELIVERY_NOT_READY", { detail: String(delivery.status) });
  if (imported(db, request.id)) return refuse("IMPORTED_DELIVERY");
  const spent = grantRefusal(db, request.id);
  if (spent) return refuse(spent);
  if (deliveries(db.records).some((d) => unsettled(d.delivery)))
    return refuse("OTHER_DELIVERY_OPEN");
  if (delivery.confirm !== confirmationCode(projectOf(db), delivery))
    return refuse("CONFIRMATION_MISMATCH");
  const screen = request.screen();
  if ("status" in screen) return screen;
  db.heartbeat(lease);
  const { decision, permitted } = authority(db, delivery);
  if (!permitted || denied()) return refuse("POLICY_DENIED");
  const { id: name, directory } = request;
  const landing = new Landing(db, name, directory, delivery, lease);
  if (denied()) return refuse("POLICY_DENIED");
  if (!landing.source) return refuse(landing.unusable);
  const changed = changedBinding(landing, landing.source.candidate, request);
  if (denied()) return refuse("POLICY_DENIED");
  const obstacle = changed
    ? { reason: changed, stale: true }
    : landing.obstacle(false);
  if (denied()) return refuse("POLICY_DENIED");
  if (!obstacle) {
    const open = unconfirmed(screen, request.confirmation);
    if (open) return open;
    if (!canLand(db, delivery)) return refuse("POLICY_DENIED");
    landing.reserve(audit(db, decision));
    return landing.finish(false);
  }
  if (!obstacle.stale)
    return refuse(obstacle.reason, {
      paths: landing
        .report()
        .filter((f) => f.disk !== "BASE" || f.index !== "BASE")
        .map((f) => f.path),
    });
  if (!canLand(db, delivery)) return refuse("POLICY_CHANGED");
  const next = advance(delivery, "STALE", { fence: lease.fence });
  const path = deliveryPath(request.id);
  const key = "delivery-" + request.id;
  db.commit([db.change(path, "Operation", key, next, "DELIVERY_STALE")], lease);
  return { status: "STALE", reason: obstacle.reason };
}

export function leased<T>(
  db: Journal,
  work: (lease: ReturnType<Journal["lease"]>) => T,
) {
  const lease = db.lease(randomUUID(), leaseMs);
  try {
    db.refreshIfStale();
    return work(lease);
  } finally {
    db.release(lease);
  }
}

// Puts the prepared commit in the current branch of the owner. The typed code
// is the authorization of the operator. It is not an independent approval.
export function commitDelivery(
  db: Journal,
  request: CommitRequest,
): CommitResult | Unconfirmed {
  id(request.id);
  // Without a code there is no lease and no record, only the screen.
  if (!request.confirmation) {
    const delivery = find(db, request.id);
    if (delivery && gitRefusal(db, delivery.mission))
      return refuse("POLICY_DENIED");
    const screen = request.screen();
    return "status" in screen ? screen : new Unconfirmed(screen);
  }
  try {
    return leased(db, (lease) => begin(db, request, lease));
  } catch (error) {
    // Only before the reservation. Later failures are recorded.
    if (error instanceof GitDenied) return refuse("POLICY_DENIED");
    if (!(error instanceof GitFailure)) throw error;
    return refuse("GIT_FAILED", { detail: error.message });
  }
}

function observe(
  landing: Landing,
  request: Pick<CommitRequest, "current">,
): Reconciliation {
  const files = landing.report();
  const result = (
    observed: Reconciliation["observed"],
    reason: string | null,
  ): Reconciliation => ({ status: "PREVIEW", observed, reason, files });
  if (gitRefusal(landing.db, landing.delivery.mission))
    return result("UNDECIDED", "POLICY_DENIED");
  if (landing.landed()) return result("COMMITTED", null);
  // Git may still be running. The lock is never removed here.
  if (landing.owner.locked()) return result("UNDECIDED", "INDEX_LOCKED");
  if (!authority(landing.db, landing.delivery).permitted)
    return result("UNDECIDED", "POLICY_DENIED");
  if (!landing.source) return result("UNDECIDED", landing.unusable);
  // The typed code covered these. Another request or policy needs a new one.
  const changed = changedBinding(landing, landing.source.candidate, request);
  if (changed) return result("UNDECIDED", changed);
  if (gitRefusal(landing.db, landing.delivery.mission))
    return result("UNDECIDED", "POLICY_DENIED");
  const obstacle = landing.obstacle(true);
  return obstacle
    ? result("UNDECIDED", obstacle.reason)
    : result("RESUMABLE", null);
}

function open(
  db: Journal,
  { id: name, directory }: { id: string; directory: string },
  lease?: ReturnType<Journal["lease"]>,
): Landing | Refusal {
  const delivery = find(db, id(name));
  if (!delivery) return refuse("DELIVERY_MISSING");
  if (!unsettled(delivery))
    return refuse("NOTHING_TO_RECONCILE", { detail: delivery.status });
  const denied = gitRefusal(db, delivery.mission);
  if (denied) return denied;
  if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
  const { runner, confirm } = delivery;
  if (runner && runner.pid !== process.pid)
    if (started(runner.pid) === runner.start)
      return refuse("COMMIT_STILL_RUNNING");
  const grant = db.records.get(grantPath(name))?.spec;
  if (
    grant?.status !== "RESERVED" ||
    grant.payloadHash !== confirm ||
    confirm !== confirmationCode(projectOf(db), delivery)
  )
    return refuse("GRANT_INCONSISTENT");
  return new Landing(db, name, directory, delivery, lease);
}

// Decides from what the repository shows, never from what the record hoped.
// It continues the same grant because the effect is the same commit.
export async function reconcileDelivery(
  db: Journal,
  request: Pick<CommitRequest, "id" | "directory" | "current"> & {
    execute: boolean;
  },
): Promise<CommitResult | Reconciliation> {
  try {
    return await reconcile(db, request);
  } catch (error) {
    if (error instanceof GitDenied) return pending();
    throw error;
  }
}

async function reconcile(
  db: Journal,
  request: Pick<CommitRequest, "id" | "directory" | "current"> & {
    execute: boolean;
  },
): Promise<CommitResult | Reconciliation> {
  const preview = open(db, request);
  if (!(preview instanceof Landing))
    return preview.reason === "POLICY_DENIED" ? pending() : preview;
  const denied = () => gitRefusal(db, preview.delivery.mission);
  for (
    let i = 0;
    i < lockWaitMs / 500 && !denied() && preview.owner.locked();
    i++
  )
    await wait(500);
  if (denied()) return pending();
  const first = observe(preview, request);
  await wait(200);
  if (denied()) return pending();
  const settled =
    JSON.stringify(first) === JSON.stringify(observe(preview, request));
  if (denied()) return pending();
  if (!request.execute || !settled)
    return settled
      ? first
      : { ...first, observed: "UNDECIDED", reason: "REPOSITORY_CHANGING" };
  return leased(db, (lease) => {
    const landing = open(db, request, lease);
    if (!(landing instanceof Landing))
      return landing.reason === "POLICY_DENIED" ? pending() : landing;
    const { observed, reason } = observe(landing, request);
    if (gitRefusal(db, landing.delivery.mission)) return pending();
    if (observed === "COMMITTED") return landing.committed(true);
    if (reason === "POLICY_DENIED" || reason === "POLICY_CHANGED")
      return pending("AUTHORIZATION_UNCONFIRMED");
    // The next attempt can still find the files, so nothing is recorded.
    if (reason === "ARTIFACT_UNREADABLE") return refuse(reason);
    return observed === "RESUMABLE"
      ? landing.finish(true)
      : landing.undecided(reason!);
  });
}

// Closes a delivery that the operator will not finish. It changes no file, and
// it refuses when any reference already has the commit.
export function abandonDelivery(
  db: Journal,
  request: { id: string; directory: string },
): Refusal | { status: "DISCARDED" } {
  try {
    return leased(db, (lease) => {
      const landing = open(db, request, lease);
      if (!(landing instanceof Landing)) return landing;
      if (landing.delivery.status !== "NEEDS_DECISION")
        return refuse("RECONCILE_FIRST");
      if (landing.owner.locked()) return refuse("INDEX_LOCKED");
      if (landing.landed()) return refuse("ALREADY_COMMITTED");
      if (gitRefusal(db, landing.delivery.mission)) return refuse("POLICY_DENIED");
      return !landing.source && landing.unusable === "ARTIFACT_UNREADABLE"
        ? refuse(landing.unusable)
        : landing.abandoned();
    });
  } catch (error) {
    if (error instanceof GitDenied) return refuse("POLICY_DENIED");
    throw error;
  }
}

const closed = new Set(["COMMITTED", "STALE", "CHECKS_FAILED", "DISCARDED"]);
// Deletes the private files of a delivery that has ended. The record stays.
export function removeArtifacts(
  db: Journal,
  { id: name, directory }: { id: string; directory: string },
): Refusal | { status: "REMOVED" } {
  return leased(db, () => {
    const delivery = find(db, id(name));
    if (!delivery) return refuse("DELIVERY_MISSING");
    const denied = gitRefusal(db, delivery.mission);
    if (denied) return denied;
    if (!closed.has(delivery.status))
      return refuse("DELIVERY_OPEN", { detail: delivery.status });
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return refuse("ARTIFACT_MISSING");
    if (
      basename(directory) !== name ||
      !stat.isDirectory() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077
    )
      return refuse("ARTIFACT_UNSAFE");
    const copies = join(directory, "checks");
    const running = existsSync(copies)
      ? readdirSync(copies).map((n) => CheckCopy.workspace(join(copies, n)))
      : [];
    if (running.some((path) => scopeState(path) !== "ENDED"))
      return refuse("CHECK_STILL_RUNNING");
    remove(directory);
    return existsSync(directory)
      ? refuse("ARTIFACT_NOT_REMOVED")
      : { status: "REMOVED" };
  });
}
