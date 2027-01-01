import {
  measured,
  sections,
  type Compact,
  type Line,
  type SummaryContent,
} from "../domain/distillation.js";

// The first class enters first. Each one gives its newest lines first.
const classes: readonly ((line: Line) => boolean)[] = [
  ({ section }) => section === "open",
  ({ code }) => ["REQUEST_CONSTRAINT", "NON_GOAL"].includes(code),
  ({ section, facts }) => section === "failures" && facts.later !== "COMPLETED",
  ({ code }) => ["DIFF_REJECTED", "DIFF_RETRY_ASKED"].includes(code),
  ({ section }) => section === "decisions",
  ({ section }) => section === "constraints",
  ({ section }) => section === "results",
  () => true,
];

const sequenceOf = ({ source }: Line) => source.sequence;

// What a reader still finds only in the journal, by section.
function omission(lines: readonly Line[]) {
  const omitted: SummaryContent["omitted"] = {};
  for (const section of sections) {
    const left = lines.filter((line) => line.section === section);
    if (!left.length) continue;
    const codes: Record<string, number> = {};
    for (const { code } of left) codes[code] = (codes[code] ?? 0) + 1;
    // Inside a section the lines follow their sequence.
    const [from, to] = [sequenceOf(left[0]), sequenceOf(left.at(-1)!)];
    omitted[section] = { count: left.length, codes, from, to };
  }
  return omitted;
}

// Required lines without text. The sequence leads to the whole fact. Denials of
// one action share an entry, because nothing else limits their number.
function compacted(lines: readonly Line[]): Compact[] {
  // Per action, how many and the sequences of the first and the last.
  const denied = new Map<string, [number, number, number]>();
  for (const line of lines)
    if (line.code === "DENIED") {
      const action = String(line.facts.action);
      const at = sequenceOf(line);
      const [count, first] = denied.get(action) ?? [0, at];
      denied.set(action, [count + 1, first, at]);
    }
  return [
    ...lines
      .filter(({ code }) => code !== "DENIED")
      .map((line): Compact => {
        const { code, about, facts } = line;
        const entry = [code, about.task ?? null, sequenceOf(line)] as const;
        return code === "TASK_ANSWERED" || code === "TASK_RESUME_WITHHELD"
          ? [...entry, String(facts.answer)]
          : [...entry];
      }),
    ...[...denied].map(([action, seen]): Compact => [
      ...(["DENIED", action] as const),
      ...seen,
    ]),
  ];
}

export type Fitted =
  | { content: SummaryContent }
  // The least that a summary of this mission takes.
  | { neededBytes: number };

// Keeps the content under its own limit. A required line is never left out.
export function fit(whole: SummaryContent): Fitted {
  const { limit, lines } = whole;
  const fits = (content: SummaryContent) => measured(content) <= limit;
  if (fits(whole)) return { content: whole };

  const required = lines.filter(({ attention }) => attention);
  const optional = lines.filter(({ attention }) => !attention);
  const full = { ...whole, lines: required, omitted: omission(optional) };
  const compact: SummaryContent = {
    ...full,
    ...{ form: "COMPACT", compact: compacted(required), lines: [] },
  };
  const base = fits(full) ? full : compact;
  if (!fits(base)) return { neededBytes: measured(base) };

  const chosen = new Set(base.lines);
  const withLines = (more: readonly Line[]): SummaryContent => {
    const shown = new Set([...chosen, ...more]);
    return {
      ...base,
      lines: lines.filter((line) => shown.has(line)),
      omitted: omission(optional.filter((line) => !shown.has(line))),
    };
  };
  let content = base;
  let rest = optional;
  for (const belongs of classes) {
    const newest = rest
      .filter(belongs)
      .toSorted((a, b) => sequenceOf(b) - sequenceOf(a));
    rest = rest.filter((line) => !belongs(line));
    // The most lines that fit. A line takes more room than its place in the
    // omission, so the size grows with the number of lines.
    let [least, most] = [0, newest.length];
    while (least < most) {
      const middle = Math.ceil((least + most) / 2);
      const next = withLines(newest.slice(0, middle));
      if (fits(next)) {
        least = middle;
        content = next;
      } else most = middle - 1;
    }
    for (const line of newest.slice(0, least)) chosen.add(line);
  }
  return { content };
}
