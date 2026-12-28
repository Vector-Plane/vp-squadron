import { standaloneMail } from "../collaboration/mail.js";
import type { DatabaseSync } from "node:sqlite";
import { missionPassport } from "../assurance/passport.js";
import { questions, type DecisionCommand } from "../collaboration/decision.js";
import { enforce } from "../governance/index.js";
import { check, digest } from "../policies/files.js";
import type { Journal } from "./journal.js";

const hash = (data: unknown) => digest(JSON.stringify(data));
const blocked = (reason: string) => ({ status: "BLOCKED", reason });
const limits = {
  routing: "LOCAL_TRIAGE_ONLY",
  actor: "UNVERIFIED_LOCAL_OPERATOR",
  presence: "UNKNOWN",
  formalApproval: false,
  executionAuthorized: false,
  resume: "NOT_EXECUTED",
  externalEffects: "NONE",
  ...standaloneMail,
} as const;

const windowSize = 100;
function summary(items: readonly { state: string }[], truncated: boolean) {
  return {
    status: "OBSERVED",
    scope: "local",
    readOnly: true,
    ...limits,
    authority: "NOT_ESTABLISHED",
    membership: "UNVERIFIED",
    grants: "NOT_EVALUATED",
    window: { limit: windowSize, observed: items.length, truncated },
    counts: {
      requested: items.filter((item) => item.state === "REQUESTED").length,
      answered: items.filter((item) => item.state === "ANSWERED").length,
      invalidated: items.filter((item) => item.state === "INVALIDATED").length,
    },
  };
}

// One request event, at most one advisory disposition. The owner-local
// notification is readable by the inbox only. It has no sendable address.
const events = `CREATE TABLE consultation_events(
 id TEXT NOT NULL, version INTEGER NOT NULL, mission TEXT NOT NULL,
 task TEXT NOT NULL, topic TEXT NOT NULL, digest TEXT NOT NULL,
 action TEXT NOT NULL, occurred TEXT NOT NULL, PRIMARY KEY(id,version),
 CHECK((version=1 AND action='request') OR
 (version=2 AND action IN ('clarify','defer','abstain')))
) STRICT`;
const outbox = `CREATE TABLE consultation_outbox(
 id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('PENDING','CLOSED')),
 email TEXT NOT NULL CHECK(email='SUPPRESSED')
) STRICT`;

function installed(sql: DatabaseSync) {
  const schema = sql
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE lower(tbl_name) IN ('consultation_events','consultation_outbox') AND sql IS NOT NULL",
    )
    .all();
  if (!schema.length) return false;
  check(
    schema.length === 2 &&
      [events, outbox].every((q) => schema.some((row) => row.sql === q)),
    "Incompatible consultation schema",
  );
  return true;
}

export function consult(
  db: Journal,
  sql: DatabaseSync,
  command: DecisionCommand,
  custody: string,
) {
  const { mission, execute } = command;
  const authorize = (action: "data.read" | "report.write") =>
    enforce(db, action, mission, { mission }).policyHash;
  const initial = authorize("data.read");
  const changed = "Consultation policy changed";
  if (execute) check(authorize("report.write") === initial, changed);
  const revalidate = () => {
    check(authorize("data.read") === initial, changed);
    if (execute) check(authorize("report.write") === initial, changed);
    return initial;
  };
  const result = consultAuthorized(db, sql, command, custody, revalidate);
  // Throw inside Journal.transaction so a failed final check rolls back
  // pending changes as well as withholding the result.
  revalidate();
  return result;
}

function consultAuthorized(
  db: Journal,
  sql: DatabaseSync,
  command: DecisionCommand,
  custody: string,
  revalidate: () => string,
) {
  const { mission, execute } = command;
  const view = missionPassport(db, mission);
  const p = view.passport;
  if (!p) return blocked(view.reason ?? "MISSION_UNAVAILABLE");
  check(revalidate() === p.policyHash, "Mismatched passport policy");
  const scope = [
    2,
    custody,
    db.root,
    db.events[0].spec.digest,
    db.records.get("manifest.yaml")?.spec.project,
    mission,
    p.subject,
    p.requirements,
    p.policyHash,
  ];
  const stale =
    p.subject.comparison === "STALE" ||
    p.inventory.limits.includes("NESTED_SCOPE_EXCLUDED") ||
    (p.subject.target.revision !== null &&
      p.subject.target.revision !== p.subject.observed.revision) ||
    p.requirements.comparison === "STALE" ||
    (p.plannedPolicyHash !== null && p.plannedPolicyHash !== p.policyHash);
  const tasks = new Map(p.tasks.map((t) => [t.task, t]));
  const reference = (task: string, topic: string) => {
    const info = tasks.get(task);
    if (!info || !questions.has(topic)) return null;
    const digest = hash([...scope, info, topic, questions.get(topic)]);
    return {
      id: hash(["consultation", digest]),
      digest,
      mission,
      task,
      topic,
      question: questions.get(topic),
    };
  };
  const ready = installed(sql);
  const request =
    command.kind === "request" ? reference(command.task, command.topic) : null;
  if (command.kind === "request") {
    if (!request) return blocked("TASK_OR_TOPIC_UNAVAILABLE");
    if (stale) return blocked("STALE_SUBJECT");
    if (!execute)
      return {
        status: "DRY_RUN",
        ...limits,
        ...request,
        readOnly: true,
        subject: p.subject.comparison,
      };
    if (command.digest !== request.digest)
      return blocked("STALE_OR_MISMATCHED_DIGEST");
    if (!ready) {
      revalidate();
      sql.exec(events);
      sql.exec(outbox);
    }
  } else if (!ready) {
    if (command.kind === "inbox" && command.summary) return summary([], false);
    return command.kind === "inbox"
      ? { status: "OBSERVED", ...limits, mission, readOnly: true, items: [] }
      : blocked("CONSULTATION_UNAVAILABLE");
  }

  const byId = command.kind !== "inbox";
  const ref =
    command.kind === "request"
      ? request!.id
      : command.kind === "inbox"
        ? null
        : command.id;
  const rows = sql
    .prepare(
      `SELECT r.id,r.task,r.topic,r.digest,
    o.status,o.email,a.action,
    (a.mission=r.mission AND a.task=r.task AND a.topic=r.topic AND a.digest=r.digest) AS paired
    FROM consultation_events r
    LEFT JOIN consultation_outbox o ON o.id=r.id
    LEFT JOIN consultation_events a ON a.id=r.id AND a.version=2
    WHERE r.mission=? AND r.version=1 AND (? IS NULL OR r.id=?)
    ORDER BY r.rowid DESC LIMIT ?`,
    )
    .all(mission, ref, ref, windowSize + 1);
  const items = rows.slice(0, windowSize).map((row) => {
    const task = String(row.task),
      topic = String(row.topic),
      action = row.action;
    const current = reference(task, topic);
    const invalid = stale || !current || current.digest !== row.digest;
    check(
      /^[a-f0-9]{64}$/.test(String(row.digest)) &&
        hash(["consultation", row.digest]) === row.id &&
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(task) &&
        !!current &&
        (!action || row.paired === 1) &&
        row.email === "SUPPRESSED" &&
        row.status === (action ? "CLOSED" : "PENDING") &&
        (!action || ["clarify", "defer", "abstain"].includes(String(action))),
      "Invalid consultation",
    );
    // Preserve the journal and validate its relationships above. A stale
    // row must not disclose its original scope or even whether it was answered.
    if (invalid)
      return {
        mission,
        state: "INVALIDATED" as const,
        version: null,
        action: null,
        notification: "SUPPRESSED",
        email: "SUPPRESSED",
      };
    return {
      id: row.id,
      digest: row.digest,
      mission,
      task,
      topic,
      question: questions.get(topic),
      version: action ? 2 : 1,
      state: action ? ("ANSWERED" as const) : ("REQUESTED" as const),
      action,
      notification: row.status,
      email: row.email,
    };
  });
  if (!byId && command.summary) return summary(items, rows.length > windowSize);
  if (!byId)
    return {
      status: "OBSERVED",
      ...limits,
      mission,
      readOnly: true,
      items,
      truncated: rows.length > windowSize,
    };
  const item = items[0];
  if (command.kind === "inspect")
    return item
      ? { status: "OBSERVED", ...limits, ...item, readOnly: true }
      : blocked("CONSULTATION_UNAVAILABLE");
  if (item?.state === "INVALIDATED") return blocked("STALE_SUBJECT");
  const receipt = { status: "RECORDED", ...limits };
  const now = new Date().toISOString();
  if (command.kind === "request" && request) {
    if (item) return { ...receipt, ...item, replayed: true };
    revalidate();
    sql
      .prepare(
        "INSERT INTO consultation_events VALUES (?,1,?,?,?,?,'request',?)",
      )
      .run(
        request.id,
        mission,
        request.task,
        request.topic,
        request.digest,
        now,
      );
    sql
      .prepare(
        "INSERT INTO consultation_outbox VALUES (?,'PENDING','SUPPRESSED')",
      )
      .run(request.id);
    return {
      ...receipt,
      ...request,
      replayed: false,
      version: 1,
      state: "REQUESTED",
      notification: "PENDING",
      email: "SUPPRESSED",
    };
  }
  if (command.kind !== "respond" || !item)
    return blocked("CONSULTATION_UNAVAILABLE");
  if (item.version === 2)
    return item.action === command.action
      ? { ...receipt, ...item, replayed: true }
      : blocked("VERSION_CONFLICT");
  revalidate();
  sql
    .prepare("INSERT INTO consultation_events VALUES (?,2,?,?,?,?,?,?)")
    .run(
      command.id,
      mission,
      item.task,
      item.topic,
      item.digest,
      command.action,
      now,
    );
  check(
    sql
      .prepare(
        "UPDATE consultation_outbox SET status='CLOSED' WHERE id=? AND status='PENDING'",
      )
      .run(command.id).changes === 1,
    "Stale notification",
  );
  return {
    ...receipt,
    ...item,
    state: "ANSWERED",
    action: command.action,
    version: 2,
    notification: "CLOSED",
    replayed: false,
  };
}
