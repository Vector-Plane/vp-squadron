import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { scopeState, started } from "../adapters/runner/sandbox.js";
import type { Confirmation } from "../domain/confirmation.js";
import {
  advance,
  confirmationCode,
  deliveries,
  deliveryPath,
  grantPath,
  revertsOf,
  shownDelivery,
  shownGrant,
  type Delivery,
  type DeliveryStatus,
} from "../domain/delivery.js";
import { audit, enforce } from "../governance/index.js";
import { atomic, digest, safe } from "../policies/files.js";
import { isProtectedFile } from "../policies/protected.js";
import { restricted } from "../skills/git.js";
import type { Change, Journal } from "../storage/journal.js";
import { candidateRepository, refuse, type Refusal } from "./candidate.js";
import { CheckCopy } from "./check-copy.js";
import { runChecks, type CheckRun } from "./checks.js";
import {
  abandonDelivery,
  authority,
  commitDelivery,
  find,
  grantRefusal,
  imported,
  leased,
  projectOf,
  reconcileDelivery,
  removeArtifacts,
} from "./commit.js";
import {
  currentBindings,
  deliveryDirectory,
  ownerSettings,
  type Homes,
} from "./prepare.js";
import { CandidateRepository, GitFailure } from "./repository.js";
import { deliveryScreen } from "./screen.js";

export {
  deliveryDirectory,
  prepareDelivery,
  revertDelivery,
} from "./prepare.js";

type Lease = Parameters<Parameters<typeof leased>[1]>[0];

function record(
  db: Journal,
  name: string,
  next: Delivery,
  lease: Lease,
  action = "DELIVERY_" + next.status,
  before: Change[] = [],
) {
  const path = deliveryPath(name);
  const change = db.change(path, "Operation", "delivery-" + name, next, action);
  db.commit([...before, change], lease);
  return next;
}

// Which binding of the delivery no longer matches, or null.
function changed(db: Journal, home: Homes, delivery: Delivery) {
  const current = currentBindings(db, home, delivery.mission);
  if (!current || current.intent !== delivery.intent) return "REQUEST_CHANGED";
  if (current.optInDigest !== delivery.optInDigest) return "OPT_IN_CHANGED";
  const { decision, policy } = authority(db, delivery);
  return decision.policyHash === delivery.policyHash &&
    policy.hash === delivery.skillsPolicyDigest
    ? null
    : "POLICY_CHANGED";
}

// What the checks said about the change, for the preview. The paths in it are
// already escaped.
type Review = Pick<CheckRun, "notices" | "limits">;
const reviewFile = (directory: string) => join(directory, "review.json");
const reviewText = ({ notices, limits }: Review) =>
  JSON.stringify({ notices, limits });

export const running = ({ runner }: Delivery) =>
  !!runner && started(runner.pid) === runner.start;

// Puts the delivery in CHECKING, so that no second run starts.
function claim(db: Journal, home: Homes, name: string) {
  return leased(db, (lease) => {
    let delivery = find(db, name);
    if (!delivery) return refuse("DELIVERY_MISSING");
    if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
    const { fence } = lease;
    if (delivery.status === "CHECKING") {
      if (running(delivery)) return refuse("CHECK_STILL_RUNNING");
      const again = advance(delivery, "PREPARED", { fence });
      delivery = record(db, name, again, lease, "DELIVERY_CHECKS_INTERRUPTED");
    }
    if (delivery.status !== "PREPARED")
      return refuse("DELIVERY_NOT_PREPARED", { detail: delivery.status });
    const spent = grantRefusal(db, name);
    if (spent) return refuse(spent);
    if (
      !existsSync(candidateRepository(deliveryDirectory(home, db.root, name)))
    )
      return refuse("ARTIFACT_MISSING");
    const reason = changed(db, home, delivery);
    if (reason) {
      record(db, name, advance(delivery, "STALE", { fence }), lease);
      return { status: "STALE" as const, reason };
    }
    const { mission } = delivery;
    const verdict = enforce(db, "mission.run", mission, { mission });
    const runner = { pid: process.pid, start: started(process.pid) ?? "" };
    const next = advance(delivery, "CHECKING", { runner, fence });
    return record(db, name, next, lease, undefined, [audit(db, verdict)]);
  });
}

// Another command can hold the writer for a moment. Neither a result that took
// minutes nor a recovery should fail for that.
async function patiently<T>(work: () => T | Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++)
    try {
      return await work();
    } catch (error) {
      if (attempt >= 70 || !/lease busy/.test(String(error))) throw error;
      await wait(500);
    }
}

function conclude(
  db: Journal,
  name: string,
  claimed: Delivery,
  expected: string[],
  result: CheckRun | null,
) {
  return leased(db, (lease) => {
    const delivery = find(db, name);
    if (
      delivery?.status !== "CHECKING" ||
      JSON.stringify(delivery.runner) !== JSON.stringify(claimed.runner)
    )
      return refuse("DELIVERY_CHANGED");
    const { fence } = lease;
    if (!result || result.status === "INTERRUPTED") {
      const again = advance(delivery, "PREPARED", { fence });
      return record(db, name, again, lease, "DELIVERY_CHECKS_INTERRUPTED");
    }
    const { checks } = result;
    const reviewDigest = digest(reviewText(result));
    const code = confirmationCode(projectOf(db), {
      ...delivery,
      checks,
      reviewDigest,
    });
    const next =
      result.status === "PASSED"
        ? advance(delivery, "READY", {
            fence,
            outcome: { expected, checks, reviewDigest, confirm: code },
          })
        : advance(delivery, "CHECKS_FAILED", {
            fence,
            outcome: { expected, checks, reviewDigest },
          });
    return record(db, name, next, lease);
  });
}

// Runs the commands of the owner on copies of the prepared commit. The writer
// lease is free meanwhile.
export async function checkDelivery(
  db: Journal,
  home: Homes,
  { id: name, execute }: { id: string; execute: boolean },
  signal?: AbortSignal,
) {
  const settings = ownerSettings(db, home);
  if ("status" in settings) return settings;
  const plan = settings.delivery!;
  const expected = plan.checks.map((c) => c.id);
  if (!execute) {
    const delivery = find(db, name);
    if (!delivery) return refuse("DELIVERY_MISSING");
    const { commit, status } = delivery;
    const { checks, dependencies } = plan;
    const view = { id: name, commit, delivery: status, checks, dependencies };
    return { status: "PREVIEW" as const, ...view };
  }
  const claimed = claim(db, home, name);
  if (!("steps" in claimed)) return claimed;
  const directory = deliveryDirectory(home, db.root, name);
  let result: CheckRun | Refusal | null = null;
  let done: ReturnType<typeof conclude> | undefined;
  try {
    // The opt-in can change after the claim. Its digest is part of the code.
    result =
      settings.digest === claimed.optInDigest
        ? await runChecks({
            ...{ project: db.root, directory, commit: claimed.commit },
            settings: plan,
            maxOutputBytes: settings.maxOutputBytes,
            sensitive: (text) => restricted(text) !== null,
            ...(signal && { signal }),
          })
        : refuse("OPT_IN_CHANGED");
    if (result.status !== "BLOCKED")
      atomic(reviewFile(directory), reviewText(result));
  } finally {
    const ended = result && result.status !== "BLOCKED" ? result : null;
    done = await patiently(() => conclude(db, name, claimed, expected, ended));
  }
  if (result.status === "BLOCKED") return result;
  if (done.status === "BLOCKED") return done;
  const { checks, notices, limits } = result;
  return {
    status: done.status === "PREPARED" ? "INTERRUPTED" : done.status,
    ...{ id: name, commit: claimed.commit, checks, notices, limits },
    logs: join(directory, "logs"),
    next:
      done.status === "READY"
        ? grantRefusal(db, name)
          ? "The approval was revoked. Prepare a new delivery"
          : "delivery commit --id " + name
        : done.status === "PREPARED"
          ? "Repeat delivery check"
          : "Correct the change in a new mission, then delivery prepare",
  };
}

// Everything the operator accepts with the typed code. The diff is read from the
// commit itself, never from a stored copy.
export function previewDelivery(db: Journal, home: Homes, name: string) {
  const delivery = find(db, name);
  if (!delivery) return refuse("DELIVERY_MISSING");
  const { mission, status, base, tree, commit } = delivery;
  enforce(db, "mission.inspect", mission, { mission });
  if (status !== "READY")
    return refuse("DELIVERY_NOT_READY", { detail: status });
  if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
  const spent = grantRefusal(db, name);
  if (spent) return refuse(spent);
  const settings = ownerSettings(db, home);
  if ("status" in settings) return settings;
  const directory = deliveryDirectory(home, db.root, name);
  if (
    !existsSync(candidateRepository(directory)) ||
    !existsSync(reviewFile(directory))
  )
    return refuse("ARTIFACT_MISSING");
  try {
    const candidate = CandidateRepository.open(candidateRepository(directory));
    const objects = candidate.inspect(base, commit);
    if (objects === "CHANGED") return refuse("CANDIDATE_CHANGED");
    if (objects !== "INTACT")
      return refuse("PROJECT_OBJECT_MISSING", {
        detail:
          `Your repository lacks object ${objects.missing}, which it had before this delivery. ` +
          "Bring it back from a backup or, if the commit is on your remote, with git fetch --refetch. " +
          "Then repeat this command. The delivery stays ready",
      });
    const stored = readFileSync(safe(directory, reviewFile(directory)), "utf8");
    if (digest(stored) !== delivery.reviewDigest)
      return refuse("REVIEW_CHANGED");
    const review: Review = JSON.parse(stored);
    const paths = candidate.touchedFiles(base, commit).map((f) => f.path);
    const guarded = paths.filter((p) => isProtectedFile(p, settings.protect));
    if (guarded.length) return refuse("PROTECTED_PATH", { paths: guarded });
    if (candidate.load(commit) !== tree) return refuse("CANDIDATE_CHANGED");
    return {
      ...{ status: "PREVIEW" as const, id: name, mission, base, commit },
      message: candidate.message(commit).toString("utf8"),
      author: candidate.author(commit),
      ...{ runs: delivery.runs, paths },
      reverts: delivery.reverts
        ? {
            delivery: delivery.reverts,
            commit: find(db, delivery.reverts)?.commit ?? null,
          }
        : null,
      diff: candidate.diff(base).toString("utf8"),
      checks: delivery.checks,
      ...review,
      dependencies: "NOT_VERIFIED" as const,
      // They were planned on the base, so they refuse to continue afterwards.
      missionsLeftBehind: [...db.records].flatMap(([path, { spec }]) => {
        const name = /^missions\/([^/]+)\/mission\.yaml$/.exec(path)?.[1];
        const open = ["PLANNING", "RUNNING", "SUSPENDED"].includes(spec.state);
        return name && open && spec.revision === base ? [name] : [];
      }),
      review: delivery.review,
      verification: delivery.verification,
      independentAcceptance: delivery.independentAcceptance,
    };
  } catch (error) {
    if (!(error instanceof GitFailure)) throw error;
    return refuse("GIT_FAILED", { detail: error.message });
  }
}
export type DeliveryPreview = Exclude<
  ReturnType<typeof previewDelivery>,
  Refusal
>;

export const confirmDelivery = (
  db: Journal,
  home: Homes,
  name: string,
  confirmation?: Confirmation,
) =>
  commitDelivery(db, {
    id: name,
    directory: deliveryDirectory(home, db.root, name),
    screen: () => {
      const view = previewDelivery(db, home, name);
      return view.status === "BLOCKED" ? view : deliveryScreen(view);
    },
    confirmation,
    current: () => currentBindings(db, home, String(find(db, name)?.mission)),
  });

export const settleDelivery = (
  db: Journal,
  home: Homes,
  { id: name, execute }: { id: string; execute: boolean },
) =>
  // The lease of a killed process still counts for up to 30 seconds.
  patiently(() =>
    reconcileDelivery(db, {
      ...{ id: name, execute },
      directory: deliveryDirectory(home, db.root, name),
      current: () => currentBindings(db, home, String(find(db, name)?.mission)),
    }),
  );

const discardable = new Set<DeliveryStatus>([
  "PREPARED",
  "CHECKING",
  "READY",
  "NEEDS_DECISION",
]);
// Closes a delivery and removes the private files that it created. Files of
// the project stay as they are.
export function discardDelivery(
  db: Journal,
  home: Homes,
  { id: name, execute }: { id: string; execute: boolean },
) {
  const directory = deliveryDirectory(home, db.root, name);
  const copies = join(directory, "checks");
  const left = existsSync(copies)
    ? readdirSync(copies).map((copy) => join(copies, copy))
    : [];
  const refusal = () => {
    const delivery = find(db, name);
    if (!delivery) return refuse("DELIVERY_MISSING");
    if (imported(db, name)) return refuse("IMPORTED_DELIVERY");
    if (delivery.status === "COMMITTING") return refuse("RECONCILE_FIRST");
    if (!discardable.has(delivery.status))
      return refuse("DELIVERY_CLOSED", { detail: delivery.status });
    return (delivery.status === "CHECKING" && running(delivery)) ||
      left.some((c) => scopeState(CheckCopy.workspace(c)) !== "ENDED")
      ? refuse("CHECK_STILL_RUNNING")
      : null;
  };
  const refusedNow = refusal();
  if (refusedNow) return refusedNow;
  const { status, commit } = find(db, name)!;
  if (!execute)
    return { status: "PREVIEW" as const, id: name, delivery: status, commit };
  const result =
    status === "NEEDS_DECISION"
      ? abandonDelivery(db, { id: name, directory })
      : leased(db, (lease) => {
          const again = refusal();
          if (again) return again;
          const { fence } = lease;
          record(
            db,
            name,
            advance(find(db, name)!, "DISCARDED", { fence }),
            lease,
          );
          return { status: "DISCARDED" as const };
        });
  if (result.status !== "DISCARDED") return result;
  // The delivery is closed either way. The operator hears about left files.
  const removed = removeArtifacts(db, { id: name, directory });
  return ["REMOVED", "ARTIFACT_MISSING"].includes(
    removed.status === "BLOCKED" ? removed.reason : removed.status,
  )
    ? { ...result, id: name }
    : { ...result, id: name, filesLeft: directory, detail: removed };
}

const grantOf = (db: Journal, id: string) => {
  const grant = db.records.get(grantPath(id))?.spec;
  return grant ? shownGrant(grant) : null;
};
// Read from the journal only.
export function deliveryStatus(db: Journal, name?: string) {
  enforce(db, "mission.inspect", "deliveries");
  const found = deliveries(db.records).filter((d) => !name || d.id === name);
  if (name && !found.length) return refuse("DELIVERY_MISSING");
  return {
    status: "REPORTED" as const,
    deliveries: found.map(({ id, delivery }) => ({
      id,
      ...shownDelivery(delivery),
      imported: imported(db, id),
      revertedBy: revertsOf(db.records, id),
      dependencies: "NOT_VERIFIED",
      // The receipt of the confirmation and of what Git showed afterwards.
      grant: grantOf(db, id),
    })),
  };
}
