import type { Fact, MissionSummary } from "../domain/distillation.js";
import { withheld } from "../governance/index.js";

// What a summary takes from Git.
const facts = ["commit", "base"];
const hide = (value: Fact) => (value === null ? null : withheld);

// The summary as a reader without Git permission sees it. Its digests stay those
// of the whole content, so they still show every change.
export const withoutCommits = (summary: MissionSummary): MissionSummary => ({
  ...summary,
  mission: { ...summary.mission, revision: hide(summary.mission.revision) },
  lines: summary.lines.map((line) => ({
    ...line,
    facts: Object.fromEntries(
      Object.entries(line.facts).map(([name, value]) => [
        name,
        facts.includes(name) ? hide(value) : value,
      ]),
    ),
  })),
});

// Also asked of a saved copy, whose lines can be anything.
export const lacksCommits = ({ mission, lines }: MissionSummary) =>
  mission.revision === withheld ||
  (Array.isArray(lines) &&
    lines.some((line) =>
      facts.some((name) => line?.facts?.[name] === withheld),
    ));
