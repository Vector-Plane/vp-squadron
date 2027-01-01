import { importedThrough } from "../domain/continuity.js";
import {
  deliveryAt,
  grantPath,
  revertsOf,
  type DeliveryStatus,
} from "../domain/delivery.js";
import type { ProjectView } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import { check, digest } from "../policies/files.js";
import { importCustody } from "../storage/quarantine.js";

type Records = ProjectView["records"];
interface Ledger extends ProjectView {
  readonly events: readonly Entry[];
}
interface HistoryJournal extends Ledger {
  readonly seq: number;
}

const derived = new Set([
  "fingerprint",
  "status",
  "ambiguous",
  "missing",
  "changed",
  "reason",
  "supersedes",
]);
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

// What the owner submitted, without the fields that Squadron derived from it.
export const content = (spec: Data): Data =>
  Object.fromEntries(Object.entries(spec).filter(([key]) => !derived.has(key)));
export const intact = (spec: Data) =>
  digest(JSON.stringify(content(spec))) === spec.fingerprint;

// A successor is the approved proposal under a new mission name, nothing else.
export const succeeds = (next: Data, proposal: Data) =>
  same(content(next), { ...content(proposal), mission: next.mission });

export const requestId = (mission: string) => "intent-" + mission;
export const requestPath = (mission: string) =>
  "requirements/" + mission + ".yaml";
export const changePath = (change: string) =>
  "requirements/changes/" + change + ".yaml";
// One place per target and exact content, so a decision never covers another.
// Confirming an imported decision uses its own place, named after the import.
export const decisionPath = (
  target: string,
  fingerprint: string,
  importId?: string,
) =>
  "requirements/decisions/" +
  digest(JSON.stringify([target, fingerprint])) +
  (importId ? "." + importId : "") +
  ".yaml";
const decisionPlace = (path: string, target: string, fingerprint: string) =>
  path.replace(/\.[0-9a-f-]{36}\.yaml$/, ".yaml") ===
  decisionPath(target, fingerprint);

// Where the local history starts. In custody, nothing is local yet.
export function importBoundary({ root, events }: Ledger) {
  const custody = importCustody(root);
  if (custody?.status === "UNREADABLE")
    return { through: Infinity, importId: undefined, known: false };
  if (custody)
    return {
      through: Infinity,
      importId: custody.marker.importId,
      known: true,
    };
  const through = importedThrough(events);
  const released = events.findLast((e) => e.spec.action === "CUSTODY_RELEASED");
  const importId: string | undefined = released?.spec.record.spec.import.id;
  return { through, importId, known: true };
}

export function requestOf(records: Records, mission: string) {
  const r = records.get(requestPath(mission));
  return r?.kind === "Intent" && r.spec.mission === mission
    ? r.spec
    : undefined;
}
export interface Decision {
  spec: Data;
  local: boolean;
}
// The journal with the import boundary already read. The boundary comes from a
// marker outside the journal, so nothing below looks for it.
export interface Bounded {
  readonly records: Records;
  readonly events: readonly Entry[];
  readonly boundary: ReturnType<typeof importBoundary>;
}
const bounded = (db: Ledger): Bounded => ({
  records: db.records,
  events: db.events,
  boundary: importBoundary(db),
});
export const decisionsOn = (db: Ledger, target: string, fingerprint: string) =>
  decisionsWithin(bounded(db), target, fingerprint);
export function decisionsWithin(
  db: Bounded,
  target: string,
  fingerprint: string,
): Decision[] {
  const { through } = db.boundary;
  return [...db.records]
    .filter(
      ([path, { kind, spec }]) =>
        kind === "Change" &&
        spec.target === target &&
        spec.fingerprint === fingerprint &&
        ["APPROVED", "REJECTED"].includes(spec.status) &&
        decisionPlace(path, target, fingerprint),
    )
    .map(([path, { spec }]) => ({
      spec,
      local:
        db.events.findLast((e) => e.spec.path === path)!.spec.sequence >
        through,
    }));
}
// Approving a change also approves the exact successor request it created.
export const requestDecisions = (db: Ledger, request: Data) =>
  requestDecisionsWithin(bounded(db), request);
export function requestDecisionsWithin(db: Bounded, request: Data) {
  const own = decisionsWithin(
    db,
    requestId(request.mission),
    request.fingerprint,
  );
  const origin = request.supersedes;
  if (!origin) return own;
  return [
    ...own,
    ...decisionsWithin(db, origin.change, origin.fingerprint).filter(
      ({ spec }) =>
        spec.status === "APPROVED" &&
        spec.successor?.mission === request.mission &&
        spec.successor.fingerprint === request.fingerprint,
    ),
  ];
}
function changesOf(db: Ledger | Bounded, mission: string) {
  return [...db.records]
    .filter(
      ([path, r]) =>
        path.startsWith("requirements/changes/") &&
        r.spec.target === requestId(mission),
    )
    .map(([, r]) => ({
      id: r.metadata.id,
      decisions: decisionsWithin(
        "boundary" in db ? db : bounded(db),
        r.metadata.id,
        r.spec.proposal?.fingerprint,
      ),
    }));
}
export const openChanges = (db: Ledger, mission: string) =>
  changesOf(db, mission)
    .filter((c) => !c.decisions.length)
    .map((c) => c.id);
// An approved change retires the previous mission even if the successor
// record is absent from this historical cut.
export function replacedWithin(history: Bounded, mission: string) {
  return retired(history.records, mission, changesOf(history, mission));
}
function retired(
  records: Records,
  mission: string,
  changes: ReturnType<typeof changesOf>,
) {
  return (
    successors(records, mission).length > 0 ||
    changes.some((c) => c.decisions.some((d) => d.spec.status === "APPROVED"))
  );
}
export function successors(records: Records, mission: string): string[] {
  return [...records.values()]
    .filter(
      (r) => r.kind === "Intent" && r.spec.supersedes?.mission === mission,
    )
    .map((r) => r.spec.mission);
}

// A plan made before the request, or for another text, never covered it.
export function planBound(records: Records, mission: string, request: Data) {
  const base = "missions/" + mission + "/";
  const lock = records.get(base + "locks.yaml")?.spec;
  return lock
    ? lock.requirements === digest(JSON.stringify(request))
    : !records.has(base + "mission.yaml");
}

// Whether an agent task or a delivery may rely on this request. The answer
// comes from decisions recorded in this project after any import, and never
// from the text of the request.
export function readiness(db: Ledger, mission: string) {
  const blocked = (reason: string) => ({ status: "BLOCKED" as const, reason });
  const { records } = db;
  const request = requestOf(records, mission);
  if (!request) return blocked("REQUEST_MISSING");
  if (!intact(request)) return blocked("REQUEST_ALTERED");
  if (request.status === "BLOCKED" || request.ambiguous?.length)
    return blocked("UNRESOLVED_AMBIGUITY");
  const changes = changesOf(db, mission);
  if (retired(records, mission, changes)) return blocked("MISSION_REPLACED");
  if (!planBound(records, mission, request)) return blocked("PLAN_NOT_BOUND");
  const decisions = requestDecisions(db, request);
  if (!decisions.length) return blocked("NOT_APPROVED");
  if (decisions.some((d) => d.spec.status === "REJECTED"))
    return blocked("REQUEST_REJECTED");
  if (changes.some((c) => !c.decisions.length))
    return blocked("CHANGE_UNDECIDED");
  // An imported refusal needs confirmation too. It could hide an open change.
  if (
    [decisions, ...changes.map((c) => c.decisions)].some(
      (found) => !found.some((d) => d.local),
    )
  )
    return blocked("IMPORTED_DECISION");
  return { status: "APPROVED" as const, reason: null };
}

export function compare(before: Data | undefined, after: Data) {
  if (!before) return null;
  const [old, next] = [content(before), content(after)];
  const requirement = (x: Data, id: string) =>
    x.requirements.find((r: Data) => r.id === id);
  const ids = (x: Data): string[] => x.requirements.map((r: Data) => r.id);
  return {
    fields: Object.keys({ ...old, ...next }).filter(
      (key) => key !== "requirements" && !same(old[key], next[key]),
    ),
    added: ids(next).filter((id) => !requirement(old, id)),
    removed: ids(old).filter((id) => !requirement(next, id)),
    altered: ids(old).filter(
      (id) =>
        requirement(next, id) &&
        !same(requirement(old, id), requirement(next, id)),
    ),
  };
}

// The first request and every mission that replaced it, oldest first.
function lineage(records: Records, mission: string) {
  const seen = new Set([mission]);
  let first = mission;
  for (;;) {
    const previous = requestOf(records, first)?.supersedes?.mission;
    if (!previous || seen.has(previous)) break;
    seen.add((first = previous));
  }
  const missions = new Set([first]);
  for (const m of missions)
    for (const next of successors(records, m)) missions.add(next);
  return [...missions];
}

// History is append-only, so a second version means that something other than
// these commands replaced what the owner wrote or decided.
function requestGaps(db: Ledger, mission: string) {
  const { records } = db;
  const request = requestOf(records, mission);
  if (!request) return ["REQUEST_MISSING"];
  const gaps: string[] = [];
  if (records.get(requestPath(mission))!.metadata.version > 1)
    gaps.push("REQUEST_REWRITTEN");
  if (!intact(request)) gaps.push("REQUEST_ALTERED");
  if (!planBound(records, mission, request)) gaps.push("PLAN_NOT_BOUND");
  if (request.supersedes) {
    if (!records.has(changePath(request.supersedes.change)))
      gaps.push("CHANGE_MISSING");
    if (!requestDecisions(db, request).length) gaps.push("DECISION_MISSING");
  }
  return gaps;
}
function linkGaps(records: Records, { path, record }: Data) {
  const { kind, metadata, spec } = record as Entry;
  const gaps: string[] = [];
  const made = deliveryAt(path, record as Entry);
  if (made) {
    const { id, delivery: d } = made;
    if (requestOf(records, d.mission)?.fingerprint !== d.intent)
      gaps.push("DELIVERY_NOT_BOUND");
    const grant = records.get(grantPath(id))?.spec;
    if (
      d.status === "COMMITTED" &&
      (grant?.status !== "OBSERVED" || grant.commit !== d.commit)
    )
      gaps.push("AUTHORIZATION_MISSING");
    return gaps;
  }
  if (kind !== "Change") return gaps;
  if (metadata.version > 1) gaps.push("RECORD_REWRITTEN");
  if (path.startsWith("requirements/changes/")) {
    if (!spec.proposal || !intact(spec.proposal)) gaps.push("CHANGE_ALTERED");
    return gaps;
  }
  const target =
    spec.target === requestId(spec.mission)
      ? requestOf(records, spec.mission)
      : records.get(changePath(spec.target))?.spec.proposal;
  if (target?.fingerprint !== spec.fingerprint) gaps.push("TARGET_MISSING");
  if (!decisionPlace(path, spec.target, spec.fingerprint))
    gaps.push("DECISION_MISPLACED");
  if (spec.successor) {
    const next = requestOf(records, spec.successor.mission);
    if (next?.fingerprint !== spec.successor.fingerprint)
      gaps.push("SUCCESSOR_MISSING");
    else if (next && target && !succeeds(next, target))
      gaps.push("SUCCESSOR_ALTERED");
  }
  return gaps;
}

// The states an operator reads. A check that started says nothing yet, and any
// other value is untrusted text.
const told: Partial<Record<DeliveryStatus, string>> = {
  PREPARED: "DELIVERY_PREPARED",
  CHECKS_FAILED: "DELIVERY_CHECKS_FAILED",
  READY: "DELIVERY_READY",
  COMMITTING: "COMMIT_AUTHORIZED",
  COMMITTED: "COMMITTED",
  NEEDS_DECISION: "DELIVERY_NEEDS_DECISION",
  STALE: "DELIVERY_STALE",
  DISCARDED: "DELIVERY_DISCARDED",
};
function deliveryStep(
  records: Records,
  { id, delivery: d }: NonNullable<ReturnType<typeof deliveryAt>>,
) {
  if (d.status === "CHECKING") return false;
  return {
    type: Object.hasOwn(told, d.status) ? told[d.status]! : "UNKNOWN_DELIVERY",
    mission: d.mission,
    delivery: id,
    reverts: d.reverts ?? null,
    requestDigest: d.intent,
    runs: d.runs,
    base: d.base,
    commit: d.commit,
    revertedBy: d.status === "COMMITTED" ? revertsOf(records, id) : [],
  };
}

// Identifies the records of this history and what each one adds to it.
function step(records: Records, missions: string[], { path, record }: Data) {
  const { kind, metadata, spec } = record as Entry;
  const made = deliveryAt(path, record as Entry);
  if (made)
    return (
      missions.includes(made.delivery.mission) && deliveryStep(records, made)
    );
  if (kind === "Intent")
    return (
      missions.includes(spec.mission) && {
        type: "REQUEST",
        mission: spec.mission,
        fingerprint: spec.fingerprint,
        supersedes: spec.supersedes ?? null,
        request: content(spec),
      }
    );
  if (kind === "MissionLock")
    return (
      missions.includes(spec.mission) && {
        type: "PLANNED",
        mission: spec.mission,
        lock: spec.digest,
        requestDigest: spec.requirements ?? null,
        project: {
          revision:
            records.get("missions/" + spec.mission + "/mission.yaml")?.spec
              .revision ?? null,
        },
      }
    );
  if (kind !== "Change") return false;
  if (path.startsWith("requirements/changes/")) {
    const mission = missions.find((m) => spec.target === requestId(m));
    return (
      mission !== undefined && {
        type: "CHANGE_PROPOSED",
        mission,
        change: metadata.id,
        fingerprint: spec.proposal?.fingerprint ?? null,
        affectedTasks: spec.affectedTasks ?? [],
        compared: spec.proposal
          ? compare(requestOf(records, mission), spec.proposal)
          : null,
        request: spec.proposal ? content(spec.proposal) : null,
      }
    );
  }
  return (
    path.startsWith("requirements/decisions/") &&
    missions.includes(spec.mission) && {
      // A closed vocabulary. The recorded status is untrusted text.
      type: ["APPROVED", "REJECTED"].includes(spec.status)
        ? spec.status
        : "UNKNOWN_DECISION",
      mission: spec.mission,
      target: spec.target,
      fingerprint: spec.fingerprint,
      principal: spec.principal,
      basis: spec.basis,
      independent: false,
      confirmsImport: spec.confirmsImport ?? null,
      successor: spec.successor ?? null,
    }
  );
}

// Read from the journal each time. Nothing here is stored a second time.
export function intentHistory(db: HistoryJournal, mission: string) {
  const { records } = db;
  const missions = lineage(records, mission);
  const inspect = () =>
    missions.map(
      (m) => enforce(db, "mission.inspect", m, { mission: m }).policyHash,
    );
  const policy = inspect();
  const { through, known } = importBoundary(db);
  const gaps = missions.flatMap((m) =>
    requestGaps(db, m).map((reason) => ({
      reason,
      record: requestId(m),
      sequence: null as number | null,
    })),
  );
  const entries = db.events.flatMap(({ metadata, spec: e }) => {
    const found = step(records, missions, e);
    if (!found) return [];
    check(
      e.record.metadata.classification !== "RESTRICTED",
      "Restricted intent history",
    );
    for (const reason of linkGaps(records, e))
      gaps.push({ reason, record: e.record.metadata.id, sequence: e.sequence });
    return [
      {
        sequence: e.sequence as number,
        at: metadata.createdAt,
        event: e.digest as string,
        revision: e.record.metadata.version as number,
        origin: !known
          ? "UNKNOWN"
          : e.sequence <= through
            ? "IMPORTED"
            : "LOCAL",
        ...found,
      } as Data,
    ];
  });
  if (!entries.length)
    return { status: "BLOCKED" as const, reason: "INTENT_NOT_FOUND" };
  check(same(inspect(), policy), "Stale intent policy");
  return {
    status: gaps.length ? ("INCONCLUSIVE" as const) : ("OBSERVED" as const),
    readOnly: true,
    mission,
    missions: missions.map((m) => ({
      mission: m,
      readiness: readiness(db, m),
      openChanges: openChanges(db, m),
      successors: successors(records, m),
    })),
    entries,
    gaps,
    limits: [
      "TEXT_GRANTS_NO_PERMISSION",
      "OPERATOR_DECISIONS_ARE_NOT_INDEPENDENT",
      "NO_AGENT_RUN_RECORDS",
    ],
    sequence: db.seq,
    head: db.events.at(-1)?.spec.digest,
  };
}
export type IntentHistory = Extract<
  ReturnType<typeof intentHistory>,
  { entries: unknown }
>;
