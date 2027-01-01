import type { Bounded } from "../assurance/history.js";
import type { About, Fact, Section } from "../domain/distillation.js";
import { formed } from "../domain/names.js";
import type { Data, Entry } from "../domain/record.js";
import type { Task } from "../graph/index.js";
import type { Named } from "./reasons.js";

// All that the extraction reads.
export type History = Bounded;

export interface Draft {
  code: string;
  about: About;
  facts: Record<string, Fact>;
  text?: { field: string; value: unknown };
  asks?: Task["decide"];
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
export interface Guidance {
  resumeAllowed: boolean;
  previewAllowed(task: string): boolean;
}
export interface Context {
  history: History;
  mission: string;
  replaced: boolean;
  resumeRefused: boolean;
  guidance: Guidance;
  hiddenDecision(path: string): boolean;
  // The events of the mission that one commit wrote, this one included.
  together(event: Entry): readonly Entry[];
  // Whether the mission has a restricted record in this folder. No line can
  // then say that there is none.
  restricted(folder: string): boolean;
  named: Named;
}
export interface Family {
  id: string;
  kind: string;
  // {mission} is the name of the mission and {item} is any one segment.
  path: string;
  // Only the policy decisions with this result.
  decision?: string;
  // Lines it can give. The boolean marks those that are never dropped.
  lines: Readonly<Record<string, readonly [Section, attention: boolean]>>;
  // Receives every version of one record, oldest first.
  read(versions: Entry[], context: Context): Reading;
}

// A value from a closed list. Any other text stays out.
export const oneOf = (list: readonly string[], value: unknown): Fact =>
  value === undefined || value === null
    ? null
    : (list.find((known) => known === value) ?? "UNLISTED");
// Every member of a type of the product. A new one does not compile until it is
// listed here too.
export const keysOf = <Name extends string>(names: Record<Name, true>) =>
  Object.keys(names);
export const amount = (value: unknown): Fact =>
  Number.isSafeInteger(value) ? Number(value) : null;
export const instant = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]{8,12}Z$/.test(value)
    ? value
    : null;

// The journal checks the path, so a name taken from it is always a plain one.
export const nameIn = (event: Entry) =>
  String(event.spec.path).split("/").at(-1)!.slice(0, -5);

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

export const taskName = (task: unknown) =>
  formed(task, "item") ?? "UNLISTED_TASK";

export const aboutTask = ({ task, attempt, leg, run }: Data): About => ({
  task: taskName(task),
  ...(attempt ? { attempt: Number(attempt) } : {}),
  ...(leg ? { leg: Number(leg) } : {}),
  ...(run ? { run: formed(run, "run") } : {}),
});
