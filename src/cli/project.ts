import { requireSource } from "../maestro/source.js";
import { withoutCommits } from "../governance/commits.js";
import { installExtension } from "../intelligence/registry.js";
import { replay } from "../control-api/state.js";
import { enforce } from "../governance/index.js";
import { check, id, safe, pkg } from "../policies/files.js";
import { load, valid } from "../domain/record.js";
import type { Confirmation } from "../domain/confirmation.js";
import { confirmed, interactive } from "./confirmation.js";
import { caughtUp } from "../storage/caught-up.js";
import { Journal } from "../storage/journal.js";
import { removeUndoCopies } from "../storage/undo-copies.js";
import { importCustody } from "../storage/quarantine.js";
import { append, bundle } from "../runbook/index.js";
import { trace } from "../specs/index.js";
import { acknowledgeCommand } from "../maestro/acknowledge.js";
import { messageFile } from "../skills/git.js";
import { Maestro } from "../maestro/index.js";
import { missionStatus } from "../maestro/mission-status.js";
import { recorded, recording, steady } from "../maestro/steady.js";
import { decideTask, reviewRun } from "../maestro/decision.js";
import { agentSupport } from "../adapters/runner/mission.js";
import {
  missionCopies,
  runDirectory,
  unknownCopies,
} from "../adapters/runner/index.js";
import { readProposal } from "../adapters/runner/proposals.js";
import { homes } from "../config/local.js";
import { settleCommands } from "../maestro/commands.js";
import { waitMinutes, type Invocation } from "./arguments.js";
import { diagnostic } from "./output.js";

export function routeGroup(command: string) {
  const assuranceRoute =
    /^(intent (?:inspect|approve|reject)|requirements validate|trace explain|graph export|impact plan|polic(?:y|ies) explain|approval (?:status|revoke)|tools (?:list|inspect|authorize|invoke)|trust (?:inventory|sbom)|provenance (?:record|verify)|release (?:propose|readiness)|mission simulate|budget (?:forecast|status)|observe (?:timeline|trace)|conformance (?:catalog|run|report))$/.test(
      command,
    );
  const skillRoute = /^(skills |git |runbook skills$)/.test(command);
  const pluginRoute = command.startsWith("plugins ");
  const hostRoute =
    /^(host |runtime |session |harness (list|discover|inspect|plan|report)$)/.test(
      command,
    );
  const extension =
    /^(foundry|stack|blueprint) |^docs (query|rate|status|export|discover|resolve|refresh|project)$/.test(
      command,
    );

  return { assuranceRoute, skillRoute, pluginRoute, hostRoute, extension };
}

const queries = new Set([
  "mission status",
  "mission summary",
  "mission context",
  "mission inbox",
  "mission handoff",
  "checkpoint list",
  "quality status",
  "report executive",
  "report technical",
  "evidence list",
  "runbook validate",
  "runbook index",
  "runbook status",
  "events replay",
  "adr list",
  "spec validate",
  "mission simulate",
  "intent history",
  "skills list",
  "skills inspect",
  "skills validate",
  "skills plan-update",
  "runbook skills",
  "squad show",
]);

// Reads that normally share the writer connection. A quarantined copy opens
// them read-only, so its pending work can be reviewed before a release.
const diagnostics = new Set([
  "policy explain",
  "policies explain",
  "approval status",
  "tools list",
  "tools inspect",
  "budget status",
  "observe timeline",
  "observe trace",
  "knowledge query",
  "plugins list",
  "plugins status",
  "plugins audit",
  "host list",
]);

type DecisionOptions = Parameters<typeof decideTask>[3];
type ReviewOptions = Parameters<typeof reviewRun>[2];
interface ProjectCommand {
  root: string;
  mission: string;
  port: number;
  sibling: string;
  input: (base?: string, read?: typeof load) => ReturnType<typeof load>;
  invocation: Invocation;
  group: ReturnType<typeof routeGroup>;
}

// A failed revocation must not read like one that worked.
const unrevoked = async (error: unknown) =>
  (await import("../assurance/approvals.js")).unrevoked(
    error,
    diagnostic(error),
  );

export async function projectCommand({
  root,
  mission,
  port,
  sibling,
  input,
  invocation,
  group,
}: ProjectCommand) {
  const {
    command,
    raw,
    isExchange,
    flags: v,
    positionals,
    prefix,
  } = invocation;
  const { assuranceRoute, skillRoute, pluginRoute, hostRoute, extension } =
    group;
  const opt = invocation.option;
  const args = invocation.options;
  const execute = args.execute && !args.dry;
  // Read before the journal, so a release is either in the journal or seen here.
  const held = importCustody(root) !== null;
  const readOnly =
    queries.has(command) ||
    v.text !== undefined ||
    (/^(lesson|squad) /.test(command) && !execute) ||
    (command === "mission plan" && args.dry) ||
    (/^(intent (approve|reject)|delivery \w+)$/.test(command) && !execute) ||
    (/^(mission (acknowledge|decide|autonomy|advance)|agents (review|chat))$/.test(
      command,
    ) &&
      !execute) ||
    (command.startsWith("schedule ") && !execute) ||
    (command === "maestro autoresume" && !execute) ||
    (command === "mission drift" && !execute) ||
    (isExchange && !execute) ||
    (diagnostics.has(command) && held);
  const settled = () =>
    check(
      !held || importCustody(root) !== null,
      "This import was released during the read. Repeat the command",
    );
  const revoking = command === "approval revoke";
  let db: Journal;
  try {
    db = new Journal(root, false, readOnly);
  } catch (error) {
    throw revoking ? await unrevoked(error) : error;
  }
  let keep = false;
  try {
    if (isExchange) {
      await caughtUp(db);

      return await (
        await import("../exchange/index.js")
      ).exchange(db, command, { ...args, query: positionals[prefix] });
    }
    if (/^live (start|status|stop)$/.test(command))
      return await (await import("../live/index.js")).live(db, command, args);
    if (command === "events replay") {
      const after = Number(v.after ?? 0);
      check(
        Number.isSafeInteger(after) && after >= 0 && after <= db.seq,
        "Invalid journal cursor",
      );
      return replay(db, after);
    }
    if (command === "runbook reconcile") {
      removeUndoCopies(root);
      db.project(true);
      // Repair is complete even when the caller cannot list historical paths.
      try {
        enforce(db, "mission.inspect", "journal");
      } catch {
        return { status: "RECONCILED", index: "WITHHELD" };
      }
      return db.index();
    }
    if (command === "mission pause")
      return new Maestro(db, mission).pause(!!v["cancel-agents"]);
    // Refuse the listing before projection checks can report a path.
    const aggregateRead = command === "runbook index" || command === "runbook status";
    if (aggregateRead) enforce(db, "mission.inspect", "journal");
    // These check the files themselves, once they know that no mission runs.
    if (!/^mission (run|resume|autonomy|advance)$/.test(command))
      try {
        await caughtUp(db);
      } catch (error) {
        if (revoking) throw await unrevoked(error);
        if (!command.startsWith("schedule ")) throw error;
        throw (await import("../maestro/schedules.js")).overtaken(error);
      } finally {
        // A reader may have advanced to a different policy during comparison.
        if (aggregateRead) enforce(db, "mission.inspect", "journal");
      }
    // Before the reference check, so a missing link shows as a gap.
    if (command === "intent history") {
      const { intentHistory } = await import("../assurance/history.js");
      const { historyText } = await import("./intent.js");
      // The history can include successor missions, so its scope is aggregate.
      const view = withoutCommits(
        db,
        recorded(db, () => intentHistory(db, mission)),
      );
      settled();
      if (v.json || view.status === "BLOCKED") return view;
      console.log(historyText(view));
      if (view.status !== "OBSERVED") process.exitCode = 2;
      return;
    }
    // For every command that records a decision of the project owner.
    const owner = <T>(act: (confirmation?: Confirmation) => T) =>
      confirmed(act, interactive(v), () => {
        db.follow();
        return caughtUp(db);
      });
    if (command.startsWith("delivery "))
      return await (
        await import("./delivery.js")
      ).deliveryCommand(db, homes(), command, v, owner);
    if (command === "maestro autoresume") {
      const { autoresumeCommand } = await import("../maestro/autoresume.js");
      return await owner((confirmation) =>
        autoresumeCommand(db, {
          mode: v.mode as string | undefined,
          execute,
          confirmation,
        }),
      );
    }
    if (command.startsWith("squad "))
      return (await import("./squad.js")).squadCommand(db, command, {
        execute: !!execute,
        input,
      });
    const agents = agentSupport(db, homes());
    const runMission = async (resume: boolean) => {
      const decision = enforce(
        db,
        resume ? "mission.resume" : "mission.run",
        mission,
        {
          mission,
        },
      );
      requireSource(db, { mission }, decision);
      // An explicit resume takes over an execution that ended without a
      // result. Nothing settles while a writer lease is live.
      settleCommands(db, { mission, takeover: () => resume });
      requireSource(db, { mission }, decision);
      return await new Maestro(db, mission, agents).run(
        resume,
        undefined,
        undefined,
        undefined,
        decision,
      );
    };
    const records = [...db.records.values()];
    const summary = trace(records);
    const by = (kind: string) => records.filter((r) => r.kind === kind);
    if (assuranceRoute || (command === "mission plan" && args.dry))
      try {
        const { assurance } = await import("../assurance/index.js");
        const answer = await owner((confirmation) =>
          assurance(
            db,
            command === "mission plan" ? "mission simulate" : command,
            { ...args, confirmation },
            input,
            agents.tasks,
          ),
        );
        return withoutCommits(db, answer);
      } catch (error) {
        throw revoking ? await unrevoked(error) : error;
      }
    if (command.startsWith("lesson ")) {
      const { lessonCommand } = await import("../knowledge/lessons.js");
      const result = await owner((confirmation) =>
        lessonCommand(
          db,
          command,
          { ...args, confirmation },
          input,
          (run, expected) =>
            readProposal(runDirectory(homes().data, db.root, run), expected),
        ),
      );
      if (command !== "lesson evidence" || v["run-id"])
        return withoutCommits(db, result);
      const { lessonCandidates } = await import("../distillation/index.js");
      const { sensitive } = await import("../adapters/ask.js");
      const withhold = (text: string) => sensitive.test(text);
      return withoutCommits(
        db,
        { ...result, ...lessonCandidates(db, mission, withhold) },
        mission,
      );
    }
    if (command.startsWith("schedule ")) {
      const { scheduleCommand } = await import("../maestro/schedules.js");
      return await owner((confirmation) =>
        scheduleCommand(db, positionals[1], { ...args, confirmation }, input),
      );
    }
    if (skillRoute)
      return await (
        await import("../skills/index.js")
      ).skillsCommand(db, command, args);
    if (pluginRoute)
      return await (
        await import("../plugins/index.js")
      ).pluginsCommand(db, command, args);
    if (hostRoute)
      return await (
        await import("../hosts/index.js")
      ).hostsCommand(db, command, args);
    if (command === "control-center start") {
      const { startCenter } = await import("../control-api/index.js");
      const { limits, missionSummary } =
        await import("../distillation/index.js");
      const { sensitive } = await import("../adapters/ask.js");
      const { projectInbox } = await import("./inbox.js");
      const { comparesProject } = await import("../maestro/inbox.js");
      const result = await startCenter(
        db,
        port,
        !!v.live && !v.offline,
        (db) => (mission, size) =>
          missionSummary(db, mission, (text) => sensitive.test(text), {
            limit: limits[size],
          }),
        (db) => {
          const home = homes();
          const support = agentSupport(db, home);
          return {
            read: (current) => projectInbox(db, support, home, current),
            comparesProject: () => comparesProject(db.records),
          };
        },
      );
      keep = true;
      return raw === "ui"
        ? result
        : {
            ...result,
            notice:
              "The Control Center is now part of the Workbench, which this command opened. Pair with the new key file. Use squadron ui from now on.",
          };
    }
    if (extension) {
      const { intelligence, rate } =
        await import("../intelligence/commands.js");
      if (command.startsWith("foundry ") && command !== "foundry discover") {
        enforce(db, "docs.read", "project");
        enforce(db, "skill.read", "foundry");
        enforce(db, "skill.lock", "foundry");
      }
      enforce(db, "inventory", "project");
      if (v.online) enforce(db, "docs.refresh", "reviewed-publisher");
      if (command === "docs project" && execute)
        enforce(db, "docs.project", "public-summaries");
      if (command.startsWith("docs "))
        enforce(db, "docs.read", "documentation");
      if (command === "docs rate") {
        enforce(db, "report.write", "consultation-feedback");
        return rate(db, opt("id"), v.useful === "yes", !!args.dry);
      }

      const options = {
        ...args,
        mission,
        ...(v.legacy || v.destination
          ? { migration: { legacy: opt("legacy"), target: opt("destination") } }
          : {}),
      };
      return withoutCommits(
        db,
        await intelligence(db, command, options, v.file ? input() : undefined),
      );
    }
    switch (command) {
      case "harness catalog":
        enforce(db, "harness.read", "catalog");
        return load(safe(sibling, "config/catalog.yaml"));
      case "discover":
        enforce(db, "inventory", "project");
        return withoutCommits(
          db,
          (await import("../knowledge/index.js")).recognize(
            db,
            !!v.incremental,
          ),
        );
      case "knowledge query": {
        const { find, recall } = await import("../knowledge/index.js");
        enforce(db, "inventory", "project");
        if (v.text !== undefined) {
          enforce(db, "docs.read", "knowledge");
          return withoutCommits(
            db,
            find(db, opt("text"), v.kind as string | undefined),
          );
        }
        return withoutCommits(db, recall(db, opt("scope", "project")));
      }
      case "capabilities evaluate":
      case "route explain": {
        const { evaluate, recommend, route } =
          await import("../agents/index.js");
        const request = command === "route explain";
        const policyHash = request
          ? enforce(db, "host.read", "agents recommend").policyHash
          : undefined;
        if (request) enforce(db, "harness.read", "catalog");
        const modelPlan = request
          ? recommend({ ...v, role: v.role ?? "discovery" })
          : null;
        const result =
          command === "route explain"
            ? route(v as Record<string, string | boolean>)
            : evaluate();
        if (request)
          check(
            enforce(db, "host.read", "agents recommend").policyHash ===
              policyHash &&
              enforce(db, "harness.read", "catalog").policyHash === policyHash,
            "Routing policy changed",
          );
        db.commit([
          db.change(
            "runtime/capabilities.yaml",
            "Capability",
            "capabilities",
            result,
          ),
        ]);
        return modelPlan ? { ...result, modelPlan } : result;
      }
      case "spec validate":
        return trace(records, !!v.strict);
      case "adr list":
        return by("ADR");
      case "mission plan": {
        const graph = v.file
          ? input()
          : load(safe(pkg, "config/squadron.defaults.yaml"));
        return new Maestro(db, mission, agents).plan(graph, graph?.loop);
      }
      case "mission decide":
        return await owner((confirmation) => {
          const { answer, reason, digest } = v;
          return decideTask(
            db,
            mission,
            id(opt("task")),
            {
              ...{ answer, reason, digest },
              ...{ execute, confirmation },
            } as DecisionOptions,
            agents,
          );
        });
      case "agents review":
        return await owner((confirmation) => {
          const { decision, reason, digest } = v;
          return reviewRun(
            db,
            id(opt("id")),
            {
              ...{ decision, reason, digest },
              ...{ execute, confirmation },
            } as ReviewOptions,
            agents,
          );
        });
      case "agents chat": {
        const { chatTask } = await import("../maestro/chat-task.js");
        const { handOver } = await import("../adapters/runner/handover.js");
        return await handOver(
          db,
          homes(),
          () => chatTask(db, mission, agents),
          {
            client: v.client as string | undefined,
            execute: !!execute,
          },
        );
      }
      case "mission run":
      case "mission resume":
        return await runMission(command === "mission resume");
      case "mission autonomy":
      case "mission advance":
      case "mission handoff": {
        const { autonomyCommand, autonomyPosition, MissionAutonomy } =
          await import("../maestro/autonomy.js");
        const { deliverySteps } = await import("./delivery.js");
        const inspect = () =>
          enforce(db, "mission.inspect", mission, { mission }).policyHash;
        const policy = inspect();
        const file = v.file as string | undefined;
        // An unusable file stops here, before any step.
        if (file !== undefined) messageFile(root, file);
        const delivery = deliverySteps(db, homes(), { mission, file });
        const autonomy = new MissionAutonomy(db, mission, {
          delivery: delivery.view,
          optInDigest: () => agents.tasks.optInDigest(),
          agents,
        });
        const { contextNotice, contextUse } =
          await import("../maestro/context-use.js");
        if (command === "mission handoff") {
          const { missionHandoff } = await import("../maestro/handoff.js");
          const { summaryFor } = await import("../distillation/index.js");
          const { sensitive } = await import("../adapters/ask.js");
          const withhold = (text: string) => sensitive.test(text);
          const read = () =>
            agents.tasks.reading(() => ({
              position: autonomyPosition(autonomy),
              context: contextUse(db, mission, agents),
              summary: (limit: number) =>
                summaryFor(db, mission, withhold, limit),
            }));
          return missionHandoff(db, mission, read, !!execute);
        }
        const notice = () => contextNotice(db, mission, agents);
        const answer = (confirmation?: Confirmation) =>
          autonomyCommand(autonomy, {
            mode: v.mode as string | undefined,
            execute: !!execute,
            confirm: v.confirm as string | undefined,
            confirmation,
          });
        const minutes = waitMinutes(v.wait);
        if (!execute) {
          const view = agents.tasks.reading(() => ({
            ...answer(),
            ...notice(),
          }));
          check(inspect() === policy, "Stale mission policy");
          return view;
        }
        // Before the call. The result stays the only text on the standard output.
        const early = command === "mission advance" ? notice() : {};
        if (early.context)
          console.error(JSON.stringify({ mission, context: early.context }));
        const patience = minutes
          ? {
              minutes,
              // The result stays the only text on the standard output.
              waiting: (tasks: string[]) =>
                console.error(
                  JSON.stringify({ waiting: "YOUR_ANSWER", mission, tasks }),
                ),
            }
          : undefined;
        const result =
          command === "mission advance"
            ? await autonomy.advance(
                {
                  START_TASK: () => runMission(false),
                  RESUME: () => runMission(true),
                  ...delivery.steps,
                },
                patience,
              )
            : await owner(answer);
        // Refused, so there is no mode to describe.
        if (!("current" in result)) return result;
        // The sizes cannot be read without the policy either.
        const { current } = result;
        const unread =
          "reason" in current && current.reason === "POLICY_UNREADABLE";
        return { ...result, ...(unread ? {} : notice()) };
      }
      case "mission inbox": {
        const { inboxText, scopedInbox } = await import("./inbox.js");
        const { listed } = await import("../domain/inbox.js");
        const view = listed(scopedInbox(db, agents, homes()));
        settled();
        if (v.json) return view;
        console.log(inboxText(view));
        return;
      }
      case "mission context": {
        const { contextUse } = await import("../maestro/context-use.js");
        const inspect = () =>
          enforce(db, "mission.inspect", mission, { mission }).policyHash;
        const policy = inspect();
        const result = steady(db, () => contextUse(db, mission, agents));
        check(inspect() === policy, "Stale mission policy");
        if (!result) return recording(db, mission);
        if (result.alerts.length) process.exitCode = 2;
        return result;
      }
      case "mission acknowledge":
        return acknowledgeCommand(db, mission, {
          execute: !!execute,
          confirm: v.confirm as string | undefined,
          reason: v.reason as string | undefined,
        });
      case "mission status": {
        const inspect = () =>
          enforce(db, "mission.inspect", mission, { mission }).policyHash;
        const policy = inspect();
        // A copy depends on a process that can end meanwhile. The rest comes
        // from the records in memory and stays true at its sequence.
        const copies =
          steady(db, () => missionCopies(db, homes(), mission)) ??
          unknownCopies;
        const result = {
          ...recorded(db, () => missionStatus(db, mission)),
          ...copies,
        };
        check(inspect() === policy, "Stale mission policy");
        return withoutCommits(db, result, mission);
      }
      case "mission summary": {
        const { checkSummary, missionSummary } =
          await import("../distillation/index.js");
        const { savedSummary, summaryText } = await import("./summary.js");
        if (v.task) {
          const { taskSummary } = await import("../adapters/runner/summary.js");
          // It also reads the settings and the policy.
          const told = steady(db, () =>
            taskSummary(db, mission, String(v.task)),
          );
          settled();
          return told ?? recording(db, mission);
        }
        const { sensitive } = await import("../adapters/ask.js");
        const withhold = (text: string) => sensitive.test(text);
        if (v.file) {
          const result = checkSummary(
            db,
            mission,
            input(root, savedSummary),
            withhold,
          );
          settled();
          if (result.status !== "CURRENT") process.exitCode = 2;
          return result;
        }
        const number = (key: string) =>
          v[key] === undefined ? undefined : Number(v[key]);
        const result = missionSummary(db, mission, withhold, {
          limit: number("max-bytes"),
          at: number("at"),
        });
        settled();
        const status = "summary" in result ? result.summary.status : "PARTIAL";
        if (status === "PARTIAL") process.exitCode = 2;
        if (v.json || !("summary" in result)) return result;
        console.log(
          summaryText(
            result.summary,
            result.next,
            result.status === "HISTORICAL",
          ),
        );
        return;
      }
      case "mission drift": {
        const { missionDrift } = await import("../maestro/drift.js");
        const result = missionDrift(db, mission, execute, agents);
        if (result.alerts.length) process.exitCode = 2;
        return withoutCommits(db, result, mission);
      }
      case "checkpoint list":
        enforce(db, "mission.inspect", mission, { mission });
        return withoutCommits(
          db,
          by("Checkpoint").filter((c) => c.spec.mission === mission),
          mission,
        );
      case "runbook migrate": {
        if (!execute)
          return {
            status: "DRY_RUN",
            files: [
              ".squadron/policies/governance.yaml",
              "runbook/schemas/record.governance-v1.schema.json",
            ],
          };
        const lease = db.lease("schema-migration", 30000);
        try {
          db.current();
          installExtension(root);
          const path = "operations/governance-migration.yaml";
          if (!db.records.has(path))
            db.commit(
              [
                db.change(path, "Operation", "governance-migration", {
                  steps: [
                    "Retained v3 and Foundry schemas. Installed missing policies and the governance schema.",
                  ],
                  status: "RECORDED",
                }),
              ],
              lease,
            );
          return { status: "CURRENT", sequence: db.seq };
        } finally {
          db.release(lease);
        }
      }
      case "runbook validate":
        return { ...summary, sequence: db.seq };
      case "runbook index":
        enforce(db, "mission.inspect", "journal");
        return db.index();
      case "runbook status":
        enforce(db, "mission.inspect", "journal");
        return withoutCommits(db, {
          sequence: db.seq,
          missions: by("Mission"),
        });
      case "runbook append":
        return execute ? append(db, valid(input())) : { status: "DRY_RUN" };
      case "runbook export":
      case "handoff export":
        enforce(db, "handoff.export", "local-bundle");
        return bundle(db, id(opt("id", "handoff-" + db.seq)));
      case "evidence list":
        enforce(db, "conformance.read", "evidence");
        return withoutCommits(db, by("Evidence"));
      case "quality status":
        enforce(db, "conformance.read", "quality");
        return withoutCommits(
          db,
          (await import("../quality/index.js")).gates(records, db.events),
        );
      case "report executive":
      case "report technical":
        return withoutCommits(
          db,
          (await import("./reports.js")).report(
            db,
            records,
            summary.unverified,
            command === "report technical",
          ),
        );
      case "verify":
        return (await import("./evidence.js")).verifyRun(
          db,
          records,
          sibling,
          opt("run-id"),
          opt("contract"),
        );
      case "api serve": {
        const motor = new Maestro(db, mission);
        enforce(db, "mission.inspect", mission, { mission });
        const status = () => {
          enforce(db, "mission.inspect", mission, { mission });
          db.reload();
          return {
            state:
              db.records.get(motor.base + "mission.yaml")?.spec.state ??
              "UNKNOWN",
          };
        };
        const { serve } = await import("../api/index.js");
        serve(port, status).once("error", (e) => {
          db.close();
          console.error(JSON.stringify({ error: e.message }));
          process.exitCode = 1;
        });
        keep = true;
        return;
      }
      case "docs build":
      case "docs preview":
        return (await import("./portal.js")).portal(
          db,
          records,
          command === "docs preview",
          !!v.sample,
          port,
        );
      default:
        throw Error("Unknown command. See --help");
    }
  } finally {
    if (!keep) db.close();
  }
}
