import { find, grantRefusal, imported, leased } from "../delivery/commit.js";
import { deliveries } from "../domain/delivery.js";
import type { Data } from "../domain/record.js";
import { audit, enforce } from "../governance/index.js";
import { commit } from "../intelligence/registry.js";
import { id } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";

export interface RevokeOptions {
  execute: boolean;
  // The grant belongs to a trusted external host, so the journal cannot know it.
  external: boolean;
}

const prefix = "delivery-";
const approvalPath = (grantId: string) =>
  "governance/approvals/" + grantId + ".yaml";
const shown = 5;
const refused = (reason: string, detail: string, more: Data = {}) => ({
  ...{ status: "BLOCKED", reason, detail: "Nothing was revoked. " + detail },
  ...more,
});

// The approvals that a revocation can still stop. Names that differ from the
// given one only in case or separators come first.
function revocable(db: Journal, grantId: string) {
  const plain = (text: string) => text.toLowerCase().replace(/[_.-]/g, "");
  const wanted = plain(grantId);
  const near = (name: string) =>
    [plain(name), plain(prefix + name)].includes(wanted) ||
    (plain(name).length > 1 && wanted.endsWith(plain(name)));
  const open = deliveries(db.records)
    .filter(
      ({ id: name, delivery }) =>
        ["PREPARED", "CHECKING", "READY"].includes(delivery.status) &&
        !grantRefusal(db, name) &&
        !imported(db, name),
    )
    .map(({ id: name }) => name);
  const sorted = [...open.filter(near), ...open.filter((n) => !near(n))];
  return {
    revocable: sorted.slice(0, shown).map((name) => prefix + name),
    revocableTotal: open.length,
  };
}

// The approval of an existing delivery wins over a delivery that is itself
// named delivery-NAME. The answer always names the one that it is about.
function named(db: Journal, grantId: string) {
  if (!grantId.startsWith(prefix)) return null;
  const name = grantId.slice(prefix.length);
  return name && find(db, name) ? name : null;
}

function revoke(
  db: Journal,
  grantId: string,
  external: boolean,
  write?: (record: Data, decision: ReturnType<typeof enforce>) => void,
) {
  const decision = enforce(db, "approval.revoke", grantId);
  const { policyHash, at } = decision;
  const known = db.records.get(approvalPath(grantId))?.spec;
  const delivery = named(db, grantId);
  if (known?.status === "RESERVED")
    return refused("APPROVAL_IN_USE", "The commit has started. Reconcile it.");
  if (known && known.status !== "REVOKED")
    return refused("APPROVAL_SPENT", "The approval is " + known.status + ".");
  const receipt = { grantId, status: "REVOKED", policyHash, at };
  if (delivery) {
    const twin = find(db, grantId) && {
      note: `Delivery ${grantId} is another one and is not affected. Its approval is ${prefix + grantId}`,
    };
    const answer = { ...(known ?? receipt), delivery, ...twin };
    if (known) return { ...answer, alreadyRevoked: true };
    write?.(receipt, decision);
    return write ? answer : { ...answer, status: "PREVIEW" };
  }
  if (find(db, grantId))
    return refused(
      "DELIVERY_NAME",
      `The approval of this delivery is ${prefix + grantId}.`,
    );
  if (!external || grantId.startsWith(prefix))
    return refused(
      "APPROVAL_UNKNOWN",
      "No approval has this ID.",
      revocable(db, grantId),
    );
  if (!known) write?.(receipt, decision);
  return {
    ...{ grantId, status: write || known ? "RECORDED" : "PREVIEW" },
    receipt: "EXTERNAL_DENY",
    existingApproval: "NOT_FOUND",
    detail:
      "No existing approval has this ID, so none was revoked. The receipt refuses a later grant of a trusted external host with this exact ID. It does not affect any delivery",
    ...(known && { alreadyRecorded: true }),
  };
}

// The error is about something else than the decision, which may be durable.
class RevocationUnknown extends Error {}
// What a failed command says. The cause is already safe to show.
export const unrevoked = (error: unknown, cause: string) =>
  error instanceof RevocationUnknown
    ? error
    : Error(
        "Nothing was revoked. This command changed no approval, so one that was valid still holds. Repeat the command. Cause: " +
          cause.slice(0, 300),
      );

// The commit of a delivery holds the same lease from its last checks to its
// receipt. A revocation is therefore recorded before all of it, or refused.
export function revokeApproval(
  db: Journal,
  name: string,
  { execute, external }: RevokeOptions,
) {
  const grantId = id(name);
  if (!execute) return revoke(db, grantId, external);
  let written: Data | undefined;
  try {
    return leased(db, (lease) =>
      revoke(db, grantId, external, (record, decision) => {
        written = record;
        const path = approvalPath(grantId);
        const change = db.change(path, "Approval", "grant-" + grantId, record);
        commit(db, [audit(db, decision), change], lease);
      }),
    );
  } catch (error) {
    if (!written) throw error;
    return settled(db, grantId, error);
  }
}

// The journal commits before it writes the project files, so an error can also
// come from a revocation that is already durable.
function settled(db: Journal, grantId: string, error: unknown) {
  let known: Data | undefined;
  try {
    db.follow();
    known = db.records.get(approvalPath(grantId))?.spec;
  } catch {
    throw new RevocationUnknown(
      "The journal does not say yet whether this revocation was recorded. Read approval status before you confirm a commit",
    );
  }
  if (known?.status !== "REVOKED") throw error;
  const delivery = named(db, grantId);
  return {
    ...{ grantId, status: delivery ? "REVOKED" : "RECORDED" },
    ...(delivery && { delivery }),
    detail:
      "This is in the journal, but its project files are not complete. Use runbook reconcile",
  };
}
