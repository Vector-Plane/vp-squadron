import { homes } from "../config/local.js";
import { hostsCommand } from "../hosts/index.js";
import { serveMcp, serveTools } from "../interoperability/mcp.js";
import { enforce } from "../governance/index.js";
import { recorded } from "../maestro/steady.js";
import * as fs from "node:fs";
import { dirname } from "node:path";
import { id, outsideProjects, safe } from "../policies/files.js";
import { InterruptedWrite } from "../storage/interrupted.js";
import { caughtUp } from "../storage/caught-up.js";
import { Journal } from "../storage/journal.js";
import { assuranceReader, type Invocation } from "./arguments.js";

// Both views use the same short-lived read scope, including the policy and
// freshness checks in the control API. Never hold a reader across user input.
export async function readStatus(root: string) {
  const { observeStatus } = await import("../control-api/state.js");
  const reader = new Journal(root, false, true);
  try {
    let retryDeadline = 0;
    for (let advances = 0; ; advances++) {
      await caughtUp(reader);
      const compared = reader.seq;
      const result = reader.snapshot(() =>
        reader.seq === compared ? observeStatus(reader) : null,
      );
      if (result) return result;
      // Recheck the newer projection only after the snapshot releases its lock.
      if (advances === 0) retryDeadline = performance.now() + 10000;
      else if (advances >= 4 || performance.now() >= retryDeadline)
        throw Error("Journal changed after comparison");
    }
  } finally {
    reader.close();
  }
}

// The two tools of one hand-over. Each call opens the journal again, because the
// chat can stay open while the operator works in the project.
async function serveChat(root: string, run: string) {
  const { ChatService } = await import("../adapters/runner/chat-service.js");
  const { agentSupport } = await import("../adapters/runner/mission.js");
  const { chatTask } = await import("../maestro/chat-task.js");
  const { projectMoved } = await import("../maestro/decision.js");
  const home = homes();
  await serveTools(
    new ChatService(root, run, home, {
      find: (db, mission) => chatTask(db, mission, agentSupport(db, home)),
      projectMoved,
    }),
  );
}

// This path never opens the normal writer. MCP owns stdout until it closes.
export async function readCommand(root: string, invocation: Invocation) {
  const {
    command,
    asking,
    exchangeRead,
    flags: v,
    positionals,
    prefix,
  } = invocation;
  const o = invocation.options;
  try {
    if (command === "observe status") return await readStatus(root);
    if (command === "mcp serve" && v.chat !== undefined)
      return await serveChat(root, id(String(v.chat)));
    if (command === "observe watch")
      return await (await import("./terminal/watch.js")).watch(root, v);
    const fitness = command === "architecture fitness";
    if (fitness) {
      // A subtree must never silently escape a parent project's inventory policy.
      outsideProjects(dirname(root));
      if (
        !fs.existsSync(safe(root, ".squadron")) &&
        !fs.existsSync(safe(root, "runbook"))
      ) {
        return (await import("../assurance/fitness.js")).architectureFitness(
          root,
        );
      }
    }
    const reader = new Journal(root, false, true);
    try {
      await caughtUp(reader);
      if (command === "agents recommend") {
        const { policyHash } = enforce(reader, "host.read", "agents recommend");
        enforce(reader, "harness.read", "catalog");
        const { recommend } = await import("../agents/index.js");
        const plan = recorded(reader, () => recommend(v));
        if (
          enforce(reader, "host.read", "agents recommend").policyHash !==
            policyHash ||
          enforce(reader, "harness.read", "catalog").policyHash !== policyHash
        )
          return { status: "BLOCKED", reason: "POLICY_CHANGED" };
        return { ...plan, policyHash };
      }
      if (command === "observe review") {
        const { observeReview } = await import("../control-api/state.js");
        return recorded(reader, () => observeReview(reader));
      }
      if (assuranceReader(command)) {
        const { missionPassport } = await import("../assurance/passport.js");
        const mission = id(String(v.mission));
        const view = recorded(reader, () => missionPassport(reader, mission));
        if (command === "mission validation-plan")
          return (await import("../assurance/validation.js")).validationPlan(
            view,
          );
        return view;
      }
      if (command === "git worktree-plan") {
        enforce(reader, "git.read", "repository");
        enforce(reader, "skill.read", "project");
        const { skillPin } = await import("../skills/registry.js");
        const pin = skillPin(reader, "status");
        if (
          pin.status !== "RESOLVED" ||
          pin.selected !== "squadron.git.worktree-status"
        )
          return { status: "BLOCKED", reason: "GIT_SKILL_UNAVAILABLE" };
        return (await import("../skills/git.js")).worktreePlan(root);
      }
      if (exchangeRead)
        return await (
          await import("../exchange/index.js")
        ).exchange(reader, command, {
          ...o,
          query: positionals[prefix],
        });
      if (command === "runtime status")
        return await (
          await import("../config/runtime.js")
        ).runtimeStatus(reader);
      if (command === "session list") {
        if (v.mission !== undefined) id(String(v.mission));
        return await hostsCommand(reader, command, o);
      }
      if (command === "mcp serve") {
        await serveMcp(reader);
        return;
      }
      if (fitness) {
        enforce(reader, "inventory", "project");
        return (await import("../assurance/fitness.js")).architectureFitness(
          root,
        );
      }
      if (command === "kernel status") {
        const { policyHash, project } = enforce(
          reader,
          "mission.inspect",
          "journal",
        );
        const { sequence, head, records } = reader.index().spec;
        const observed = {
          status: "OBSERVED",
          schema: "squadron/v3",
          scope: "local",
          readOnly: true,
          sequence,
          head,
          records: records.length,
          policyHash,
          projection: "MATCH",
          checkpoints: [...reader.records.values()].filter(
            (r) => r.kind === "Checkpoint",
          ).length,
          externalEffects: "UNKNOWN",
        };
        // MATCH describes the cut we compared. Following a new tail here
        // would advance the reader without checking its projected files.
        const current = enforce(reader, "mission.inspect", "journal");
        if (current.project !== project || current.policyHash !== policyHash)
          return { status: "BLOCKED", reason: "POLICY_CHANGED" };
        reader.current();
        return observed;
      }
      const gateway = await import("../adapters/ask.js");
      return asking
        ? gateway.askPreview(reader, positionals[1], v)
        : gateway.agentCapabilities(reader);
    } finally {
      reader.close();
    }
  } catch (error) {
    // Keep MCP stdout exclusively for framed protocol responses.
    if (command === "mcp serve") throw Error("MCP read scope unavailable");
    // EX20 and EX21 expose only fixed, path-free validation diagnostics.
    if (
      command === "exchange validate" &&
      error instanceof Error &&
      [
        "Unsafe or invalid Exchange YAML (duplicate key, tag or syntax)",
        "Unsafe link or special file",
      ].includes(error.message)
    )
      throw error;
    if (error instanceof InterruptedWrite) return error.answer;
    const denied = error instanceof Error && error.message.startsWith("DENY ");
    if (command === "session list" && denied) throw error;
    return {
      status: "BLOCKED",
      reason: denied ? "PROJECT_POLICY_DENIED" : "READ_SCOPE_UNAVAILABLE",
      next: denied
        ? "Review the local policy."
        : "Check project boundaries and runbook validate before retrying.",
    };
  }
}
