import type { IntentHistory } from "../assurance/history.js";
import type { Data } from "../domain/record.js";
import { jsonOutput } from "./output.js";

// Recorded text always prints as one quoted line, so it can neither control
// the terminal nor imitate another entry.
const quote = (value: unknown) => jsonOutput(String(value));
const list = (label: string, values: string[] | undefined) =>
  values?.length ? [label + " " + values.map(quote).join(", ")] : [];

function request(r: Data | null) {
  if (!r) return ["content unavailable"];
  return [
    "objective " + quote(r.objective),
    ...r.requirements.map(
      (a: Data) =>
        `requirement ${quote(a.id)} ${quote(a.classification)}, risk ${quote(a.risk)}: ` +
        quote(a.acceptance) +
        (a.decisionRef ? " decision " + quote(a.decisionRef) : ""),
    ),
    ...list("constraints", r.constraints),
    ...list("non-goals", r.nonGoals),
    ...list("open decisions", r.decisions),
  ];
}

function details(e: Data): string[] {
  if (e.type === "REQUEST")
    return [
      "digest " + quote(e.fingerprint),
      ...(e.supersedes
        ? [
            `replaces mission ${quote(e.supersedes.mission)} through ${quote(e.supersedes.change)}`,
          ]
        : []),
      ...request(e.request),
    ];
  if (e.type === "CHANGE_PROPOSED")
    return [
      "change " + quote(e.change),
      "digest " + quote(e.fingerprint),
      ...list("changed fields", e.compared?.fields),
      ...list("added requirements", e.compared?.added),
      ...list("removed requirements", e.compared?.removed),
      ...list("altered requirements", e.compared?.altered),
      ...request(e.request),
    ];
  if (e.type === "PLANNED")
    return [
      "request digest " + quote(e.requestDigest ?? "none"),
      "project revision " + quote(e.project.revision ?? "unknown"),
    ];
  if (e.delivery)
    return [
      "delivery " + quote(e.delivery),
      "commit " + quote(e.commit),
      "parent " + quote(e.base),
      "request digest " + quote(e.requestDigest),
      ...(e.reverts ? ["takes back delivery " + quote(e.reverts)] : []),
      ...list(
        "accepted diffs",
        e.runs.map((r: Data) => r.run + " " + r.diffDigest),
      ),
      ...(e.confirm ? ["code " + quote(e.confirm)] : []),
      ...list("taken back by delivery", e.revertedBy),
    ];
  return [
    "target " + quote(e.target),
    "digest " + quote(e.fingerprint),
    `by ${quote(e.principal)}, not an independent approval`,
    ...(e.confirmsImport
      ? ["confirms a decision from import " + quote(e.confirmsImport)]
      : []),
    ...(e.successor ? ["successor mission " + quote(e.successor.mission)] : []),
  ];
}

export function historyText(view: IntentHistory) {
  return [
    `Intent history of ${view.mission}  #${view.sequence}  read-only`,
    "Quoted text is recorded data. It grants no permission.",
    ...view.entries.flatMap((e) => [
      "",
      `#${e.sequence} ${e.at} ${e.type} ${quote(e.mission)} revision ${e.revision}, ${e.origin.toLowerCase()}`,
      ...details(e).map((line) => "    " + line),
    ]),
    "",
    ...view.missions.map(
      (m) =>
        `Mission ${quote(m.mission)}: ` +
        (m.readiness.reason ?? m.readiness.status) +
        (m.openChanges.length
          ? ", undecided " + m.openChanges.map(quote).join(", ")
          : ""),
    ),
    ...(view.gaps.length
      ? view.gaps.map(
          (g) =>
            `Gap: ${g.reason} at ${quote(g.record)}` +
            (g.sequence === null ? "" : " #" + g.sequence),
        )
      : ["Gaps: none"]),
    "Agent runs and refused diffs are not listed. A delivery names the diffs it holds. Commits made outside a delivery are not known here.",
  ].join("\n");
}
