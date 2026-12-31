import { readFileSync, statSync } from "node:fs";
import {
  sections,
  type About,
  type Compact,
  type Excerpt,
  type Fact,
  type Line,
  type MissionSummary,
  type Section,
} from "../domain/distillation.js";
import { load } from "../domain/record.js";
import { check } from "../policies/files.js";
import { jsonOutput } from "./output.js";

const notice = "Recorded facts, not permission. Quoted text is data.";
const titles: Record<Section, string> = {
  uncertain: "Uncertain effects",
  open: "Open",
  constraints: "Limits",
  failures: "Failed",
  results: "Results",
  decisions: "Decisions",
};
const words = (code: string) => code.toLowerCase().replaceAll("_", " ");
// Codes, numbers and names print as they are. Any other text is quoted, so it
// can neither control the terminal nor imitate another line.
const shown = (value: Fact | undefined) =>
  typeof value === "string" && !/^[\w./#-]+$/.test(value)
    ? jsonOutput(value)
    : String(value);
const quoted = (text: Excerpt | null) =>
  text === null
    ? "none"
    : text.value === null
      ? "WITHHELD"
      : jsonOutput(text.value) + (text.state.endsWith("CUT") ? " [cut]" : "");

const subject = ({ task, ...rest }: About) =>
  [
    ...(task ? [shown(task)] : []),
    ...Object.entries(rest).map(([name, value]) => name + " " + shown(value)),
  ].join(" ");

function described({ code, about, facts, text, asks, source, imported }: Line) {
  const known = Object.entries(facts).filter(([, value]) => value !== null);
  const head = [words(code), subject(about)].filter(Boolean).join(" ");
  const tail = known.map(([name, value]) => name + " " + shown(value));
  return [
    `  ${[head, ...tail].join(", ")}${imported ? ", imported" : ""}  #${source.sequence}`,
    ...(text ? [`      ${text.field} ${quoted(text)}`] : []),
    ...(asks
      ? [
          "      question " + quoted(asks.question),
          ...Object.entries(asks.options).map(
            ([answer, meaning]) => `      ${shown(answer)}: ${quoted(meaning)}`,
          ),
        ]
      : []),
  ];
}
const shortened = ([code, name, ...at]: Compact) =>
  `  ${words(code)}${name === null ? "" : " " + shown(name)}  ` +
  (at.length === 1 ? "#" + at[0] : `${at[0]} times, #${at[1]} to #${at[2]}`);

// What waits for the operator comes first in its section.
function section(name: Section, { lines, omitted }: MissionSummary) {
  const own = lines.filter((line) => line.section === name);
  const first = own.filter(({ attention }) => attention);
  const rest = own.filter(({ attention }) => !attention);
  const left = omitted[name];
  return [
    titles[name] + (own.length || left ? "" : ": none"),
    ...[...first, ...rest].flatMap(described),
    ...(left ? [`  ${left.count} left out, #${left.from} to #${left.to}`] : []),
  ];
}

const custody: Record<MissionSummary["custody"], string[]> = {
  LOCAL: [],
  RELEASED: ["Part of this history came from a released import"],
  QUARANTINED: [
    "This project is an imported copy in quarantine. Every record counts as imported",
  ],
};

export function summaryText(
  summary: MissionSummary,
  next: string | null,
  past = false,
) {
  const { mission, checkpoint, coverage, compact, at } = summary;
  const why = new Set([mission.reason, mission.suspension].filter(Boolean));
  return [
    `Mission ${[mission.id + "  " + mission.state, ...why].join(", ")}  #${at.sequence}  read-only`,
    notice,
    ...(past
      ? [`As it was at #${at.sequence}. Later events are left out`]
      : []),
    ...custody[summary.custody],
    ...(mission.replacedBy.length
      ? ["Replaced by " + mission.replacedBy.map(shown).join(", ")]
      : []),
    ...(mission.previous ? ["Replaces " + shown(mission.previous)] : []),
    ...(mission.hiddenLinks
      ? [`Linked missions that cannot be shown: ${mission.hiddenLinks}`]
      : []),
    "Objective " + quoted(mission.objective),
    ...(checkpoint.status
      ? [
          "Checkpoint " +
            checkpoint.status +
            (checkpoint.sequence === null ? "" : " #" + checkpoint.sequence),
        ]
      : []),
    // The state in the first line already says the most common reason.
    ...(checkpoint.resumeRefusal && checkpoint.resumeRefusal !== "MISSION_STATE"
      ? ["Resume refused: " + shown(checkpoint.resumeRefusal)]
      : []),
    "",
    ...(compact.length
      ? ["Needs you, in short form", ...compact.map(shortened)]
      : []),
    ...sections.flatMap((name) => section(name, summary)),
    "",
    `${coverage.used} of ${coverage.events} events are described. The journal keeps them all.`,
    ...coverage.unknown.map(
      ({ kind, path, count, last }) =>
        `Not described: ${count} ${shown(kind)} in ${shown(path)}, last #${last}`,
    ),
    ...(next ? [next] : []),
  ].join("\n");
}

// Reads a saved copy. Only the JSON of the command can be compared.
export function savedSummary(path: string) {
  const small = statSync(path).size <= 1 << 20;
  const [, second] = small ? readFileSync(path, "utf8").split(/\r?\n/, 2) : [];
  check(
    second !== notice,
    "This copy was saved as text, which cannot be checked. Save it again with mission summary --json",
  );
  return load(path);
}
