import {
  isAgentTask,
  reachOf,
  runPath,
  type AgentSupport,
  type AgentTask,
} from "../domain/execution.js";
import type { MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import type { Graph } from "../graph/index.js";
import {
  contextAlerts,
  contextLimits,
  lessonSize,
  type ContextAlert,
} from "../knowledge/context.js";
import { budget } from "../assurance/planning.js";
import { AgentStart } from "./agent-start.js";
import { Maestro } from "./index.js";

const ended = ["COMPLETED", "BLOCKED"];
const known = (value: unknown) =>
  typeof value === "number" ? value : ("UNKNOWN" as const);

// Measured now, on the revision of the mission with the diffs accepted so far.
function nextCall(task: AgentTask, start: AgentStart) {
  try {
    const plan = start.measured(task);
    const { promptBytes, inputBytes, offered, lessons, summary, blockers } =
      plan;
    const { startsFrom, notCounted } = plan;
    const reason =
      promptBytes === null ? "PROMPT_UNREADABLE" : (plan.unmeasured ?? null);
    return {
      ...{ alerts: contextAlerts(plan), reason, blocked: !!blockers.length },
      view: {
        ...{ promptBytes: known(promptBytes), inputBytes: known(inputBytes) },
        ...(reachOf(task) === "commit"
          ? { files: "WHOLE_REVISION" }
          : {
              files: known(offered?.files),
              bytes: known(offered?.bytes),
              omitted: offered?.omitted ?? "UNKNOWN",
            }),
        ...(lessons
          ? { ...lessonSize(lessons.sent), lessonsOmitted: lessons.omitted }
          : {}),
        ...(summary ? { summaryBytes: known(summary.bytes) } : {}),
        ...(summary?.leftOut ? { summaryLeftOut: summary.leftOut } : {}),
        ...(summary?.reasonsLeftOut
          ? { summaryReasonsLeftOut: summary.reasonsLeftOut }
          : {}),
        ...(summary && "omitted" in summary
          ? { summaryOmitted: summary.omitted }
          : {}),
        ...(startsFrom.length ? { startsFrom } : {}),
        ...(notCounted.length ? { notCounted } : {}),
        ...(reason ? { reason } : {}),
        ...(blockers.length ? { blockers } : {}),
      },
    };
  } catch {
    const reason = "CONTEXT_UNAVAILABLE";
    const view = { promptBytes: "UNKNOWN", reason };
    return { alerts: [], reason, blocked: false, view };
  }
}
// What the record of the last call says. Its tokens cover every turn of the
// call, so they do not show how full the window of the provider was.
function lastCall(run: Data | undefined) {
  if (!run) return null;
  const { context } = run;
  return {
    ...{ run: run.run, agent: run.agent, status: run.status },
    ...(context?.reach === "selected"
      ? { files: known(context.files?.length), bytes: known(context.bytes) }
      : {}),
    inputTokensOfCall: known(run.inputTokens),
    outputTokensOfCall: known(run.outputTokens),
  };
}

function measure(db: MissionJournal, mission: string, agents: AgentSupport) {
  const motor = new Maestro(db, mission);
  const alerts: (ContextAlert & { task: string })[] = [];
  let missing = false;
  let blocked = false;
  const graph = motor.get("dag") as Graph;
  const start = new AgentStart(
    {
      ...{ db, records: motor, funds: budget(db, mission), graph },
      ...{ mission: motor.get("mission"), pins: motor.get("locks") },
    },
    agents,
    null,
  );
  const tasks = graph.tasks.filter(isAgentTask).map((task) => {
    const { state, run } = motor.get("tasks/" + task.id);
    const next = ended.includes(state) ? null : nextCall(task, start);
    for (const alert of next?.alerts ?? [])
      alerts.push({ task: task.id, ...alert });
    missing ||= !!next?.reason;
    blocked ||= !!next?.blocked;
    return {
      ...{ task: task.id, state, reach: reachOf(task) },
      next: next?.view ?? null,
      last: lastCall(run && db.records.get(runPath(run))?.spec),
    };
  });
  const open = missing ? "UNKNOWN" : blocked ? "BLOCKED" : "CLEAR";
  return {
    version: 1,
    status: alerts.length ? "ALERT" : open,
    mission,
    sequence: db.seq,
    alerts,
    limits: contextLimits,
    tasks,
    // No program reports it to Squadron, and Squadron does not estimate it.
    providerWindow: "UNKNOWN",
    ...(alerts.length
      ? {
          next: "The plan fixes the prompt and the paths of each task. To change them, plan a new mission with a shorter prompt, narrower paths or smaller tasks. Use mission handoff to keep the recorded state",
        }
      : {}),
  };
}

export const contextUse = (...asked: Parameters<typeof measure>) =>
  asked[2].tasks.reading(() => measure(...asked));

// For a command that reports something else. Empty without an alert.
export function contextNotice(...asked: Parameters<typeof contextUse>): {
  context?: ContextAlert[];
} {
  const { alerts } = contextUse(...asked);
  return alerts.length ? { context: alerts } : {};
}
