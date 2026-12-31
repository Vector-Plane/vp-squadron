import type { About, Fact } from "../domain/distillation.js";
import { commandPhase } from "../domain/continuity.js";
import {
  grantPath,
  revertsOf,
  unsettled,
  type Delivery,
  type DeliveryStatus,
} from "../domain/delivery.js";
import { formed, itemName } from "../domain/names.js";
import type { Entry } from "../domain/record.js";
import { acknowledgement, failures } from "../recovery/inspect.js";
import {
  began,
  nameIn,
  oneOf,
  specOf,
  type Context,
  type Draft,
  type Family,
} from "./family.js";

const known: Record<DeliveryStatus, string> = {
  PREPARED: "DELIVERY_WAITS",
  CHECKING: "DELIVERY_CHECKING",
  CHECKS_FAILED: "CHECK_FAILED",
  READY: "DELIVERY_WAITS",
  COMMITTING: "DELIVERY_UNCERTAIN",
  NEEDS_DECISION: "DELIVERY_UNCERTAIN",
  COMMITTED: "COMMITTED",
  STALE: "DELIVERY_STALE",
  DISCARDED: "DELIVERY_DISCARDED",
};
const statuses = Object.keys(known);
const verdicts = [
  "DEADLINE",
  "OUTPUT_LIMIT",
  "NONZERO_EXIT",
  "CHECK_CHANGED_FILES",
];

function failedChecks(delivery: Delivery, about: About, source: Entry) {
  const failed = delivery.checks.filter((c) => c.status !== "PASSED");
  return failed.map(({ id, reason, exit }, i): Draft => ({
    code: "CHECK_FAILED",
    about: { ...about, check: itemName(id, i) },
    facts: { reason: oneOf(verdicts, reason), exit },
    source,
  }));
}

export const delivery: Family = {
  id: "delivery",
  kind: "Operation",
  path: "operations/deliveries/{item}.yaml",
  lines: {
    DELIVERY_UNCERTAIN: ["uncertain", true],
    DELIVERY_CHECKING: ["open", false],
    DELIVERY_WAITS: ["open", true],
    CHECK_FAILED: ["failures", false],
    DELIVERY_STALE: ["failures", false],
    COMMITTED: ["results", false],
    REVERTED: ["results", false],
    DELIVERY_DISCARDED: ["decisions", false],
  },
  // A delivery that ended never changes again, so its last version is enough.
  read(versions, { history }) {
    const source = versions.at(-1)!;
    const spec = specOf(source) as Delivery;
    const name = nameIn(source);
    const about: About = { delivery: name };
    const unknown = versions.filter(
      (e) => !statuses.includes(specOf(e).status),
    );
    const failed =
      spec.status === "CHECKS_FAILED" ? failedChecks(spec, about, source) : [];
    if (failed.length) return { drafts: failed, unknown };

    const revert = spec.kind === "REVERT";
    const facts: Record<string, Fact> = {
      kind: oneOf(["CHANGE", "REVERT"], spec.kind),
    };
    if (revert) facts.reverts = formed(spec.reverts, "name");
    if (spec.status === "COMMITTED") {
      facts.commit = formed(spec.commit, "revision");
      facts.base = formed(spec.base, "revision");
      facts.revertedBy = revertsOf(history.records, name).join(", ") || null;
    } else facts.status = oneOf(statuses, spec.status);
    // It stops the commit without changing the delivery.
    const grant = history.records.get(grantPath(name))?.spec;
    if (grant?.status === "REVOKED") facts.approval = "REVOKED";
    const code = unsettled(spec) ? "DELIVERY_UNCERTAIN" : known[spec.status];
    return {
      drafts: [
        {
          code: code === "COMMITTED" && revert ? "REVERTED" : code,
          about,
          facts,
          source,
          origin: began(versions, (s) => s.status === spec.status),
        },
      ],
      unknown,
    };
  },
};

const receipts: Record<string, { code: string; observed?: boolean }> = {
  RESERVED: { code: "COMMIT_CONFIRMED", observed: false },
  OBSERVED: { code: "COMMIT_CONFIRMED", observed: true },
  BLOCKED: { code: "COMMIT_ABANDONED" },
  REVOKED: { code: "APPROVAL_REVOKED" },
};
// The confirmation of the operator and whether Git showed the commit after it,
// or the approval that the operator took back before any commit.
export const commit: Family = {
  id: "commit",
  kind: "Approval",
  path: "governance/approvals/delivery-{item}.yaml",
  lines: {
    COMMIT_CONFIRMED: ["decisions", false],
    COMMIT_ABANDONED: ["decisions", false],
    APPROVAL_REVOKED: ["decisions", false],
  },
  read(versions) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    const receipt = Object.hasOwn(receipts, spec.status)
      ? receipts[spec.status]
      : undefined;
    if (!receipt) return { drafts: [], unknown: [source] };
    const { code, observed } = receipt;
    return {
      drafts: [
        {
          code,
          about: { delivery: nameIn(source).slice("delivery-".length) },
          facts: {
            // A revocation names no commit.
            ...(spec.commit ? { commit: formed(spec.commit, "revision") } : {}),
            ...(observed === undefined ? {} : { observed }),
          },
          source,
          origin: versions[0],
        },
      ],
    };
  },
};

const requests = [
  "plan",
  "run",
  "resume",
  "pause",
  "submit",
  "acknowledge",
  "handoff",
  "refresh",
];
const open = ["PENDING", "REVIEW_REQUIRED", "PAUSE_REQUESTED"];

// Only the mark of the failure that blocks the mission now, made in this copy.
function seenFailure(source: Entry, { history, mission }: Context) {
  const failure = failures(history.events).current(mission);
  return failure?.seen && nameIn(source) === acknowledgement(failure.digest)
    ? failure.seen
    : null;
}

export const command: Family = {
  id: "command",
  kind: "HostRecord",
  path: "operations/center/{item}.yaml",
  lines: {
    COMMAND_OPEN: ["uncertain", true],
    COMMAND_CLOSED_UNKNOWN: ["decisions", false],
    FAILURE_SEEN: ["decisions", false],
  },
  read(versions, context) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    const about: About = { command: nameIn(source) };
    const action = oneOf(requests, spec.action);
    const phase = commandPhase(spec);
    if (phase !== "SETTLED")
      return {
        drafts: [
          {
            code: "COMMAND_OPEN",
            about,
            facts: { action, status: oneOf(open, spec.status) },
            source,
            origin: began(versions, (s) => commandPhase(s) === phase),
          },
        ],
        unknown: phase === "UNKNOWN" ? [source] : [],
      };
    if (spec.settlement?.sourceOutcome === "UNKNOWN")
      return {
        drafts: [
          { code: "COMMAND_CLOSED_UNKNOWN", about, facts: { action }, source },
        ],
      };
    const seen =
      spec.action === "acknowledge" ? seenFailure(source, context) : null;
    if (!seen) return { drafts: [] };
    return {
      drafts: [
        {
          code: "FAILURE_SEEN",
          about,
          facts: {},
          ...(seen.reason
            ? { text: { field: "reason", value: seen.reason } }
            : {}),
          source,
        },
      ],
    };
  },
};
