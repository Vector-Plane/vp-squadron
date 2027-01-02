import {
  agentView,
  type AgentView,
  type Audience,
} from "../../distillation/agent.js";
import { requestPath } from "../../assurance/history.js";
import type { MissionSummary, NoSummary } from "../../domain/distillation.js";
import { summaryOrReason } from "../../distillation/index.js";
import type { Data } from "../../domain/record.js";
import { isAgentTask, tasksBefore } from "../../domain/execution.js";
import { decide } from "../../governance/index.js";
import type { Graph } from "../../graph/index.js";
import { check } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { sensitive } from "../ask.js";
import { readOptIn } from "./authorization.js";
import type { OptIn } from "./opt-in.js";

// The policy forbids what the opt-in asks for.
export const summaryDenied = (
  db: Journal,
  { context }: OptIn,
  mission: string,
) =>
  context.decisions &&
  ["mission.inspect", "docs.read"].some(
    (action) => decide(db, action, mission, { mission }).decision !== "ALLOW",
  );

// Every line of the mission. The view of one task has its own limit. A plan
// without a request comes before the first record of its mission.
export const wholeSummary = (
  db: Journal,
  mission: string,
): MissionSummary | NoSummary =>
  [requestPath(mission), "missions/" + mission + "/mission.yaml"].some((path) =>
    db.records.has(path),
  )
    ? summaryOrReason(db, mission, (text) => sensitive.test(text), Infinity)
    : { reason: "NOTHING_RECORDED" };

// What the agent of one task is told about its mission, or null while the
// opt-in sends nothing.
export function summaryOffer(
  db: Journal,
  limits: OptIn,
  { mission, ...audience }: Audience & { mission: string },
  read: () => MissionSummary | NoSummary,
): AgentView | null {
  if (!limits.context.decisions || summaryDenied(db, limits, mission))
    return null;
  // Checked where the text leaves, whatever the opt-in accepts one day.
  if (limits.data !== "SYNTHETIC") return { omitted: "NOT_SYNTHETIC" };
  return agentView(read(), audience);
}

// The help is optional. If its facts moved since the preparation, the call goes
// on without it.
export const settled = (prepared: Data, now: AgentView | null): Data =>
  "omitted" in prepared ||
  (now && "digest" in now && now.digest === prepared.digest)
    ? prepared
    : { omitted: "CHANGED" };

// Why the text stays here. Null when the next call sends it.
function kept(db: Journal, mission: string) {
  const limits = readOptIn(db, mission);
  if (typeof limits === "string") return limits;
  if (!limits.context.decisions) return "SWITCHED_OFF";
  if (summaryDenied(db, limits, mission)) return "SUMMARY_DENIED";
  return limits.data === "SYNTHETIC" ? null : "NOT_SYNTHETIC";
}
// For the operator, also while the project sends nothing.
export function taskSummary(db: Journal, mission: string, name: string) {
  const summary = wholeSummary(db, mission);
  const graph = db.records.get("missions/" + mission + "/dag.yaml")?.spec;
  const task = (graph as Graph | undefined)?.tasks.find((t) => t.id === name);
  check(task && isAgentTask(task), "Unknown agent task " + name);
  const follows = tasksBefore(graph as Graph, task).map(({ id }) => id);
  const view = agentView(summary, { task: name, follows });
  const reason = kept(db, mission);
  return {
    ...{ version: 1, status: "OBSERVED", mission, task: name },
    sent: reason === null && "text" in view,
    ...(reason ? { notSent: reason } : {}),
    ...view,
  };
}
