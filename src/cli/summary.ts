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
function words(code: string, past: boolean) {
  if (code === "TASK_DECISION_WITHHELD")
    return past
      ? "decision withheld by current permissions"
      : "Current permissions prevent a decision on this task. Inspect mission status";
  if (code === "TASK_RESUME_WITHHELD")
    return past
      ? "answer recorded. Resume guidance withheld by current permissions"
      : "answer recorded. Resume guidance withheld by current permissions. Inspect mission status";
  return code.toLowerCase().replaceAll("_", " ");
}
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

function described(
  { code, about, facts, text, asks, source, imported }: Line,
  past: boolean,
) {
  const head = [words(code, past), subject(about)].filter(Boolean).join(" ");
  if (code === "TASK_DECISION_WITHHELD")
    return [`  ${head}${imported ? ", imported" : ""}  #${source.sequence}`];
  const known = Object.entries(facts).filter(
    ([name, value]) => value !== null && !(past && name === "next"),
  );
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
function shortened(entry: Compact, past: boolean) {
  const [code, name, at] = entry;
  const told = `  ${words(code, past)}${name === null ? "" : " " + shown(name)}`;
  if (code === "TASK_DECISION_WITHHELD") return `${told}  #${at}`;
  if (entry.length === 5)
    return `${told}  ${at} times, #${entry[3]} to #${entry[4]}`;
  const answer = entry.length === 4 ? ", answer " + shown(entry[3]) : "";
  return `${told}${answer}  #${at}`;
}

// What waits for the operator comes first in its section.
function section(
  name: Section,
  { lines, omitted }: MissionSummary,
  past: boolean,
) {
  const own = lines.filter((line) => line.section === name);
  const first = own.filter(({ attention }) => attention);
  const rest = own.filter(({ attention }) => !attention);
  const left = omitted[name];
  return [
    titles[name] + (own.length || left ? "" : ": none"),
    ...[...first, ...rest].flatMap((line) => described(line, past)),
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
    ...(summary.partial.includes("RESTRICTED_RECORDS")
      ? ["Restricted records are omitted. Check them before deciding."]
      : []),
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
      ? [
          "Resume refused: " +
            shown(checkpoint.resumeRefusal) +
            (checkpoint.resumeRefusal === "CHECKPOINT"
              ? " (the recovery point is not settled)"
              : checkpoint.resumeRefusal === "TASK_BLOCKED"
                ? " (a task is blocked)"
                : ""),
        ]
      : []),
    "",
    ...(compact.length
      ? [
          past ? "Earlier records, in short form" : "Needs you, in short form",
          ...compact.map((entry) => shortened(entry, past)),
        ]
      : []),
    ...sections.flatMap((name) => section(name, summary, past)),
    "",
    `${coverage.used} of ${coverage.events} events are described. The journal keeps them all.`,
    ...coverage.unknown.map(
      ({ kind, path, count, last }) =>
        `Not described: ${count} ${shown(kind)} in ${shown(path)}, last #${last}`,
    ),
    ...(next && !past ? [next] : []),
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
