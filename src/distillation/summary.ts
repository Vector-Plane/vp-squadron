import { boundaries } from "../adapters/runner/programs.js";
import { replacedWithin, requestOf, successors } from "../assurance/history.js";
import { continuityView, suspension } from "../domain/continuity.js";
import {
  lineId,
  InconsistentSummary,
  seal,
  sections,
  type Counted,
  type Gap,
  type Line,
  type MissionSummary,
  type SummaryContent,
  type Unknown,
} from "../domain/distillation.js";
import { excerpt, type Sensitive } from "../domain/excerpt.js";
import { formed, optionName } from "../domain/names.js";
import type { Data, Entry } from "../domain/record.js";
import { digest } from "../policies/files.js";
import {
  blockers,
  interrupted,
  planned,
  reasonOf,
  reasons,
  sentences,
} from "./reasons.js";
import { fit } from "./budget.js";
import {
  type Context,
  type Draft,
  type Family,
  type Guidance,
  type History,
} from "./family.js";
import { counted, families } from "./rules.js";
import { eventsOf, folderOf, headerEvents } from "./sources.js";

// A change to a function needs a new version. A change to the declared part
// moves the digest by itself.
const version = "mission-summary/8";
export const rules = {
  version,
  digest: digest(
    JSON.stringify([
      version,
      sections,
      families.map(({ id, kind, path, lines, decision }) => [
        ...[id, kind, path, lines, decision ?? null],
      ]),
      counted,
      reasons,
      sentences,
      ...[boundaries, interrupted, blockers, planned],
    ]),
  ),
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function matcher(path: string, mission: string) {
  const parts = path
    .split(/(\{mission\}|\{item\}|\{any\})/)
    .map((part) =>
      part === "{mission}"
        ? escape(mission)
        : part === "{item}"
          ? "[^/]+"
          : part === "{any}"
            ? ".+"
            : escape(part),
    );
  return new RegExp("^" + parts.join("") + "$");
}

// Nothing can be said about a mission when one of these cannot be read.
const core = (path: string, mission: string) =>
  path.startsWith("operations/agent-runs/") ||
  new RegExp(
    "^missions/" +
      escape(mission) +
      "/(?:(?:mission|dag|loop|locks)\\.yaml$|tasks/)",
  ).test(path);

interface Fold {
  drafts: { family: Family; draft: Draft }[];
  coverage: SummaryContent["coverage"];
}
const restrictedEvent = ({ spec }: Entry) =>
  spec.record.metadata.classification === "RESTRICTED";
// A record that is restricted now is restricted in every earlier version too.
export function restrictedAsIn(
  records: History["records"],
  history: History,
): History {
  const hidden = new Set(
    [...records]
      .filter(([, r]) => r.metadata.classification === "RESTRICTED")
      .map(([path]) => path),
  );
  if (!hidden.size) return history;
  const events = history.events.map((event): Entry => {
    const { path, record } = event.spec;
    if (!hidden.has(path)) return event;
    const metadata = { ...record.metadata, classification: "RESTRICTED" };
    return {
      ...event,
      spec: { ...event.spec, record: { ...record, metadata } },
    };
  });
  const latest = events.map(({ spec }) => [spec.path, spec.record] as const);
  return { ...history, events, records: new Map(latest) };
}
// What the families and the header may read. A restricted record is only
// counted, whatever part of it a line would use.
const readable = ({ records, events, boundary }: History): History => ({
  records: new Map(
    [...records].filter(([, r]) => r.metadata.classification !== "RESTRICTED"),
  ),
  events: events.filter((e) => !restrictedEvent(e)),
  boundary,
});

// Puts each event of the mission in exactly one place.
function fold(events: Entry[], context: Context): Fold {
  const { mission } = context;
  const matching = <T extends { path: string }>(rows: readonly T[]) =>
    rows.map((row) => ({ row, test: matcher(row.path, mission) }));
  const [readers, silent] = [matching(families), matching(counted)];
  const find = <T extends { kind: string; decision?: string }>(
    rows: { row: T; test: RegExp }[],
    { path, record }: Data,
  ) =>
    rows.find(
      ({ row, test }) =>
        row.kind === record.kind &&
        (!row.decision || row.decision === record.spec.decision) &&
        test.test(path),
    )?.row;

  const open = events.filter((e) => !restrictedEvent(e));
  const byPath = new Map<string, Entry[]>();
  for (const event of open) {
    const versions = byPath.get(event.spec.path);
    if (versions) versions.push(event);
    else byPath.set(event.spec.path, [event]);
  }
  const used = new Set(headerEvents(context.history, mission));
  const drafts: Fold["drafts"] = [];
  const strange = new Set<Entry>();
  const read = new Set<Entry>();
  for (const versions of byPath.values()) {
    const family = find(readers, versions.at(-1)!.spec);
    if (!family) continue;
    const reading = family.read(versions, context);
    for (const event of versions) read.add(event);
    for (const event of reading.unknown ?? []) strange.add(event);
    for (const draft of reading.drafts) {
      drafts.push({ family, draft });
      for (const event of [draft.source, draft.origin, ...(draft.also ?? [])])
        if (event) used.add(event);
    }
  }

  const notExtracted: Record<Counted, number> = {
    EARLIER_VERSION: 0,
    ALLOWED: 0,
    ORDINARY_GATE: 0,
    REDUNDANT: 0,
    REFERENCE: 0,
    RESTRICTED: events.length - open.length,
  };
  const unknown = new Map<string, Unknown>();
  let shown = 0;
  for (const event of open) {
    const { path, record, sequence } = event.spec;
    const silence = find(silent, event.spec);
    if (!strange.has(event)) {
      if (used.has(event)) {
        shown++;
        continue;
      }
      if (read.has(event)) {
        notExtracted.EARLIER_VERSION++;
        continue;
      }
      if (silence) {
        notExtracted[silence.reason]++;
        continue;
      }
    }
    // The folder and the kind are enough to look for it.
    const folder = folderOf(path, mission);
    const key = folder + " " + record.kind;
    const seen = unknown.get(key) ?? {
      ...{ path: folder, kind: String(record.kind), count: 0, last: 0 },
    };
    unknown.set(key, { ...seen, count: seen.count + 1, last: sequence });
  }
  return {
    drafts,
    coverage: {
      events: events.length,
      used: shown,
      notExtracted,
      unknown: [...unknown.values()],
    },
  };
}

function lineOf(
  { family, draft }: Fold["drafts"][number],
  { mission, history }: Context,
  sensitive: Sensitive,
  limit: number,
): Line {
  const { code, about, facts, source, origin = source } = draft;
  const [section, attention] = family.lines[code];
  // Without a limit nothing is cut.
  const most = limit === Infinity ? limit : undefined;
  const text = draft.text && excerpt(draft.text.value, sensitive, most);
  const words = (value: unknown) => excerpt(value, sensitive);
  const { question, options } = draft.asks ?? {};
  const { sequence, digest: event, path, record } = source.spec;
  return {
    id: lineId(mission, code, about, origin),
    ...{ section, code, about, facts },
    ...(draft.text && text
      ? { text: { field: draft.text.field, ...text } }
      : {}),
    ...(options
      ? {
          asks: {
            question: words(question),
            options: Object.fromEntries(
              Object.entries(options).map(([key, value], i) => [
                optionName(key, i),
                words(value),
              ]),
            ),
          },
        }
      : {}),
    ...(attention ? { attention } : {}),
    ...(sequence <= history.boundary.through ? { imported: true } : {}),
    source: {
      ...{ sequence, event, record: path },
      version: record.metadata.version,
    },
    ...(origin === source
      ? {}
      : {
          origin: {
            sequence: origin.spec.sequence,
            event: origin.spec.digest,
          },
        }),
  };
}

function headerOf(
  context: Context,
  view: ReturnType<ReturnType<typeof continuityView>> | undefined,
  last: Entry | undefined,
  s: Sensitive,
  visible: Visible,
) {
  const { history, mission, named } = context;
  const { records } = history;
  const plan = records.get("missions/" + mission + "/mission.yaml")?.spec;
  const request = requestOf(records, mission);
  const before = request?.supersedes?.mission;
  const after = successors(records, mission);
  const linked = [...after, ...(before === undefined ? [] : [before])];
  const suspended = plan?.state === "SUSPENDED";
  const shown = (name: unknown): name is string =>
    formed(name, "name") !== null && visible(name as string);
  const cut = last && restrictedEvent(last) ? undefined : last;
  const checkpoint = cut === last ? view?.checkpoint : undefined;
  return {
    mission: {
      id: mission,
      state: plan ? String(plan.state) : "NOT_PLANNED",
      reason: reasonOf(plan?.reason, named).reason,
      suspension: suspended ? suspension(cut?.spec.record.spec) : null,
      revision: formed(plan?.revision, "revision"),
      fingerprint: formed(plan?.fingerprint, "digest"),
      objective: excerpt(request?.objective, s),
      replacedBy: after.filter(shown).toSorted(),
      previous: shown(before) ? before : null,
      hiddenLinks: linked.filter((name) => !shown(name)).length,
    },
    checkpoint: {
      status: checkpoint?.status ?? null,
      sequence: checkpoint?.sequence ?? null,
      reason: checkpoint?.reason ?? null,
      resumeRefusal: view?.resumeRefusal ?? null,
    },
  };
}

// Nothing is recorded about it, its plan or a call is restricted, or the
// required lines do not fit even in short form.
export type Refused =
  | { refused: "UNKNOWN_MISSION" }
  | { refused: "RESTRICTED_CORE_RECORD" }
  | { refused: "MANDATORY_LINES_EXCEED_LIMIT"; neededBytes: number };

// Whether the policy lets the reader inspect a linked mission.
export type Visible = (mission: string) => boolean;

function custodyOf({ through, importId }: History["boundary"]) {
  if (through === Infinity) return "QUARANTINED";
  return importId === undefined ? "LOCAL" : "RELEASED";
}

function consistent(ok: boolean, message: string) {
  if (!ok) throw new InconsistentSummary(message);
}

export function summarize(
  recorded: History,
  mission: string,
  limit: number,
  sensitive: Sensitive,
  visible: Visible,
  guidance: Guidance,
): MissionSummary | Refused {
  const history = restrictedAsIn(recorded.records, recorded);
  const events = eventsOf(history, mission);
  // A released import alone says nothing about this name.
  if (
    !events.some((e) => e.spec.action !== "CUSTODY_RELEASED") ||
    !events.some((e) => e.spec.path !== "discovery/inventory.yaml")
  )
    return { refused: "UNKNOWN_MISSION" };
  const hidden = events.filter(restrictedEvent);
  if (hidden.some((e) => core(e.spec.path, mission)))
    return { refused: "RESTRICTED_CORE_RECORD" };

  const checkpoints = events.filter((e) => e.spec.record.kind === "Checkpoint");
  const commits = new Map<string, Entry[]>();
  for (const event of events) {
    if (restrictedEvent(event)) continue;
    const { correlation } = event.spec;
    commits.set(correlation, [...(commits.get(correlation) ?? []), event]);
  }
  const tasks = new Set(
    events
      .filter((e) => e.spec.record.kind === "Task")
      .map((e) => formed(e.spec.record.spec.task, "item")),
  );
  const open = readable(history);
  // Use the same cut, including restricted records, as the checkpoint header.
  // Only the refusal flag reaches the task rules.
  const view = open.records.has("missions/" + mission + "/mission.yaml")
    ? continuityView(history)(mission)
    : undefined;
  const context: Context = {
    ...{ history: open, mission },
    resumeRefused: !view || view.resumeRefusal !== null,
    guidance,
    // A hidden successor may suppress a stale action without exposing its name.
    replaced: replacedWithin(history, mission),
    hiddenDecision: (path) =>
      history.records.get(path)?.metadata.classification === "RESTRICTED",
    together: (event) => commits.get(event.spec.correlation) ?? [event],
    restricted: (folder) =>
      events.some(
        (e) => restrictedEvent(e) && e.spec.path.startsWith(folder + "/"),
      ),
    named: (suffix) =>
      tasks.has(suffix) ||
      open.records.get("operations/agent-runs/" + suffix + ".yaml")?.spec
        .mission === mission,
  };
  const { drafts, coverage } = fold(events, context);
  const counts = Object.values(coverage.notExtracted);
  const strange = coverage.unknown.map(({ count }) => count);
  consistent(
    [coverage.used, ...counts, ...strange].reduce((a, b) => a + b) ===
      coverage.events,
    "Mission summary does not account for every event",
  );

  const lines = drafts
    .map((draft) => lineOf(draft, context, sensitive, limit))
    .toSorted(
      (a, b) =>
        sections.indexOf(a.section) - sections.indexOf(b.section) ||
        a.source.sequence - b.source.sequence ||
        (a.id < b.id ? -1 : 1),
    );
  consistent(
    new Set(lines.map(({ id }) => id)).size === lines.length,
    "Mission summary repeats a line",
  );
  const partial: Gap[] = [
    ...(strange.length ? (["UNKNOWN_RECORDS"] as const) : []),
    ...(hidden.length ? (["RESTRICTED_RECORDS"] as const) : []),
  ];
  const content: SummaryContent = {
    version: 1,
    kind: "MissionSummary",
    classification: "PRIVATE",
    rules,
    project: history.events[0].spec.digest,
    view: "MISSION",
    limit,
    custody: custodyOf(history.boundary),
    ...headerOf(context, view, checkpoints.at(-1), sensitive, visible),
    status: partial.length ? "PARTIAL" : "COMPLETE",
    ...{ form: "FULL", compact: [], lines, omitted: {}, partial, coverage },
  };
  const fitted = fit(content);
  return "content" in fitted
    ? seal(fitted.content, history.events.at(-1)!.spec)
    : { refused: "MANDATORY_LINES_EXCEED_LIMIT", ...fitted };
}
