import type { Delivery } from "../domain/delivery.js";
import type { Line, MissionSummary } from "../domain/distillation.js";
import type { ProjectView } from "../domain/journal.js";

export type Rule = "REPEATED_FAILURE" | "FIXED_AFTER_RETRY" | "CHECK_FIXED";
export interface Candidate {
  rule: Rule;
  // What the lines share: a reason, a task or a check.
  subject: string;
  lines: Pick<Line, "id" | "code" | "about" | "imported" | "source">[];
  // The text and the files are the work of a person. As it is here,
  // `lesson propose` refuses it.
  form: {
    id: string;
    when: string;
    advice: string;
    origin: { mission: string };
    appliesTo: string[];
  };
}

type Found = [subject: string, lines: Line[]];

function grouped(lines: readonly Line[], key: (line: Line) => unknown) {
  const groups = new Map<string, Line[]>();
  for (const line of lines) {
    const name = key(line);
    if (typeof name !== "string") continue;
    groups.set(name, [...(groups.get(name) ?? []), line]);
  }
  return [...groups];
}

// Reasons that this version does not know can differ, so they are no pair.
function repeatedFailures(attempts: readonly Line[]): Found[] {
  const failed = attempts.filter(({ section }) => section === "failures");
  return grouped(failed, ({ facts }) =>
    facts.reason === "UNLISTED_REASON" ? null : facts.reason,
  ).filter(([, lines]) => {
    const { about } = lines[0];
    return lines.some(
      (line) =>
        line.about.task !== about.task || line.about.attempt !== about.attempt,
    );
  });
}

const refused = [
  "RUN_FAILED",
  "TASK_FAILED",
  "DIFF_REJECTED",
  "DIFF_RETRY_ASKED",
];
const accepted = ["DIFF_ACCEPTED", "TASK_COMPLETED"];

function fixedAfterRetry(attempts: readonly Line[]): Found[] {
  return grouped(attempts, ({ about }) => about.task).flatMap(
    ([task, lines]): Found[] => {
      const good = lines.findLast(({ code }) => accepted.includes(code));
      if (!good) return [];
      const before = lines.filter(
        ({ code, about }) =>
          refused.includes(code) && about.attempt! < good.about.attempt!,
      );
      return before.length ? [[task, [...before, good]]] : [];
    },
  );
}

// The line of a delivery does not name the checks that passed, but the record
// behind it does. A revert says nothing about the change that failed.
function checksFixed(lines: readonly Line[], { records }: ProjectView) {
  const runs = lines.flatMap((line) => {
    const { record } = line.source;
    if (!record.startsWith("operations/deliveries/")) return [];
    const { kind, checks } = records.get(record)!.spec as Delivery;
    // An imported record can lack the list.
    if (kind !== "CHANGE" || !Array.isArray(checks)) return [];
    const failed = line.code === "CHECK_FAILED";
    return checks
      .filter(({ id, status }) =>
        failed ? id === line.about.check : status === "PASSED",
      )
      .map(({ id, ended }) => ({ id, failed, line, at: Date.parse(ended) }));
  });
  const names = new Set(runs.filter((r) => r.failed).map(({ id }) => id));
  return [...names].flatMap((name): Found[] => {
    const own = runs.filter(({ id }) => id === name);
    const good = own.findLast(({ failed }) => !failed);
    if (!good) return [];
    const before = own.filter(({ failed, at }) => failed && at < good.at);
    return before.length
      ? [[name, [...before.map(({ line }) => line), good.line]]]
      : [];
  });
}

// Recorded facts that may deserve a lesson, from the lines of a summary and
// never from text. It proposes nothing: a person decides and writes.
export function candidates(
  { mission, lines }: Pick<MissionSummary, "mission" | "lines">,
  db: ProjectView,
): Candidate[] {
  const ordered = lines.toSorted(
    (a, b) => a.source.sequence - b.source.sequence,
  );
  const attempts = ordered.filter(({ about }) => about.task && about.attempt);
  const found: Record<Rule, Found[]> = {
    REPEATED_FAILURE: repeatedFailures(attempts),
    FIXED_AFTER_RETRY: fixedAfterRetry(attempts),
    CHECK_FIXED: checksFixed(ordered, db),
  };
  return Object.entries(found).flatMap(([rule, groups]) =>
    groups.map(([subject, group]) => ({
      rule: rule as Rule,
      subject,
      lines: group.map(({ id, code, about, imported, source }) => ({
        ...{ id, code, about, source },
        ...(imported ? { imported } : {}),
      })),
      form: {
        ...{ id: "", when: "", advice: "" },
        origin: { mission: mission.id },
        appliesTo: [],
      },
    })),
  );
}
