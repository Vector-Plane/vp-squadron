import { digest } from "../policies/files.js";
import type { Data, Entry } from "./record.js";

// One mission described by its recorded facts. Computed on demand and never
// stored. It grants nothing, and the journal stays the only history.

export const sections = [
  "uncertain",
  "open",
  "constraints",
  "failures",
  "results",
  "decisions",
] as const;
export type Section = (typeof sections)[number];
export type Fact = string | number | boolean | null;

// Words of the operator and what was done to them. No value when withheld.
export interface Excerpt {
  value: string | null;
  state: "EXACT" | "CLEANED" | "CUT" | "CLEANED_AND_CUT" | "WITHHELD";
}
export interface About {
  task?: string;
  attempt?: number;
  leg?: number;
  // Null when the recorded name does not have the form of one.
  run?: string | null;
  session?: string;
  delivery?: string;
  check?: string;
  command?: string;
  // Tells apart several lines of one event.
  item?: string;
}
export interface Line {
  // The same fact keeps this value while the journal grows.
  id: string;
  section: Section;
  code: string;
  about: About;
  facts: Record<string, Fact>;
  // The only prose that enters.
  text?: { field: string } & Excerpt;
  // The question of the plan that waits for an answer.
  asks?: { question: Excerpt | null; options: Record<string, Excerpt | null> };
  attention?: true;
  imported?: true;
  source: { sequence: number; event: string; record: string; version: number };
  // Where the fact began, when a later version is its source.
  origin?: { sequence: number; event: string };
}
export type Counted =
  | "EARLIER_VERSION"
  | "ALLOWED"
  | "ORDINARY_GATE"
  | "REDUNDANT"
  | "REFERENCE"
  | "RESTRICTED";
export type Gap = "UNKNOWN_RECORDS" | "RESTRICTED_RECORDS";
export interface Unknown {
  // The folder. A part that the product does not use reads UNLISTED_FOLDER.
  path: string;
  kind: string;
  count: number;
  last: number;
}
// A compact task line keeps its code, task and source event. Preserve a
// recorded answer even if current policy withholds the resume action.
// Denial counts include the action and the first and last events.
export type Compact =
  | [code: string, task: string | null, sequence: number]
  | [code: string, task: string | null, sequence: number, answer: string]
  | [code: string, action: string, count: number, first: number, last: number];
export interface SummaryContent {
  version: 1;
  kind: "MissionSummary";
  classification: "PRIVATE";
  rules: { version: string; digest: string };
  // Digest of the first event. A path would change with the directory.
  project: string;
  view: "MISSION";
  // Part of the digest, so a saved copy is checked with its own limit.
  limit: number;
  custody: "LOCAL" | "RELEASED" | "QUARANTINED";
  mission: {
    id: string;
    state: string;
    reason: string | null;
    suspension: "PAUSED" | "WAITING" | null;
    revision: string | null;
    fingerprint: string | null;
    objective: Excerpt | null;
    replacedBy: string[];
    previous: string | null;
    // Linked missions that the policy hides, or whose name is not one.
    hiddenLinks: number;
  };
  checkpoint: {
    status: string | null;
    sequence: number | null;
    reason: string | null;
    resumeRefusal: string | null;
  };
  status: "COMPLETE" | "PARTIAL";
  // COMPACT when the required lines did not fit whole. They are in `compact`.
  form: "FULL" | "COMPACT";
  compact: Compact[];
  lines: Line[];
  // What the limit left out.
  omitted: Partial<
    Record<
      Section,
      {
        count: number;
        codes: Record<string, number>;
        from: number;
        to: number;
      }
    >
  >;
  partial: Gap[];
  coverage: {
    events: number;
    used: number;
    notExtracted: Record<Counted, number>;
    unknown: Unknown[];
  };
}
export interface MissionSummary extends SummaryContent {
  contentDigest: string;
  at: { sequence: number; head: string };
  digest: string;
}

// The summary failed its own tests, so nobody can rely on it.
export class InconsistentSummary extends Error {}
// Why another file goes out without a summary of the mission.
export interface NoSummary {
  reason: string;
  neededBytes?: number;
}

const encode = (value: unknown) => JSON.stringify(value);

export const lineId = (
  mission: string,
  code: string,
  about: About,
  origin: Entry,
) => digest(encode([mission, code, about, origin.spec.digest])).slice(0, 16);

export function seal(content: SummaryContent, last: Data): MissionSummary {
  const sealed = {
    ...content,
    contentDigest: digest(encode(content)),
    at: { sequence: Number(last.sequence), head: String(last.digest) },
  };
  return { ...sealed, digest: digest(encode(sealed)) };
}

// The size that a limit is compared with. The position and its digest count at
// their longest, so an unrelated event cannot change what fits.
export function measured(content: SummaryContent) {
  const longest = {
    sequence: Number.MAX_SAFE_INTEGER,
    digest: "0".repeat(64),
  };
  return Buffer.byteLength(encode(seal(content, longest)));
}
