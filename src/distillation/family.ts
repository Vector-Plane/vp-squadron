import type { importBoundary } from "../assurance/history.js";
import type { About, Fact, Section } from "../domain/distillation.js";
import type { MissionJournal } from "../domain/journal.js";
import type { Data, Entry } from "../domain/record.js";
import type { Named } from "./reasons.js";

// All that the extraction reads. The import boundary comes from a marker
// outside the journal, so the caller resolves it and passes it as data.
export interface History extends Pick<MissionJournal, "records" | "events"> {
  readonly boundary: ReturnType<typeof importBoundary>;
}

export interface Draft {
  code: string;
  about: About;
  facts: Record<string, Fact>;
  text?: { field: string; value: unknown };
  // The event that gives the present fact, and the one where it began.
  source: Entry;
  origin?: Entry;
  // Other events that the line rests on.
  also?: Entry[];
}
export interface Reading {
  drafts: Draft[];
  // Versions in a state that no rule describes.
  unknown?: Entry[];
}
export interface Context {
  history: History;
  mission: string;
  // The events of the mission that one commit wrote, this one included.
  together(event: Entry): readonly Entry[];
  named: Named;
}
export interface Family {
  id: string;
  kind: string;
  // {mission} is the name of the mission and {item} is any one segment.
  path: string;
  // Lines it can give. The boolean marks those that are never dropped.
  lines: Readonly<Record<string, readonly [Section, attention: boolean]>>;
  // Receives every version of one record, oldest first.
  read(versions: Entry[], context: Context): Reading;
}

export const specOf = (event: Entry): Data => event.spec.record.spec;

// Where the unbroken stretch that ends in the last version began.
export function began(versions: Entry[], same: (spec: Data) => boolean) {
  let first = versions.at(-1)!;
  for (const event of versions.toReversed()) {
    if (!same(specOf(event))) break;
    first = event;
  }
  return first;
}
// The versions that enter a state, not those that repeat it.
export const entering = (versions: Entry[], ...states: string[]) =>
  versions.filter((event, i) => {
    const { state } = specOf(event);
    return (
      states.includes(state) && (!i || specOf(versions[i - 1]).state !== state)
    );
  });

// An imported journal can hold any text in a field that the product fills with
// a digest or a name. Only the expected form is shown.
export const forms = {
  // A project outside Git has that word.
  revision: /^(?:[0-9a-f]{40}|[0-9a-f]{64}|UNVERSIONED)$/,
  digest: /^[0-9a-f]{64}$/,
  run: /^run-[0-9a-f]{24}$/,
  mission: /^[A-Za-z0-9][\w.-]{0,79}$/,
};
export const formed = (value: unknown, form: keyof typeof forms) =>
  typeof value === "string" && forms[form].test(value) ? value : null;

export const aboutTask = ({ task, attempt, leg, run }: Data): About => ({
  task: String(task),
  ...(attempt ? { attempt: Number(attempt) } : {}),
  ...(leg ? { leg: Number(leg) } : {}),
  ...(run ? { run: formed(run, "run") } : {}),
});
