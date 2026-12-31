import {
  decisionsWithin,
  intact,
  planBound,
  requestDecisionsWithin,
  requestId,
  requestOf,
  successors,
} from "../assurance/history.js";
import { itemName } from "../domain/names.js";
import type { Data } from "../domain/record.js";
import {
  type Context,
  specOf,
  type Draft,
  type Family,
  type History,
} from "./family.js";

// Whether an approval still covers the request that the mission runs. The same
// tests decide whether an agent task may rely on it.
function situation(history: History, mission: string, request: Data) {
  if (!intact(request)) return "ALTERED";
  if (!planBound(history.records, mission, request)) return "NOT_BOUND";
  return requestDecisionsWithin(history, request).some((d) => d.local)
    ? "CURRENT"
    : "IMPORTED";
}

// A decision that is restricted may be the one that is missing.
const noDecision = ({ restricted }: Context) =>
  restricted("requirements/decisions") ? "RESTRICTED" : "NONE";

export const request: Family = {
  id: "request",
  kind: "Intent",
  path: "requirements/{mission}.yaml",
  lines: {
    REQUEST_AMBIGUOUS: ["open", true],
    REQUEST_INCOMPLETE: ["open", false],
    REQUEST_DECISION_OPEN: ["open", true],
    REQUEST_CONSTRAINT: ["constraints", false],
    NON_GOAL: ["constraints", false],
  },
  read(versions, context) {
    const { history, mission } = context;
    const source = versions.at(-1)!;
    const spec = specOf(source);
    const texts = (code: string, field: string, values: unknown) =>
      (Array.isArray(values) ? values : []).map((value, i): Draft => ({
        code,
        about: { item: String(i + 1) },
        facts: {},
        text: { field, value },
        source,
      }));
    const named = (code: string, ids: unknown) =>
      [...new Set(Array.isArray(ids) ? ids : [])].map((id, i): Draft => ({
        code,
        about: { item: itemName(id, i) },
        facts: {},
        source,
      }));
    const drafts = [
      ...named("REQUEST_AMBIGUOUS", spec.ambiguous),
      ...named("REQUEST_INCOMPLETE", spec.missing),
      ...texts("REQUEST_CONSTRAINT", "constraint", spec.constraints),
      ...texts("NON_GOAL", "nonGoal", spec.nonGoals),
    ];
    const decisions = requestDecisionsWithin(history, spec);
    const rejected = decisions.some((d) => d.spec.status === "REJECTED");
    const replaced = successors(history.records, mission).length > 0;
    const now = decisions.length
      ? situation(history, mission, spec)
      : noDecision(context);
    if (!rejected && !replaced && now !== "CURRENT")
      drafts.push({
        code: "REQUEST_DECISION_OPEN",
        about: {},
        facts: { approval: now },
        source,
      });
    return { drafts };
  },
};

export const requestDecision: Family = {
  id: "request-decision",
  kind: "Change",
  path: "requirements/decisions/{item}.yaml",
  lines: {
    REQUEST_REJECTED: ["open", true],
    REQUEST_APPROVED: ["decisions", false],
    CHANGE_APPROVED: ["decisions", false],
    CHANGE_REJECTED: ["decisions", false],
  },
  read(versions, { history, mission }) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    const approved = spec.status === "APPROVED";
    if (!approved && spec.status !== "REJECTED")
      return { drafts: [], unknown: [source] };
    const asked = requestOf(history.records, mission);
    const own = spec.target === requestId(mission);
    // The approval of the change that created this mission.
    const founding = spec.successor?.mission === mission;
    if (!own && !founding)
      return {
        drafts: [
          {
            code: approved ? "CHANGE_APPROVED" : "CHANGE_REJECTED",
            about: { item: String(spec.target) },
            facts: {},
            source,
          },
        ],
      };
    const found =
      asked &&
      requestDecisionsWithin(history, asked).find((d) => d.spec === spec);
    const now = found ? situation(history, mission, asked) : "OTHER_TEXT";
    return {
      drafts: [
        {
          code: approved ? "REQUEST_APPROVED" : "REQUEST_REJECTED",
          about: {},
          facts: {
            by: founding ? "CHANGE" : "REQUEST",
            // Another decision can cover the request. One that came with the
            // import does not.
            situation: now === "CURRENT" && !found?.local ? "IMPORTED" : now,
          },
          source,
        },
      ],
    };
  },
};

export const requestChange: Family = {
  id: "request-change",
  kind: "Change",
  path: "requirements/changes/{item}.yaml",
  lines: { CHANGE_UNDECIDED: ["open", true] },
  read(versions, context) {
    const { history, mission } = context;
    const source = versions.at(-1)!;
    const { metadata, spec } = source.spec.record;
    const decided = decisionsWithin(
      history,
      metadata.id,
      spec.proposal?.fingerprint,
    );
    // An imported refusal still needs a confirmation here. An approval replaced
    // the mission, wherever it was given.
    const settled = decided.some(
      (d) => d.local || d.spec.status === "APPROVED",
    );
    if (settled || spec.target !== requestId(mission)) return { drafts: [] };
    const decision = decided.length ? "IMPORTED" : noDecision(context);
    return {
      drafts: [
        {
          code: "CHANGE_UNDECIDED",
          about: { item: String(metadata.id) },
          facts: { decision },
          source,
        },
      ],
    };
  },
};

const statuses = ["PROPOSED", "ACCEPTED", "SUPERSEDED"];
export const adr: Family = {
  id: "adr",
  kind: "ADR",
  path: "{any}",
  lines: { ADR: ["decisions", false] },
  read(versions) {
    const source = versions.at(-1)!;
    const { metadata, spec } = source.spec.record;
    if (!statuses.includes(spec.status))
      return { drafts: [], unknown: [source] };
    return {
      drafts: [
        {
          code: "ADR",
          about: { item: String(metadata.id) },
          facts: { status: spec.status },
          source,
        },
      ],
    };
  },
};
