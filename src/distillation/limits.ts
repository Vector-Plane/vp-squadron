import type { Fact } from "../domain/distillation.js";
import { formed, itemName } from "../domain/names.js";
import type { Data, Entry } from "../domain/record.js";
import type { Graph } from "../graph/index.js";
import { isChatTask } from "../domain/chat.js";
import { isAgentTask } from "../domain/execution.js";
import { specOf, type Draft, type Family } from "./family.js";
import { planBlocker } from "./reasons.js";

const number = (value: unknown): Fact =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const pick = (spec: Data, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, number(spec[name])]));
const last = (versions: Entry[]) => versions.at(-1)!;

export const loop: Family = {
  id: "loop",
  kind: "Loop",
  path: "missions/{mission}/loop.yaml",
  lines: { ATTEMPT_LIMITS: ["constraints", false] },
  read: (versions) => ({
    drafts: [
      {
        code: "ATTEMPT_LIMITS",
        about: {},
        facts: pick(specOf(last(versions)), [
          "maxAttempts",
          "maxNoProgress",
          "deadlineMs",
          "costBudget",
        ]),
        source: last(versions),
      },
    ],
  }),
};

export const lock: Family = {
  id: "lock",
  kind: "MissionLock",
  path: "missions/{mission}/locks.yaml",
  lines: { PLAN_LOCK: ["constraints", false] },
  read(versions) {
    const { digest, status } = specOf(last(versions));
    return {
      drafts: [
        {
          code: "PLAN_LOCK",
          about: {},
          facts: {
            resolved: status === "RESOLVED",
            digest: formed(digest, "digest"),
          },
          source: last(versions),
        },
      ],
    };
  },
};

export const graph: Family = {
  id: "graph",
  kind: "DAG",
  path: "missions/{mission}/dag.yaml",
  lines: {
    MISSION_CEILING: ["constraints", false],
    AGENT_CEILING: ["constraints", false],
  },
  read(versions) {
    const source = last(versions);
    const plan = specOf(source) as Graph;
    const drafts: Draft[] = plan.tasks.filter(isAgentTask).flatMap((t, i) =>
      isChatTask(t)
        ? []
        : [
            {
              code: "AGENT_CEILING",
              about: { task: itemName(t.id, i) },
              facts: pick(t.agent, ["budgetUsd", "totalUsd", "wallMs"]),
              source,
            },
          ],
    );
    if (plan.budgetUsd !== undefined)
      drafts.push({
        code: "MISSION_CEILING",
        about: {},
        facts: { budgetUsd: number(plan.budgetUsd) },
        source,
      });
    return { drafts };
  },
};

export const refusedPlan: Family = {
  id: "refused-plan",
  kind: "Simulation",
  path: "missions/{mission}/simulation.yaml",
  lines: { PLAN_REFUSED: ["failures", false] },
  read(versions) {
    const refused = versions.filter((e) => specOf(e).status === "BLOCKED");
    const unknown = versions.filter(
      (e) => !["BLOCKED", "SIMULATED"].includes(specOf(e).status),
    );
    const drafts = refused.flatMap((source) => {
      const { blockers, decisions } = specOf(source);
      const tasks = new Set(
        (decisions ?? []).map((d: Data) => formed(d.task, "item")),
      );
      return ((blockers ?? []) as unknown[]).map((text, i): Draft => {
        const { task, ...facts } = planBlocker(text, (id) => tasks.has(id));
        return {
          code: "PLAN_REFUSED",
          about: { ...(task ? { task } : {}), item: String(i + 1) },
          facts,
          source,
        };
      });
    });
    return { drafts, unknown };
  },
};
