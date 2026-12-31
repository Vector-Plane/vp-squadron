import type { Data, Entry } from "./record.js";
import { check, digest } from "../policies/files.js";

export type DeliveryStatus =
  | "PREPARED"
  | "CHECKING"
  | "CHECKS_FAILED"
  | "READY"
  | "COMMITTING"
  | "COMMITTED"
  | "NEEDS_DECISION"
  | "STALE"
  | "DISCARDED";

export interface DeliveryCheck {
  id: string;
  status: "PASSED" | "FAILED";
  // Null only for a check that passed.
  reason: string | null;
  commandDigest: string;
  exit: number | null;
  ended: string;
  elapsedMs: number;
  // Digest of the stored text, which is escaped, cut at the limit or withheld.
  logDigest: string;
  log: "STORED" | "CUT" | "WITHHELD";
}

// What the operator is asked to accept. A different value is another delivery.
export interface DeliverySubject {
  mission: string;
  kind: "CHANGE" | "REVERT";
  // Only in a REVERT: the delivery whose commit it takes back.
  reverts?: string;
  // In the order in which the diffs were composed. Empty in a REVERT.
  runs: { run: string; diffDigest: string }[];
  branchDigest: string;
  base: string;
  tree: string;
  treeDigest: string;
  commit: string;
  messageDigest: string;
  identityDigest: string;
  intent: string;
  optInDigest: string;
  skillsPolicyDigest: string;
  policyHash: string;
}
interface Progress {
  checks: DeliveryCheck[];
  confirm: string | null;
  // Digest of the notices and limits that the preview shows. Set by the checks.
  reviewDigest: string | null;
  // The process that owns CHECKING or COMMITTING.
  runner: { pid: number; start: string } | null;
  fence: number;
}
export interface Delivery extends DeliverySubject, Progress {
  // Every Operation record lists its steps.
  steps: string[];
  status: DeliveryStatus;
  review: "OPERATOR";
  verification: "MECHANICAL";
  independentAcceptance: "ABSENT";
}

const following: Record<DeliveryStatus, readonly DeliveryStatus[]> = {
  PREPARED: ["CHECKING", "STALE", "DISCARDED"],
  // A check has no external effect, so an interrupted one can start again.
  CHECKING: ["PREPARED", "READY", "CHECKS_FAILED", "DISCARDED"],
  READY: ["COMMITTING", "STALE", "DISCARDED"],
  COMMITTING: ["COMMITTED", "NEEDS_DECISION"],
  NEEDS_DECISION: ["COMMITTED", "DISCARDED"],
  CHECKS_FAILED: [],
  STALE: [],
  DISCARDED: [],
  COMMITTED: [],
};

// The code the operator types. It covers everything shown in the preview, and
// the commit identifier covers its tree, parent, message, author and dates.
const moving = new Set(["status", "confirm", "runner", "fence"]);
export function confirmationCode(project: string, delivery: Delivery) {
  const shown = Object.entries(delivery)
    .filter(([name]) => !moving.has(name))
    .sort(([left], [right]) => (left < right ? -1 : 1));
  return digest(JSON.stringify([project, shown]));
}

export function prepared(subject: DeliverySubject, fence: number): Delivery {
  return {
    ...subject,
    status: "PREPARED",
    checks: [],
    confirm: null,
    reviewDigest: null,
    runner: null,
    fence,
    steps: ["prepare", "check", "confirm", "commit", "observe"],
    review: "OPERATOR",
    verification: "MECHANICAL",
    independentAcceptance: "ABSENT",
  };
}

interface Step {
  // Required when the next state has a running process.
  runner?: Progress["runner"];
  fence?: number;
  // Accepted only with the result of CHECKING. The expected IDs come from the
  // operator settings, never from the results.
  outcome?: {
    expected: readonly string[];
    checks: readonly DeliveryCheck[];
    confirm?: string;
    reviewDigest?: string;
  };
}

function everyCheckPassed({ expected, checks }: NonNullable<Step["outcome"]>) {
  const ids = new Set(checks.map((c) => c.id));
  return (
    expected.length > 0 &&
    ids.size === checks.length &&
    ids.size === new Set(expected).size &&
    expected.every((id) => ids.has(id)) &&
    checks.every((c) => c.status === "PASSED" && c.exit === 0)
  );
}

// Returns the next version of the record. The subject never changes.
export function advance(
  delivery: Delivery,
  status: DeliveryStatus,
  { runner, fence = delivery.fence, outcome }: Step = {},
): Delivery {
  check(
    Object.hasOwn(following, delivery.status),
    "Unknown delivery state " + delivery.status,
  );
  check(
    following[delivery.status].includes(status),
    "A delivery cannot go from " + delivery.status + " to " + status,
  );
  check(
    Number.isSafeInteger(fence) && fence >= delivery.fence,
    "A delivery cannot return to an earlier lease",
  );
  const running = status === "CHECKING" || status === "COMMITTING";
  check(
    !running ||
      (runner &&
        Number.isSafeInteger(runner.pid) &&
        runner.pid > 0 &&
        typeof runner.start === "string" &&
        runner.start),
    "A running delivery needs its process and start time",
  );
  const finished = status === "READY" || status === "CHECKS_FAILED";
  check(
    finished === !!outcome,
    "Check results belong to the end of the checks",
  );
  const confirm = (status === "READY" && outcome?.confirm) || null;
  check(
    status !== "READY" ||
      (outcome &&
        everyCheckPassed(outcome) &&
        /^[0-9a-f]{64}$/.test(confirm ?? "")),
    "A delivery is ready only after every expected check passed",
  );
  const kept =
    status === "CHECKING"
      ? { checks: [], confirm: null, reviewDigest: null }
      : delivery;
  return {
    ...delivery,
    status,
    checks: outcome ? [...outcome.checks] : kept.checks,
    confirm: outcome ? confirm : kept.confirm,
    reviewDigest: outcome ? (outcome.reviewDigest ?? null) : kept.reviewDigest,
    runner: running ? (runner ?? null) : null,
    fence,
  };
}

// These states have no process or unknown effect behind them. Any other value,
// including one written by a later build, counts as open.
const quiet = new Set([
  "PREPARED",
  "READY",
  "CHECKS_FAILED",
  "STALE",
  "DISCARDED",
  "COMMITTED",
]);
export const openDelivery = (spec: Data) => !quiet.has(spec.status);

export const deliveryPath = (name: string) =>
  "operations/deliveries/" + name + ".yaml";
// The receipt of the confirmation and of what Git showed afterwards.
export const grantPath = (name: string) =>
  "governance/approvals/delivery-" + name + ".yaml";
// The internal binding of a delivery is not a code for anyone, so no answer
// shows it. An external grant has no delivery and keeps its payload hash.
const without = (key: string, spec: Data): Data =>
  Object.fromEntries(Object.entries(spec).filter(([name]) => name !== key));
export const shownDelivery = (delivery: Delivery) =>
  without("confirm", delivery);
export const shownGrant = (spec: Data) =>
  spec.delivery ? without("payloadHash", spec) : spec;
const delivered = /^operations\/deliveries\/([^/]+)\.yaml$/;
export function deliveryAt(path: string, { kind, spec }: Entry) {
  const name = delivered.exec(path)?.[1];
  return name && kind === "Operation"
    ? { id: name, delivery: spec as Delivery }
    : null;
}
export const deliveries = (records: ReadonlyMap<string, Entry>) =>
  [...records].flatMap(([path, record]) => deliveryAt(path, record) ?? []);
// Completed deliveries that took this one back. Never stored on the original.
export const revertsOf = (records: ReadonlyMap<string, Entry>, name: string) =>
  deliveries(records)
    .filter(
      ({ delivery: d }) =>
        d.kind === "REVERT" && d.reverts === name && d.status === "COMMITTED",
    )
    .map((d) => d.id);
// The branch may or may not have the commit. Nothing else may start from it.
export const unsettled = ({ status }: Delivery) =>
  status !== "CHECKING" && openDelivery({ status });
