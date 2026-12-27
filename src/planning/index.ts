import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import type { Journal, Change } from "../storage/journal.js";
import type { Data } from "../domain/record.js";
import { audit, decide, policy } from "../governance/index.js";
import { digest, pkg, safe } from "../policies/files.js";
import { Backlog, createItem, measure, requirePlan } from "./domain.js";

import type { Item, Sprint, PlanningView } from "./contracts.js";
const ajv = new Ajv({ strict: true });
const schema = <T>(name: string) =>
  ajv.compile<T>(
    JSON.parse(
      readFileSync(
        safe(pkg, "schemas/planning-" + name + ".schema.json"),
        "utf8",
      ),
    ),
  );
const command = schema<Data>("command"),
  item = schema<Item>("item"),
  sprint = schema<Sprint>("sprint");
const root = "operations/planning/";
const row = (kind: string, key: string) => root + kind + "s/" + key + ".yaml";
const plain = (a: unknown): unknown =>
  Array.isArray(a)
    ? a.map(plain)
    : a && typeof a === "object"
      ? Object.fromEntries(
          Object.entries(a)
            .sort(([k], [l]) => k.localeCompare(l))
            .map(([k, v]) => [k, plain(v)]),
        )
      : a;
function inspect(db: Journal) {
  db.current();
  for (const name of [
    "center.read",
    "mission.inspect",
    "conformance.read",
    "data.read",
  ])
    requirePlan(
      decide(db, name, "planning").decision === "ALLOW",
      "Planning read restricted by policy",
      403,
    );
  const items = new Map<string, Item>(),
    sprints = new Map<string, Sprint>(),
    evidence = new Set<string>();
  for (const [path, r] of db.records) {
    if (r.kind === "Evidence" && r.metadata.classification !== "RESTRICTED")
      evidence.add(r.metadata.id);
    if (!path.startsWith(root)) continue;
    requirePlan(
      r.kind === "Operation" &&
        r.metadata.classification === "PRIVATE" &&
        r.spec.version === 1,
      "Incompatible planning history",
    );
    const v = r.spec.value;
    if (path.startsWith(root + "items/")) {
      requirePlan(
        item(v) && row("item", v.key) === path,
        "Invalid item record",
      );
      items.set(v.key, v);
    } else if (path.startsWith(root + "sprints/")) {
      requirePlan(
        sprint(v) && row("sprint", v.key) === path,
        "Invalid sprint record",
      );
      sprints.set(v.key, v);
    }
  }
  return new Backlog(items, sprints, evidence);
}
function writers(db: Journal) {
  return ["mission.plan", "report.write"].map((name) =>
    decide(db, name, "planning"),
  );
}

export function planningCommand(db: Journal, body: Data) {
  const board = inspect(db);
  requirePlan(
    command(body) && JSON.stringify(body).length <= 2048,
    "Invalid planning command",
    400,
  );
  const grants = writers(db);
  requirePlan(
    grants.every((g) => g.decision === "ALLOW"),
    "Planning write restricted by policy",
    403,
  );
  const path = row("request", body.id),
    before = db.records.get(path),
    requestHash = digest(JSON.stringify(plain(body)));
  if (before) {
    requirePlan(
      before.spec.requestHash === requestHash,
      "Request identity already used",
    );
    return { status: "RECORDED", sequence: db.seq, replayed: true };
  }
  requirePlan(
    body.sequence === db.seq,
    "Journal changed. Refresh before acting.",
  );
  const now = new Date().toISOString(),
    batch: Change[] = [];
  const add = (kind: "item" | "sprint", value: Item | Sprint) => {
    requirePlan(
      (kind === "item" ? item : sprint)(value),
      "Invalid planning fields",
      400,
    );
    batch.push(
      db.change(
        row(kind, value.key),
        "Operation",
        "planning-" + kind + "-" + value.key,
        { version: 1, steps: [body.action], value, request: body.id },
        kind === "item" ? "WORKITEM_UPDATED" : "SPRINT_UPDATED",
      ),
    );
  };
  if (body.action === "sprint" || body.action === "retro")
    add("sprint", board.sprint(body));
  else if (body.action === "create" || body.action === "import") {
    for (const spec of body.action === "create" ? [body] : body.items) {
      const v = createItem(
        spec,
        now,
        body.action === "create" ? "operator" : "import",
      );
      board.insert(v);
      add("item", v);
    }
  } else add("item", board.revise(body, now));
  board.inspect(policy(db).maxParallel);
  const fresh = writers(db);
  requirePlan(
    fresh.every(
      (g, i) => g.decision === "ALLOW" && g.policyHash === grants[i].policyHash,
    ),
    "Policy changed. Refresh before acting.",
    403,
  );
  // Journal checks the sequence and excludes an active writer inside BEGIN IMMEDIATE.
  db.commit([
    ...fresh.map((g) => audit(db, g)),
    ...batch,
    db.change(
      path,
      "Operation",
      "planning-request-" + body.id,
      {
        version: 1,
        steps: [body.action],
        requestHash,
        decisions: fresh.map((g) => g.id),
      },
      "PLANNING_RECORDED",
    ),
  ]);
  return { status: "RECORDED", sequence: db.seq, replayed: false };
}

export function planningView(db: Journal): PlanningView {
  const board = inspect(db),
    graph = board.inspect(policy(db).maxParallel);
  const writable =
    writers(db).every((g) => g.decision === "ALLOW") && !db.readOnly;
  const items = [...board.items.values()];
  const history: PlanningView["history"] = [];
  const flow: {
    at: string;
    sequence: number;
    metrics: ReturnType<typeof measure>;
  }[] = [];
  const past = new Map<string, Item>();
  for (const ev of db.events) {
    if (!ev.spec.path.startsWith(root + "items/")) continue;
    const record = ev.spec.record,
      v = record.spec.value;
    requirePlan(
      record.metadata.classification === "PRIVATE" && item(v),
      "Invalid planning history",
    );
    past.set(v.key, v);
    const tick = { at: record.metadata.createdAt, sequence: ev.spec.sequence };
    history.push({ ...tick, key: v.key, state: v.state });
    flow.push({ ...tick, metrics: measure([...past.values()]) });
  }
  const by = (kind: string) =>
    [...db.records.values()].filter(
      (v) => v.kind === kind && v.metadata.classification !== "RESTRICTED",
    );
  const safeId = (s: unknown) =>
    typeof s === "string" && /^[A-Za-z0-9][\w.-]{0,79}$/.test(s)
      ? s
      : "UNKNOWN";
  const safeState = (s: unknown) =>
    typeof s === "string" && /^[A-Z_]{2,50}$/.test(s) ? s : "UNKNOWN";
  const summary = (kind: string) =>
    by(kind)
      .slice(-80)
      .map((r) => ({
        id: safeId(r.metadata.id),
        status: safeState(r.spec.status),
        at: r.metadata.createdAt,
      }));
  return {
    version: 1,
    sequence: db.seq,
    writable,
    graph,
    metrics: measure(items),
    history: history.slice(-100),
    flow: flow.slice(-100),
    truncated: history.length > 100,
    items: items.map((v) => ({
      ...v,
      version: db.records.get(row("item", v.key))!.metadata.version,
      allowed: writable ? board.moves(v) : [],
      editable: writable && board.editable(v),
      blockedBy: board.blockers(v),
    })),
    sprints: [...board.sprints.values()].map((s) => ({
      ...s,
      metrics: measure(items.filter((v) => v.sprint === s.key)),
    })),
    execution: by("Task")
      .slice(-100)
      .map((r) => ({
        id: safeId(r.metadata.id),
        state: safeState(r.spec.state),
        mission: safeId(r.spec.mission),
        at: r.metadata.createdAt,
      })),
    gates: summary("Gate"),
    approvals: summary("Approval"),
    evidence: summary("Evidence"),
  };
}
