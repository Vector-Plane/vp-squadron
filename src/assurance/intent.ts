import { readFileSync } from "node:fs";
import { lazySchema } from "../policies/schema.js";
import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import { type Data } from "../domain/record.js";
import { check, digest, pkg, id } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import { missionSource, requireSource } from "../maestro/source.js";
import { commit } from "../intelligence/registry.js";
import { enforce } from "../governance/index.js";
import {
  changePath,
  compare,
  content,
  decisionPath,
  decisionsOn,
  importBoundary,
  intact,
  requestDecisions,
  requestId,
  requestOf,
  requestPath,
  succeeds,
  successors,
} from "./history.js";

const validate = lazySchema(
  JSON.parse(readFileSync(pkg + "schemas/intent.schema.json", "utf8")),
);
export function inspectIntent(db: Journal, raw: Data, execute: boolean) {
  check(
    validate(raw),
    "Invalid intent. Check schemas/intent.schema.json, assertion classification and acceptance references.",
  );
  const x: Data = raw;
  const path = requestPath(id(x.mission));
  const old = db.records.get(path)?.spec;
  const seen = new Set<string>();
  for (const a of x.requirements) {
    check(!seen.has(a.id), "Duplicate requirement");
    seen.add(a.id);
    check(
      a.classification !== "DECISION" ||
        (a.decisionRef &&
          [...db.records.values()].some(
            (r) =>
              r.kind === "ADR" &&
              r.metadata.id === a.decisionRef &&
              r.spec.status === "ACCEPTED",
          )),
      "Decision has no approved authority",
    );
  }
  const ambiguous = x.requirements
    .filter(
      (a: Data) =>
        ["ASSUMPTION", "INFERENCE", "PROPOSAL"].includes(a.classification) &&
        a.risk === "critical",
    )
    .map((a: Data) => a.id);
  const missing = x.requirements
    .filter((a: Data) => !a.oracle || !a.scenarios.length || !a.tasks.length)
    .map((a: Data) => a.id);
  const changed = old
    ? [
        ...new Set(
          [...old.requirements, ...x.requirements].map((a: Data) => a.id),
        ),
      ].filter(
        (k) =>
          JSON.stringify(old.requirements.find((a: Data) => a.id === k)) !==
          JSON.stringify(x.requirements.find((a: Data) => a.id === k)),
      )
    : [];
  const fingerprint = digest(JSON.stringify(x));
  if (old?.fingerprint === fingerprint) return old;
  const key = "change-" + digest(x.mission + fingerprint).slice(0, 20);
  const decided = old && decisionsOn(db, key, fingerprint)[0];
  const status = ambiguous.length || old ? "BLOCKED" : "PROPOSED";
  const result = {
    ...x,
    fingerprint,
    status,
    ambiguous,
    missing,
    changed,
    reason: old
      ? "Scope change requires a recorded decision and a successor mission"
      : ambiguous.length
        ? "Resolve high risk ambiguity with the decision owner"
        : "Review the proposed scope",
  };
  if (execute) {
    enforce(db, "mission.plan", x.mission, { mission: x.mission });
    if (!old)
      commit(db, [db.change(path, "Intent", requestId(x.mission), result)]);
    else {
      if (!db.records.has(changePath(key)))
        commit(db, [
          db.change(changePath(key), "Change", key, {
            target: requestId(x.mission),
            reason: result.reason,
            impact:
              "Replan affected tasks and invalidate related evidence upon approval",
            affectedTasks: [...old.requirements, ...x.requirements]
              .filter((a: Data) => changed.includes(a.id))
              .flatMap((a: Data) => a.tasks),
            proposal: result,
          }),
        ]);
    }
  }
  return old
    ? { ...result, change: key, decision: decided?.spec.status }
    : result;
}

// Recording a refusal is a success, so the verdict stays out of the status.
const recorded = ({ status, ...decision }: Data, already: boolean) => ({
  status: "RECORDED",
  verdict: status,
  alreadyRecorded: already,
  ...decision,
});
const refuse = (reason: string) => ({ status: "BLOCKED", reason });
// The proposal keeps the mission it came from. Only the successor is renamed.
function successorOf(proposal: Data, change: string, mission: string): Data {
  const request: Data = { ...content(proposal), mission };
  check(validate(request) && mission.length <= 32, "Invalid successor mission");
  return {
    ...request,
    fingerprint: digest(JSON.stringify(request)),
    status: "PROPOSED",
    ambiguous: proposal.ambiguous,
    missing: proposal.missing,
    changed: [],
    reason: "Approved change of an earlier request",
    supersedes: {
      mission: proposal.mission,
      change,
      fingerprint: proposal.fingerprint,
    },
  };
}
function approvalBlocker(
  db: Journal,
  subject: Data,
  successor: string | undefined,
  isChange: boolean,
) {
  if (!intact(subject)) return "REQUEST_ALTERED";
  if (subject.ambiguous?.length) return "UNRESOLVED_AMBIGUITY";
  if (successors(db.records, subject.mission).length)
    return "MISSION_ALREADY_REPLACED";
  if (!isChange) return successor ? "SUCCESSOR_REQUIRES_CHANGE" : null;
  if (!successor) return "SUCCESSOR_REQUIRED";
  return db.records.has(requestPath(successor)) ||
    db.records.has("missions/" + successor + "/mission.yaml")
    ? "SUCCESSOR_ALREADY_EXISTS"
    : null;
}
// Repeating an imported decision adds no scope, so only its links are checked.
function confirmationBlocker(
  db: Journal,
  subject: Data,
  successor: Data | undefined,
) {
  if (!intact(subject)) return "REQUEST_ALTERED";
  if (!successor) return null;
  const next = requestOf(db.records, successor.mission);
  if (!next || !intact(next) || next.fingerprint !== successor.fingerprint)
    return "SUCCESSOR_MISSING";
  // The operator reads the proposal, so the successor must say the same.
  return succeeds(next, subject) ? null : "SUCCESSOR_ALTERED";
}
// The decision and the successor it creates are one journal commit.
function record(
  db: Journal,
  subject: {
    mission: string;
    target: string;
    fingerprint: string;
    status: string;
  },
  // The successor to create, or the one an imported approval already created.
  next: Data | undefined,
  confirmsImport: string | undefined,
  screen: Screen,
  confirmation: Confirmation | undefined,
) {
  const { mission } = subject;
  const { policyHash } = enforce(db, "mission.plan", mission, { mission });
  if (next)
    enforce(db, "mission.plan", next.mission, { mission: next.mission });
  const path = decisionPath(
    subject.target,
    subject.fingerprint,
    confirmsImport,
  );
  // A decision is final. Never record a second version in the same place.
  if (db.records.has(path)) return refuse("DECISION_PATH_TAKEN");
  const create = next && !db.records.has(requestPath(next.mission));
  const decision = {
    ...subject,
    reason: "Operator decision on the exact recorded text",
    impact: create
      ? "Creates a successor mission. The earlier request stays unchanged"
      : "Applies to this digest only. The request stays unchanged",
    principal: "local-operator",
    basis: "LOCAL_CONFIRMATION",
    ...typedInTerminal,
    independent: false,
    ...(confirmsImport ? { confirmsImport } : {}),
    policyHash,
    ...(next
      ? { successor: { mission: next.mission, fingerprint: next.fingerprint } }
      : {}),
  };
  const open = unconfirmed(screen, confirmation);
  if (open) return open;
  commit(db, [
    ...(create
      ? [
          db.change(
            requestPath(next.mission),
            "Intent",
            requestId(next.mission),
            next,
          ),
        ]
      : []),
    db.change(
      path,
      "Change",
      "intent-decision-" + digest(path),
      decision,
      "INTENT_" + subject.status,
    ),
  ]);
  return recorded(decision, false);
}
const block = (title: string, value: unknown) => ({
  title,
  text: JSON.stringify(value, null, 2),
});
function intentScreen(verdict: "APPROVED" | "REJECTED", view: Data): Screen {
  const { mission, target, digest, compared, request, successor } = view;
  const answer = verdict === "APPROVED" ? "approve" : "reject";
  return {
    command: "intent " + answer,
    subject: digest,
    answer,
    facts: {
      mission,
      "applies to": target,
      digest,
      ...(successor ? { "successor mission": successor } : {}),
      ...(view.confirmsImport
        ? { repeats: "The same decision, which came with an imported copy" }
        : {}),
      effect: "Records a final decision on this exact text. Nothing is started",
    },
    texts: [
      ...(compared ? [block("What the change alters", compared)] : []),
      block("The whole request", request),
    ],
  };
}
// An operator decision on one exact text. The request itself is never edited.
// Without a confirmation of its screen it records nothing.
export function decideIntent(
  db: Journal,
  verdict: "APPROVED" | "REJECTED",
  o: Data,
) {
  const mission = id(o.mission);
  enforce(db, "mission.inspect", mission, { mission });
  const request = requestOf(db.records, mission);
  if (!request) return refuse("REQUEST_MISSING");
  const change = o.id ? db.records.get(changePath(id(o.id))) : undefined;
  if (o.id && change?.spec.target !== requestId(mission))
    return refuse("CHANGE_NOT_FOUND");
  const subject: Data = change ? change.spec.proposal : request;
  const target = change ? change.metadata.id : requestId(mission);
  const { fingerprint } = subject;
  if (o.digest !== undefined && o.digest !== fingerprint)
    return refuse("DIGEST_MISMATCH");
  const prior = change
    ? decisionsOn(db, target, fingerprint)
    : requestDecisions(db, request);
  const successor = prior.find((d) => d.spec.successor)?.spec.successor;
  if (
    prior.some((d) => d.spec.status !== verdict) ||
    (prior.length && o.successor && o.successor !== successor?.mission)
  )
    return refuse("ALREADY_DECIDED");
  const local = prior.find((d) => d.local);
  if (local) return recorded(local.spec, true);
  const blocker = prior.length
    ? confirmationBlocker(db, subject, change && successor)
    : verdict === "APPROVED" &&
      approvalBlocker(db, subject, o.successor, !!change);
  // A preview without a successor still shows the text and its digest.
  if (blocker && (o.execute || blocker !== "SUCCESSOR_REQUIRED"))
    return refuse(blocker);
  const next = !change
    ? undefined
    : prior.length
      ? successor && requestOf(db.records, successor.mission)
      : o.successor && successorOf(subject, target, o.successor);
  const view = {
    target,
    digest: fingerprint,
    compared: change ? compare(request, subject) : null,
    request: content(subject),
    successor: next?.mission ?? null,
    confirmsImport: prior.length > 0,
  };
  if (!o.execute)
    return {
      status: "PREVIEW",
      verdict,
      ...view,
      next: blocker
        ? "Name the new mission with --successor, then repeat in a terminal with --execute."
        : "Review the text, then repeat in a terminal with --execute.",
    };
  return record(
    db,
    { mission, target, fingerprint, status: verdict },
    next,
    prior.length ? importBoundary(db).importId : undefined,
    intentScreen(verdict, { mission, ...view }),
    o.confirmation,
  );
}
interface Node {
  key: string;
  kind: string;
  ref: string;
  revision: string;
  basis: string;
}
interface Edge {
  from: string;
  to: string;
  relation: string;
  basis: string;
}
export function relationships(db: Journal, binding = requireSource(db, {})) {
  const cached = db.records.get("discovery/inventory.yaml")?.spec;
  const live = missionSource(
    db,
    {},
    cached as ReturnType<typeof missionSource> | undefined,
    binding,
  );
  const nodes = new Map<string, Node>(),
    edges: Edge[] = [],
    gaps = new Set<string>();
  const node = (kind: string, ref: string, basis = "recorded") => {
    const key = kind + ":" + ref;
    if (!nodes.has(key))
      nodes.set(key, { key, kind, ref, revision: live.revision, basis });
    check(nodes.size <= 35000, "Narrow impact graph scope");
    return key;
  };
  function edge(
    from: string,
    to: string,
    relation: string,
    basis = "recorded",
  ) {
    check(edges.length < 50000, "Impact edge limit reached");
    edges.push({ from, to, relation, basis });
  }
  const root = node(
    "product",
    String(db.records.get("manifest.yaml")?.spec.project),
  );
  const fileKeys = new Map<string, string>();
  for (const f of live.files) {
    const file = node("file", f.path, "source-hash");
    fileKeys.set(f.path, file);
    edge(root, file, "owns");
    for (const [kind, values] of [
      ["contract", f.contracts],
      ["api", f.routes],
      ["event", f.events],
      ["symbol", f.symbols],
    ] as const)
      for (const name of values)
        edge(
          node(kind, f.path + "#" + name, "static"),
          file,
          "derives_from",
          "static",
        );
    if (f.analysis === "HASH_ONLY") gaps.add("Unparsed files");
  }
  for (const e of live.architecture.edges)
    edge(node("file", e.from), node("file", e.to), "imports", "inferred");
  const rs = [...db.records.values()];
  const records = (kind: string) => rs.filter((r) => r.kind === kind);
  const taskKeys = new Map<string, string[]>();
  for (const r of [...records("DAG"), ...records("Plan")]) {
    const owner = node(
      "mission",
      r.spec.mission ?? r.metadata.id.replace(/-dag$/, ""),
    );
    for (const t of r.spec.tasks) {
      const key = node("task", r.metadata.id + "/" + t.id);
      edge(key, owner, "derives_from");
      taskKeys.set(t.id, [...(taskKeys.get(t.id) ?? []), key]);
      for (const path of t.writes ?? [])
        if (fileKeys.has(path))
          edge(key, fileKeys.get(path)!, "affected_by", "declared");
      for (const dep of t.depends)
        edge(key, node("task", r.metadata.id + "/" + dep), "depends_on");
    }
  }
  const linked = new Set<string>(),
    missing: string[] = [];
  const cases = new Set(records("Catalog").flatMap((r) => r.spec.scenarios));
  const evidence = new Map<string, string[]>();
  for (const r of records("Evidence")) {
    const key = node("evidence", r.metadata.id);
    for (const s of r.spec.scenarioIds) {
      edge(key, node("scenario", s), "validates");
      if (
        r.spec.status === "VERIFIED" &&
        r.spec.build === live.fingerprint &&
        r.spec.project === db.records.get("manifest.yaml")?.spec.project
      )
        evidence.set(s, [key]);
    }
  }
  for (const r of [...records("Spec"), ...records("Intent")]) {
    const spec = node(r.kind.toLowerCase(), r.metadata.id);
    if (r.kind === "Intent")
      edge(spec, node("mission", r.spec.mission), "derives_from");
    for (const a of r.spec.requirements) {
      const req = node("requirement", r.metadata.id + "/" + a.id);
      edge(spec, req, "implements");
      for (const f of a.files ?? []) {
        if (fileKeys.has(f))
          edge(req, fileKeys.get(f)!, "affected_by", "declared");
        else gaps.add("Unmapped file for " + req);
      }
      for (const t of a.tasks) {
        const matches = (taskKeys.get(t) ?? []).filter(
          (k) =>
            r.kind !== "Intent" || k === "task:" + r.spec.mission + "-dag/" + t,
        );
        if (matches.length !== 1) gaps.add("Missing or ambiguous task " + t);
        else {
          linked.add(matches[0]);
          edge(matches[0], req, "implements");
        }
      }
      for (const sc of a.scenarios) {
        edge(node("scenario", sc), req, "validates");
        if (!cases.has(sc)) gaps.add("Unregistered scenario " + sc);
      }
      if (
        !a.scenarios.length ||
        a.scenarios.some((s: string) => !evidence.has(s)) ||
        (r.kind === "Intent" && !a.oracle)
      )
        missing.push(req);
    }
  }
  for (const r of records("ADR"))
    for (const s of r.spec.specs)
      edge(node("adr", r.metadata.id), node("spec", s), "derives_from");
  for (const r of records("Gate"))
    for (const s of r.spec.evidence)
      edge(node("gate", r.metadata.id), node("evidence", s), "requires");
  for (const r of records("Release"))
    edge(
      node("release", r.metadata.id),
      node("artifact", r.spec.artifact),
      "depends_on",
    );
  for (const r of records("MissionLock"))
    for (const s of r.spec.skills)
      edge(
        node("mission", r.spec.mission),
        node("skill", s.digest),
        "depends_on",
      );
  for (const r of records("DependencyGraph"))
    for (const e of r.spec.edges)
      edge(
        node("dependency", e.from),
        node("dependency", e.to),
        "depends_on",
        "locked",
      );
  for (const r of records("TechnologyStack"))
    for (const t of r.spec.items)
      for (const f of t.evidence)
        if (fileKeys.has(f.path))
          edge(node("dependency", t.id), fileKeys.get(f.path)!, "derives_from");
  const orphanTasks = [...taskKeys.values()]
    .flat()
    .filter((k) => !linked.has(k));
  const old = db.records.get("architecture/impact-graph/current.yaml")?.spec;
  const prior = new Set((old?.edges ?? []).map((e: Edge) => JSON.stringify(e)));
  const added = edges.filter((e) => !prior.delete(JSON.stringify(e))).length;
  const graph = {
    status: "OBSERVED",
    revision: live.revision,
    fingerprint: live.fingerprint,
    nodes: [...nodes.values()],
    edges,
    orphanTasks,
    missing,
    gaps: [...gaps],
    stale: live.fingerprint !== cached?.fingerprint,
    delta: {
      added,
      removed: prior.size,
      changedFiles: live.delta.changed,
      removedFiles: live.delta.removed,
    },
  };
  requireSource(db, {}, binding);
  return { graph, live, old };
}
export function traceCommand(db: Journal, cmd: string, o: Data) {
  const binding = requireSource(db, {});
  const authorize = () => requireSource(db, {}, binding);
  const { graph, live, old } = relationships(db, binding);
  const key = o.path ? "file:" + o.path : o.id;
  if (cmd === "requirements validate")
    return {
      status:
        graph.orphanTasks.length || graph.missing.length || graph.gaps.length
          ? "BLOCKED"
          : "CHECKED",
      orphanTasks: graph.orphanTasks,
      noVerifiedEvidence: graph.missing,
      gaps: graph.gaps,
      intents: [...db.records.values()]
        .filter((r) => r.kind === "Intent")
        .map((r) => ({
          id: r.metadata.id,
          status: r.spec.status,
          missing: r.spec.missing,
          ambiguous: r.spec.ambiguous,
        })),
    };
  if (cmd === "trace explain")
    return {
      node: graph.nodes.find((n) => n.key === key) ?? null,
      incoming: graph.edges.filter((e) => e.to === key),
      outgoing: graph.edges.filter((e) => e.from === key),
      gaps: graph.gaps,
    };
  const changes = [
    db.change(
      "architecture/impact-graph/current.yaml",
      "RelationshipGraph",
      "impact-current",
      graph,
    ),
  ];
  let result: Data = graph;
  if (cmd === "impact plan") {
    check(
      key &&
        (graph.nodes.some((n) => n.key === key) ||
          old?.nodes.some((n: Node) => n.key === key)),
      "Select an observed --path or graph --id",
    );
    const reverse = new Map<string, Set<string>>();
    for (const e of [...graph.edges, ...(old?.edges ?? [])]) {
      if (e.relation === "owns") continue;
      if (!reverse.has(e.to)) reverse.set(e.to, new Set());
      reverse.get(e.to)!.add(e.from);
    }
    const affected = new Set<string>([key]);
    for (const k of affected)
      for (const next of reverse.get(k) ?? []) affected.add(next);
    const potential = [...affected].slice(1);
    const critical = live.files.some(
      (f) =>
        affected.has("file:" + f.path) &&
        (f.contracts.length ||
          f.signals.includes("identity") ||
          f.signals.includes("tenancy")),
    );
    result = {
      status: "INFERRED",
      fingerprint: graph.fingerprint,
      affected: [key],
      potential,
      unknown: [
        ...graph.gaps,
        "Runtime calls and consumers outside the inspected scope",
      ],
      scenarios: potential.filter((v) => v.startsWith("scenario:")),
      reviewGrade: critical ? "G3" : "G2",
      regression: critical ? "broad" : "targeted",
      delta: graph.delta,
      stale: graph.stale,
      rollback:
        "Confirm compatibility of downstream contracts before restoration",
    };
    changes.push(
      db.change(
        "architecture/impact-reports/current.yaml",
        "Impact",
        "impact-report",
        result,
      ),
    );
  }
  if (o.execute) {
    enforce(db, "report.write", "impact");
    commit(db, changes, undefined, authorize);
    try {
      authorize();
    } catch {
      return { status: "RECORDED", sequence: db.seq, withheld: true };
    }
  } else {
    authorize();
  }
  return result;
}
