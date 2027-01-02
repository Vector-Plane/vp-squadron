import { randomUUID, type KeyObject } from "node:crypto";
import { check, digest, id } from "../policies/files.js";
import {
  approvalStatus,
  decide,
  audit,
  SourceDenied,
  type Approval,
} from "../governance/index.js";
import type { Journal } from "../storage/journal.js";
import type { Data } from "../domain/record.js";
import { gitAccess, inspectGit, messageFile, postCommit } from "./git.js";
import { localPolicy, resolve } from "./registry.js";

/** Only the trusted embedding host supplies these bindings. No portable inputs,
 * CLI options, project files or extension APIs can install a committer. The one
 * other path to a commit is delivery/commit.ts, where the local operator types
 * a new code for one exact commit. */
export interface TrustedCommitHost {
  readonly principals: ReadonlyMap<string, KeyObject>;
  readonly commitWithCurrentHooksAndIdentity: (request: {
    root: string;
    message: Buffer;
    stagedDigest: string;
    deadlineMs: number;
  }) => void;
}
export function authorizedCommit(
  db: Journal,
  host: TrustedCommitHost,
  taskId: string,
  file: string,
  grant: Approval,
  signature: Buffer,
) {
  const task = id(taskId),
    grantId = id(grant.id);
  const lease = db.lease(randomUUID(), 30000);
  try {
    db.current();
    const policy = localPolicy(db, { task });
    const pin = resolve(db, "commit", { task });
    const binding = { project: grant.project, policyHash: grant.policyHash };
    const expiresAt = Date.parse(grant.expiresAt);
    const permitted = gitAccess(db, "git commit-message", binding);
    const allowed = () => {
      if (!permitted()) return false;
      try {
        const current = localPolicy(
          { root: db.root, records: db.records },
          { task },
        );
        return current.hash === policy.hash && current.hash === pin.policyHash;
      } catch {
        return false;
      }
    };
    const authorize = () => {
      if (!allowed()) throw new SourceDenied("Git access changed");
    };
    check(
      pin.status === "RESOLVED" &&
        !policy.deny.has("git.commit") &&
        !policy.git.attributionConflict,
      "Commit policy conflict",
    );
    const receipt = db.records.get(
      "skills/git/plans/" + digest(task) + ".yaml",
    )?.spec;
    check(
      receipt?.status === "PREPARED" &&
        receipt.digest === pin.digest &&
        receipt.task === task,
      "A matching prepared plan is required",
    );
    const commitAuthority = () => {
      authorize();
      const d = decide(
        { root: db.root, records: db.records },
        "git.commit",
        "repository",
      );
      check(
        d.decision === "REQUIRE_APPROVAL" &&
          d.project === binding.project &&
          d.policyHash === binding.policyHash &&
          expiresAt > Date.now(),
        "No authority to issue a commit",
      );
      return d;
    };
    const checkScope = () => {
      const d = commitAuthority();
      const message = messageFile(db.root, file);
      const current: Data = inspectGit(
        db,
        "git commit-message",
        { task, file },
        policy.git,
        allowed,
      );
      check(
        current.status === "PREPARED" &&
          current.messageDigest === digest(message) &&
          current.messageDigest === receipt.messageDigest &&
          current.stagedDigest === receipt.stagedDigest &&
          current.treeDigest === receipt.treeDigest &&
          current.policyDigest === receipt.policyDigest &&
          resolve(db, "commit", { task }).digest === receipt.digest,
        "Stale permission request",
      );
      return { message, current, d };
    };
    const { current, d } = checkScope();
    const payloadHash = digest(
      JSON.stringify([
        task,
        pin.digest,
        current.stagedDigest,
        current.messageDigest,
        digest(db.root),
      ]),
    );
    const expected: Approval = {
      ...grant,
      id: grantId,
      action: "git.commit",
      project: d.project,
      resourceHash: d.resourceHash,
      purpose: "reviewed-commit",
      environment: "local",
      payloadHash,
      policyHash: d.policyHash,
      singleUse: true,
    };
    check(
      approvalStatus(db, grant, expected, signature, host.principals) ===
        "AUTHENTICATED",
      "Trusted single-use authorization unavailable",
    );
    const record = (status: string, result?: Data) =>
      db.change(
        "governance/approvals/" + grantId + ".yaml",
        "Approval",
        "approval-" + digest(grantId),
        {
          grantId,
          status,
          policyHash: d.policyHash,
          decision: d.id,
          action: d.action,
          payloadHash,
          task,
          result,
        },
        "COMMIT_" + status,
      );
    commitAuthority();
    db.commit([audit(db, d), record("RESERVED")], lease);
    const final = checkScope();
    db.heartbeat(lease);
    commitAuthority();
    // Deliberately leave RESERVED on host interruption. Never retry an unknown effect.
    host.commitWithCurrentHooksAndIdentity({
      root: db.root,
      message: final.message,
      stagedDigest: current.stagedDigest,
      deadlineMs: Date.now() + 15000,
    });
    let result: ReturnType<typeof postCommit>;
    try {
      result = postCommit(
        db.root,
        current.messageDigest,
        current.head,
        policy.git,
        current.treeDigest,
        allowed,
      );
      authorize();
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      return {
        status: "RESERVED",
        effect: "UNKNOWN",
        reason:
          "Git access changed after host dispatch. Reconcile the reserved approval.",
      };
    }
    db.commit([record(result.status, result)], lease);
    if (!allowed())
      return { status: result.status, sequence: db.seq, withheld: true };
    return result;
  } finally {
    db.release(lease);
  }
}
