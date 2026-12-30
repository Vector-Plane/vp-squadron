import type { SlotReason } from "../domain/execution.js";
import { tools } from "../governance/index.js";
import type { DriftKind } from "../maestro/drift.js";
import type { Schedule } from "../maestro/recurrence.js";
import {
  amount,
  began,
  entering,
  keysOf,
  nameIn,
  oneOf,
  specOf,
  type Context,
  type Draft,
  type Family,
} from "./family.js";

const slotReasons = keysOf<SlotReason>({
  PROVIDER_LIMIT: true,
  COST_CEILING: true,
  UNRESOLVED_COST: true,
  WRITE_CONFLICT: true,
  LOW_DISK: true,
  PAUSING: true,
});
const stateOf = ({ history, mission }: Context) =>
  history.records.get("missions/" + mission + "/mission.yaml")?.spec.state;

export const budget: Family = {
  id: "budget",
  kind: "Budget",
  path: "operations/budgets/{mission}.yaml",
  lines: {
    SLOT_EMPTY: ["open", false],
    TIME_BUDGET: ["constraints", false],
  },
  read(versions, context) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    const drafts: Draft[] = [
      {
        code: "TIME_BUDGET",
        about: {},
        facts: {
          wallLimitMs: amount(spec.wallLimitMs),
          recoveryReserveMs: amount(spec.recoveryReserveMs),
          attemptLimit: amount(spec.attemptLimit),
          charged: amount(spec.charged ?? 0),
          reserved: amount(spec.reserved ?? 0),
        },
        source,
      },
    ];
    const { vacancy } = spec;
    if (vacancy && stateOf(context) !== "FINISHED")
      drafts.push({
        code: "SLOT_EMPTY",
        about: {},
        facts: { reason: oneOf(slotReasons, vacancy.reason) },
        source,
        origin: began(
          versions,
          (s) =>
            s.vacancy?.since === vacancy.since &&
            s.vacancy.reason === vacancy.reason,
        ),
      });
    return { drafts };
  },
};

const alerts = keysOf<DriftKind>({
  SOURCE_CHANGED: true,
  LOCKS_CHANGED: true,
  POLICY_CHANGED: true,
  CHECKPOINT_UNSETTLED: true,
  BUDGET_AT_RISK: true,
  TASK_BLOCKED: true,
  PAUSE_PENDING: true,
  COMMAND_UNRESOLVED: true,
  DELIVERY_UNRESOLVED: true,
  SETTINGS_INVALID: true,
  IMPORT_CUSTODY: true,
  AGENT_TASKS: true,
  REVIEW_LOOP: true,
});
export const drift: Family = {
  id: "drift",
  kind: "Operation",
  path: "operations/drift/{mission}.yaml",
  lines: {
    DRIFT_BLOCKING: ["open", true],
    DRIFT: ["open", false],
    DRIFT_SEEN: ["failures", false],
  },
  read(versions, context) {
    const source = versions.at(-1)!;
    const { mission, history } = context;
    const base = "missions/" + mission + "/";
    // The check is written on request only, so a later step makes it history.
    const past =
      stateOf(context) === "FINISHED" ||
      history.events.some(
        ({ spec: { path, sequence } }) =>
          sequence > source.spec.sequence &&
          (path === base + "mission.yaml" ||
            path === base + "locks.yaml" ||
            path.startsWith(base + "tasks/")),
      );
    const found: unknown[] = specOf(source).alerts ?? [];
    return {
      drafts: (found as Record<string, unknown>[]).map((alert, i): Draft => {
        const severity = oneOf(
          ["BLOCKING", "WARNING", "UNKNOWN"],
          alert.severity,
        );
        const open = severity === "BLOCKING" ? "DRIFT_BLOCKING" : "DRIFT";
        return {
          code: past ? "DRIFT_SEEN" : open,
          about: { item: String(i + 1) },
          facts: { kind: oneOf(alerts, alert.kind), severity },
          source,
        };
      }),
    };
  },
};

const actions = [
  ...tools.map(({ action }) => action),
  ...["handoff", "git.push", "network.send", "production.deploy"],
  ...["wait", "digest"],
];
export const denial: Family = {
  id: "denial",
  kind: "PolicyDecision",
  path: "governance/decisions/{item}.yaml",
  decision: "DENY",
  lines: { DENIED: ["failures", true] },
  read: (versions, { named }) => ({
    drafts: versions.map((source): Draft => {
      const { action, task } = specOf(source);
      return {
        code: "DENIED",
        about: task && named(String(task)) ? { task: String(task) } : {},
        facts: { action: oneOf(actions, action) },
        source,
      };
    }),
  }),
};

const instant = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]{8,12}Z$/.test(value)
    ? value
    : null;
export const mode: Family = {
  id: "mode",
  kind: "HostRecord",
  path: "operations/autonomy/{mission}.yaml",
  lines: { MODE_RECORDED: ["constraints", false] },
  read(versions) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    return {
      drafts: [
        {
          code: "MODE_RECORDED",
          about: {},
          facts: {
            mode: oneOf(["ASSISTED", "CONTINUOUS"], spec.mode),
            expiresAt: instant(spec.expiresAt),
            // A request to lower it may exist only outside the journal.
            effective: "NOT_CHECKED",
          },
          source,
        },
      ],
    };
  },
};

const scheduleStates = keysOf<Schedule["state"]>({
  DRAFT: true,
  ACTIVE: true,
  HELD: true,
  ENDED: true,
});
// The type of this one in the product is any text.
const holds = [
  "JOURNAL_REPLACED",
  "DEFINITION_CHANGED",
  "POLICY_CHANGED",
  "OCCURRENCE_BLOCKED",
  "OUTCOME_UNKNOWN",
  "PLAN_BLOCKED",
  "MISSION_ID_TAKEN",
  "OPERATOR",
];
export const schedule: Family = {
  id: "schedule",
  kind: "Operation",
  path: "operations/schedules/{item}.yaml",
  lines: { SCHEDULE_HELD: ["open", false] },
  read(versions, { history }) {
    const source = versions.at(-1)!;
    const { path, record } = source.spec;
    const unknown = versions.filter(
      (e) => !scheduleStates.includes(specOf(e).state),
    );
    // Only the present state of the schedule, and only for its last mission.
    if (record.spec.state !== "HELD" || history.records.get(path) !== record)
      return { drafts: [], unknown };
    return {
      drafts: [
        {
          code: "SCHEDULE_HELD",
          about: {},
          facts: { reason: oneOf(holds, record.spec.reason) },
          source,
          origin: began(versions, (s) => s.state === "HELD"),
        },
      ],
      unknown,
    };
  },
};

export const session: Family = {
  id: "session",
  kind: "Session",
  path: "missions/{mission}/sessions/{item}.yaml",
  lines: { SESSION_INTERRUPTED: ["failures", false] },
  read: (versions) => ({
    drafts: entering(versions, "INTERRUPTED").map((source): Draft => ({
      code: "SESSION_INTERRUPTED",
      about: { session: nameIn(source) },
      facts: {},
      source,
    })),
  }),
};

const lessonStates = ["PROPOSED", "APPROVED", "REVOKED"];
export const lesson: Family = {
  id: "lesson",
  kind: "Knowledge",
  path: "knowledge/lessons/{item}.yaml",
  lines: { LESSON: ["decisions", false] },
  read(versions) {
    const source = versions.at(-1)!;
    const spec = specOf(source);
    if (!lessonStates.includes(spec.state))
      return { drafts: [], unknown: [source] };
    return {
      drafts: [
        {
          code: "LESSON",
          about: { item: nameIn(source) },
          // Whether it still applies depends on files and dates. See the list.
          facts: {
            recorded: spec.state,
          },
          source,
        },
      ],
    };
  },
};
