import { budget, lock } from "../assurance/planning.js";
import { handovers, isChatTask } from "../domain/chat.js";
import { continuityView, exposureRecorded } from "../domain/continuity.js";
import {
  isAgentTask,
  type AgentSupport,
  type AgentTask,
  type RunRequest,
} from "../domain/execution.js";
import type { MissionJournal } from "../domain/journal.js";
import type { Data } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import type { Graph } from "../graph/index.js";
import { AgentStart } from "./agent-start.js";
import { answerTo, pending } from "./decision.js";
import { Maestro } from "./index.js";

export interface ChatWork {
  request: RunRequest;
  task: AgentTask;
  fingerprint: string;
  // Every hand-over of this attempt, the latest last.
  runs: Data[];
  // Whether the mission could still be resumed with the rules of its plan.
  sameRules: boolean;
}

// The task of this mission that waits for an editor chat, or why none can be
// handed over. It reads only. The task itself moves in mission resume.
export function chatTask(
  db: MissionJournal,
  mission: string,
  agents: AgentSupport,
): { refusal: string; next?: string } | ChatWork {
  enforce(db, "mission.inspect", mission, { mission });
  const motor = new Maestro(db, mission);
  const graph = motor.get("dag") as Graph;
  const task = graph.tasks.find(isChatTask);
  if (!task || !isAgentTask(task)) return { refusal: "NO_CHAT_TASK" };
  const { state, fingerprint } = motor.get("mission");
  if (["BLOCKED", "FINISHED"].includes(state))
    return { refusal: "MISSION_NOT_OPEN" };
  if (state !== "SUSPENDED") return { refusal: "MISSION_NOT_SUSPENDED" };
  const waits = pending(db.records, mission, task.id);
  if (waits?.hold === "REVIEW") return { refusal: "CHAT_WORK_RETURNED" };
  if (waits?.hold !== "CHAT") return { refusal: "NO_CHAT_TASK_WAITING" };
  const givenUp = answerTo(db.records, waits);
  // A terminal sibling can share the pause cut. Release and receipt lookup
  // remain independent of opening, reading or returning new work.
  const refusal = continuityView(db)(mission).resumeRefusal;
  if (refusal || exposureRecorded(db.records, mission))
    return {
      refusal: givenUp ? "GIVEN_UP" : "MISSION_NOT_OPEN",
      next:
        (givenUp ? "This task was given up. " : "") +
        (refusal === "CHECKPOINT"
          ? "Check mission status and reconcile the checkpoint. "
          : "Review the blocker in mission status. ") +
        "Use agents release for an open hand-over.",
    };
  if (givenUp) return { refusal: "GIVEN_UP" };
  const pins = motor.get("locks");
  const start = new AgentStart(
    {
      ...{ db, records: motor, funds: budget(db, mission), graph },
      ...{ mission: motor.get("mission"), pins },
    },
    agents,
    null,
  );
  const request = start.complete(start.next(task, null).request);
  if (typeof request === "string") return { refusal: request };
  const runs = handovers(db.records, request.attemptId);
  const sameRules = lock(db, graph, mission).digest === pins.digest;
  return { request, task, fingerprint, runs, sameRules };
}
