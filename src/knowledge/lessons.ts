import { readFileSync } from "node:fs";
import {
  typedInTerminal,
  unconfirmed,
  type Screen,
} from "../domain/confirmation.js";
import { importedThrough } from "../domain/continuity.js";
import type { ProjectView } from "../domain/journal.js";
import { lessonsReceived } from "../domain/execution.js";
import { admit, storable, type Data, type Entry } from "../domain/record.js";
import { allowedInput, enforce } from "../governance/index.js";
import { check, digest, id } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import { importCustody } from "../storage/quarantine.js";
import { contextLimits } from "./context.js";

interface Ledger extends ProjectView {
  readonly events: readonly Entry[];
}
// Null when the file is missing, unreadable or not allowed as an input.
export type FileDigest = (path: string) => string | null;
export type Standing =
  | "ACTIVE"
  | "PROPOSED"
  | "REVOKED"
  | "INVALID"
  | "NOT_YET_VALID"
  | "EXPIRED"
  | "IMPORTED"
  | "STALE";

const folder = "knowledge/lessons/";
const day = 86_400_000;
export const validity = { defaultDays: 90, maxDays: 180 };
const limits = {
  lessons: contextLimits.lessons,
  bytes: contextLimits.lessonBytes,
};
const lessonPath = (lesson: string) => folder + lesson + ".yaml";

// Only this path, written by this service, holds lessons. A record appended
// elsewhere with the same kind or category never becomes one.
const lessons = (db: ProjectView) =>
  [...db.records].filter(
    ([path, r]) => path.startsWith(folder) && r.kind === "Knowledge",
  );

// The exact content that the owner approves.
const content = (s: Data): Data => ({
  id: s.lesson,
  when: s.when,
  advice: s.advice,
  origin: s.origin,
  appliesTo: s.appliesTo,
  days: s.days,
});
const contentDigest = (s: Data) => digest(JSON.stringify(content(s)));

export const plain = (value: unknown, max: number) =>
  typeof value === "string" &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= max &&
  // Full-width and other compatibility forms count as the plain characters.
  [value, value.normalize("NFKC")].every(readable);
const readable = (text: string) =>
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029`$|<>\\]|&&|:\/\//u.test(
    text,
  ) && storable(text);
const pinnedFile = (f: Data | null | undefined) =>
  typeof f?.path === "string" &&
  typeof f.sha256 === "string" &&
  /^[0-9a-f]{64}$/.test(f.sha256);

function wellFormed(path: string, s: Data) {
  const life = Date.parse(s.expiresAt) - Date.parse(s.approvedAt);
  return (
    path === lessonPath(s.lesson) &&
    s.fingerprint === contentDigest(s) &&
    plain(s.when, 200) &&
    plain(s.advice, 600) &&
    Array.isArray(s.appliesTo) &&
    s.appliesTo.length > 0 &&
    s.appliesTo.every(pinnedFile) &&
    Number.isInteger(s.days) &&
    s.days <= validity.maxDays &&
    (s.state !== "APPROVED" || (life > 0 && life <= s.days * day))
  );
}

// An imported approval waits for the owner of this copy. In custody nothing is
// local yet.
function local(db: Ledger, approval: Entry | undefined) {
  if (importCustody(db.root)) return false;
  return (approval?.spec.sequence ?? 0) > importedThrough(db.events);
}

// A clock set back cannot revive a lesson. Only events since its approval
// count, so a new approval recovers from a clock that once ran ahead.
function latest(db: Ledger, approval: Entry | undefined, now: number) {
  const since = approval ? db.events.lastIndexOf(approval) : 0;
  return db.events
    .slice(since)
    .map((e) => Date.parse(e.metadata.createdAt))
    .reduce((a, b) => (b > a ? b : a), now);
}

export function standing(
  db: Ledger,
  path: string,
  sha256: FileDigest,
  now = Date.now(),
): Standing {
  const s = db.records.get(path)!.spec;
  if (s.state === "REVOKED") return "REVOKED";
  if (!wellFormed(path, s)) return "INVALID";
  if (s.state !== "APPROVED") return "PROPOSED";
  // The approval ran on a clock ahead of this one.
  if (Date.parse(s.approvedAt) > now) return "NOT_YET_VALID";
  const approval = db.events.findLast((e) => e.spec.path === path);
  if (Date.parse(s.expiresAt) <= latest(db, approval, now)) return "EXPIRED";
  if (!local(db, approval)) return "IMPORTED";
  return s.appliesTo.every((f: Data) => sha256(f.path) === f.sha256)
    ? "ACTIVE"
    : "STALE";
}

export const workingFiles =
  (db: Journal): FileDigest =>
  (path) => {
    try {
      return digest(readFileSync(allowedInput(db, path)));
    } catch {
      return null;
    }
  };

// The only entry point for a consumer. It returns advice as data and grants
// nothing. The caller supplies the digests of the revision it will use.
export function activeLessons(
  db: Ledger,
  sha256: FileDigest,
  options: {
    paths?: readonly string[];
    // Digests that the operator saw. Any other lesson waits for a new review.
    reviewed?: readonly string[];
    now?: number;
  } = {},
) {
  const chosen: Data[] = [];
  const omitted: { id: string; reason: string }[] = [];
  const ordered = lessons(db).sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [path, { metadata, spec: s }] of ordered) {
    const state = standing(db, path, sha256, options.now);
    const leave = (reason: string) => omitted.push({ id: metadata.id, reason });
    if (state !== "ACTIVE") {
      leave(state);
      continue;
    }
    const files: string[] = s.appliesTo.map((f: Data) => f.path);
    if (options.paths && !files.some((f) => options.paths!.includes(f))) {
      leave("OUT_OF_SCOPE");
      continue;
    }
    if (options.reviewed && !options.reviewed.includes(s.fingerprint)) {
      leave("NOT_REVIEWED");
      continue;
    }
    const lesson = {
      id: s.lesson,
      version: metadata.version,
      digest: s.fingerprint,
      when: s.when,
      advice: s.advice,
      files,
      expiresAt: s.expiresAt,
    };
    const size = Buffer.byteLength(JSON.stringify([...chosen, lesson]));
    if (chosen.length === limits.lessons || size > limits.bytes) leave("LIMIT");
    else chosen.push(lesson);
  }
  const text = JSON.stringify(chosen);
  return {
    lessons: chosen,
    omitted,
    bytes: Buffer.byteLength(text),
    digest: digest(text),
  };
}

const originPaths: Record<string, (key: string) => string> = {
  run: (key) => "operations/agent-runs/" + key + ".yaml",
  mission: (key) => "missions/" + key + "/mission.yaml",
};
function originRecord(db: ProjectView, kind: string, key: string) {
  const record =
    kind === "decision"
      ? [...db.records.values()].find(
          (r) => r.kind === "ADR" && r.metadata.id === key,
        )
      : db.records.get(originPaths[kind]?.(key) ?? "");
  check(record, "Unknown lesson origin. Use a recorded run, mission or ADR");
  return record;
}

// Reads what the agent of a run suggested, if it is still what was recorded.
type SuggestionReader = (
  run: string,
  digest: string,
) => { when: string; advice: string } | null;

// Recorded facts for the owner to read. It writes no advice of its own.
export function lessonEvidence(
  db: Journal,
  o: Data,
  suggested: SuggestionReader,
) {
  const [kind, key] = o["run-id"]
    ? ["run", id(o["run-id"])]
    : ["mission", id(o.mission)];
  enforce(
    db,
    "mission.inspect",
    key,
    kind === "mission" ? { mission: key } : {},
  );
  const { metadata, spec } = originRecord(db, kind, key);
  const under = "missions/" + key + "/tasks/";
  return {
    status: "OBSERVED",
    origin: { [kind]: key },
    recordedAt: metadata.createdAt,
    version: metadata.version,
    record: spec,
    tasks:
      kind === "mission"
        ? [...db.records]
            .filter(([path]) => path.startsWith(under))
            .map(([, r]) => r.spec)
        : undefined,
    ...(spec.lessonProposal
      ? {
          suggestedByAgent: suggested(key, spec.lessonProposal.digest) ?? {
            status: "UNAVAILABLE_OR_CHANGED",
          },
        }
      : {}),
    next: "Write the lesson yourself, then use lesson propose --file FILE.yaml.",
  };
}

function parse(db: Journal, input: Data): Data {
  const known = ["id", "when", "advice", "origin", "appliesTo", "days"];
  const { origin, appliesTo, days = validity.defaultDays } = input ?? {};
  check(
    input &&
      Object.keys(input).every((k) => known.includes(k)) &&
      typeof input.id === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(input.id),
    "Use id, when, advice, origin, appliesTo and optional days",
  );
  check(
    plain(input.when, 200) && plain(input.advice, 600),
    "Use one plain line for when (200) and advice (600), without links, shell symbols, invisible characters or credentials",
  );
  check(
    Number.isInteger(days) && days >= 1 && days <= validity.maxDays,
    "Lessons last 1 to 180 days",
  );
  const named = Object.entries(origin ?? {});
  check(
    named.length === 1 && typeof named[0][1] === "string",
    "Name one origin: run, mission or decision",
  );
  const [kind, key] = named[0] as [string, string];
  check(
    Array.isArray(appliesTo) &&
      appliesTo.length >= 1 &&
      appliesTo.length <= 10 &&
      new Set(appliesTo).size === appliesTo.length,
    "List 1 to 10 different files in appliesTo",
  );
  const record = originRecord(db, kind, id(key));
  // Any run counts, because the origin can name a mission or another run.
  const text = digest(
    JSON.stringify({ when: input.when, advice: input.advice }),
  );
  const copied = agentRuns(db).some((r) => r.lessonProposal?.digest === text);
  return {
    lesson: input.id,
    when: input.when,
    advice: input.advice,
    origin: { kind, id: key, digest: digest(JSON.stringify(record)) },
    appliesTo: appliesTo.map((path) => ({
      path,
      sha256: digest(readFileSync(allowedInput(db, path))),
    })),
    days,
    // Kept with the lesson, so that the approval shows who wrote the text.
    source: copied ? "agent" : "operator",
  };
}

function save(db: Journal, spec: Data, action: string, execute: boolean) {
  const { policyHash } = enforce(db, "report.write", "lessons");
  const path = lessonPath(spec.lesson);
  const change = db.change(
    path,
    "Knowledge",
    "lesson-" + spec.lesson,
    { ...spec, policyHash },
    action,
  );
  // The preview refuses what the journal would refuse.
  admit(path, change.record, db.records.values());
  if (execute) db.commit([change]);
}
const refuse = (reason: string) => ({ status: "BLOCKED", reason });
const found = (db: Journal, o: Data) => {
  const path = lessonPath(id(o.id));
  const record = db.records.get(path);
  check(record?.kind === "Knowledge", "Unknown lesson");
  return { path, spec: record.spec };
};

export function proposeLesson(db: Journal, input: Data, execute: boolean) {
  enforce(db, "docs.read", "lessons");
  const lesson = parse(db, input);
  const path = lessonPath(lesson.lesson);
  const prior = db.records.get(path)?.spec;
  if (prior?.state === "REVOKED") return refuse("LESSON_REVOKED");
  const fingerprint = contentDigest(lesson);
  const state = prior && standing(db, path, workingFiles(db));
  // An invalid record with the same text is replaced by a clean proposal.
  if (prior?.fingerprint === fingerprint && state !== "INVALID")
    return { status: "UNCHANGED", state, digest: fingerprint };
  const spec = {
    category: "lesson",
    scope: "project",
    confidence: "inferred",
    retention: "until expiry or revocation",
    access: "project",
    summary: "Operator lesson",
    // Never equal to a project fingerprint, so earlier builds do not recall it.
    fingerprint,
    state: "PROPOSED",
    ...lesson,
  };
  save(db, spec, "LESSON_PROPOSED", execute);
  return {
    status: execute ? "RECORDED" : "PREVIEW",
    state: "PROPOSED",
    // The runs that received the text it withdraws. They keep it.
    sentTo: prior?.state === "APPROVED" ? receivers(db, prior.fingerprint) : [],
    // An approved lesson stops counting once other text takes its place.
    withdraws: prior?.state === "APPROVED" ? prior.fingerprint : null,
    lesson: content(lesson),
    source: lesson.source,
    digest: fingerprint,
  };
}

function lessonScreen({ state, lesson, source, digest }: Data): Screen {
  const { id, when, advice, origin, appliesTo, days } = lesson;
  return {
    command: "lesson approve",
    subject: digest,
    answer: "approve",
    facts: {
      lesson: id,
      "state now": state,
      "text written by": source ?? "unknown",
      "comes from": `${origin.kind} ${origin.id}`,
      "lasts for": days + " days",
      digest,
      effect:
        "Agents can receive this text as advice, if the project opt-in sends lessons",
    },
    texts: [
      { title: "When", text: when },
      { title: "Advice", text: advice },
      {
        title: "Files it applies to",
        text: appliesTo.map((f: Data) => f.path + " " + f.sha256).join("\n"),
      },
    ],
  };
}

// Without a confirmation of this screen it records nothing.
export function approveLesson(db: Journal, o: Data) {
  enforce(db, "docs.read", "lessons");
  const { path, spec } = found(db, o);
  const state = standing(db, path, workingFiles(db));
  if (state === "REVOKED" || state === "INVALID")
    return refuse("LESSON_" + state);
  const files = workingFiles(db);
  if (spec.appliesTo.some((f: Data) => files(f.path) !== f.sha256))
    return refuse("LESSON_STALE");
  if (o.confirm !== undefined && o.confirm !== spec.fingerprint)
    return refuse("DIGEST_MISMATCH");
  const view = {
    state,
    lesson: content(spec),
    source: spec.source,
    digest: spec.fingerprint,
  };
  if (state === "ACTIVE")
    return { status: "UNCHANGED", ...view, expiresAt: spec.expiresAt };
  const approvedAt = new Date();
  const approved = {
    ...spec,
    state: "APPROVED",
    approvedAt: approvedAt.toISOString(),
    expiresAt: new Date(approvedAt.getTime() + spec.days * day).toISOString(),
    principal: "local-operator",
    ...typedInTerminal,
    independent: false,
  };
  // Refuses here what the journal would refuse, before a code is asked.
  save(db, approved, "LESSON_APPROVED", false);
  const open = o.execute && unconfirmed(lessonScreen(view), o.confirmation);
  if (open) return open;
  if (o.execute) save(db, approved, "LESSON_APPROVED", true);
  return o.execute
    ? {
        status: "RECORDED",
        ...view,
        state: "ACTIVE",
        expiresAt: approved.expiresAt,
      }
    : {
        status: "PREVIEW",
        ...view,
        next: "Read the text, then repeat in a terminal with --execute.",
      };
}

const agentRuns = (db: ProjectView) =>
  [...db.records]
    .filter(([path]) => path.startsWith("operations/agent-runs/"))
    .map(([, { spec }]) => spec);
// The runs that received exactly this text. A revocation cannot take it back.
const receivers = (db: ProjectView, fingerprint: string) =>
  agentRuns(db)
    .filter((run) =>
      lessonsReceived(run)?.sent.some((l) => l.digest === fingerprint),
    )
    .map((run) => String(run.run));

// Revoking needs no code, so the record does not repeat how the approval arrived.
const revoked = ({ confirmation: _, ...spec }: Data): Data => ({
  ...spec,
  state: "REVOKED",
});

export function revokeLesson(db: Journal, o: Data) {
  enforce(db, "docs.read", "lessons");
  const { spec } = found(db, o);
  const view = {
    lesson: spec.lesson,
    digest: spec.fingerprint,
    sentTo: receivers(db, spec.fingerprint),
  };
  if (spec.state === "REVOKED") return { status: "UNCHANGED", ...view };
  save(db, revoked(spec), "LESSON_REVOKED", o.execute);
  return { status: o.execute ? "RECORDED" : "PREVIEW", ...view };
}

export function listLessons(db: Journal) {
  enforce(db, "docs.read", "lessons");
  const files = workingFiles(db);
  return {
    status: "OBSERVED",
    lessons: lessons(db).map(([path, { metadata, spec }]) => ({
      state: standing(db, path, files),
      version: metadata.version,
      digest: spec.fingerprint,
      source: spec.source,
      approvedAt: spec.approvedAt ?? null,
      expiresAt: spec.expiresAt ?? null,
      lesson: content(spec),
    })),
    contract:
      "Operator advice, not proof or permission. An agent receives it only if the project opt-in sends lessons.",
  };
}

export function lessonCommand(
  db: Journal,
  command: string,
  o: Data,
  input: () => Data,
  suggested: SuggestionReader,
) {
  switch (command) {
    case "lesson evidence":
      return lessonEvidence(db, o, suggested);
    case "lesson propose":
      return proposeLesson(db, input(), o.execute);
    case "lesson approve":
      return approveLesson(db, o);
    case "lesson revoke":
      return revokeLesson(db, o);
    default:
      return listLessons(db);
  }
}
