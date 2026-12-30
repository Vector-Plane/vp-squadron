import { continuityView } from "../domain/continuity.js";
import { installExtension } from "../intelligence/registry.js";
import { assurance } from "../assurance/index.js";
import { intentHistory } from "../assurance/history.js";
import { skillsCommand } from "../skills/index.js";
import { pluginsCommand } from "../plugins/index.js";
import { hostsCommand } from "../hosts/index.js";
import { live } from "../live/index.js";
import { replay } from "../control-api/state.js";
import { startCenter } from "../control-api/index.js";
import { enforce } from "../governance/index.js";
import { intelligence, rate } from "../intelligence/commands.js";
import { check, id, safe, pkg } from "../policies/files.js";
import { load, valid } from "../domain/record.js";
import { evaluate, route, recommend } from "../agents/index.js";
import { Journal } from "../storage/journal.js";
import { importCustody } from "../storage/quarantine.js";
import { append, bundle } from "../runbook/index.js";
import { trace } from "../specs/index.js";
import { lessonCommand } from "../knowledge/lessons.js";
import { recognize, recall, find } from "../knowledge/index.js";
import { acknowledgeCommand } from "../maestro/acknowledge.js";
import { messageFile } from "../skills/git.js";
import { autonomyCommand, MissionAutonomy } from "../maestro/autonomy.js";
import { Maestro } from "../maestro/index.js";
import { decideTask, reviewRun } from "../maestro/decision.js";
import { agentSupport } from "../adapters/runner/mission.js";
import { optIn } from "../adapters/runner/opt-in.js";
import { homes } from "../config/local.js";
import { settleCommands } from "../maestro/commands.js";
import { missionDrift } from "../maestro/drift.js";
import { overtaken, scheduleCommand } from "../maestro/schedules.js";
import { serve } from "../api/index.js";
import { gates } from "../quality/index.js";
import type { Invocation } from "./arguments.js";
import { deliveryCommand, deliverySteps } from "./delivery.js";
import { historyText } from "./intent.js";
import { portal } from "./portal.js";
import { verifyRun } from "./evidence.js";
import { report } from "./reports.js";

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
  input: (base?: string) => ReturnType<typeof load>;
  invocation: Invocation;
  group: ReturnType<typeof routeGroup>;
}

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
  const readOnly =
    queries.has(command) ||
    v.text !== undefined ||
    (command.startsWith("lesson ") && !execute) ||
    (command === "mission plan" && args.dry) ||
    (/^(intent (approve|reject)|delivery \w+)$/.test(command) && !execute) ||
    (/^(mission (acknowledge|decide|autonomy|advance)|agents review)$/.test(
      command,
    ) &&
      !execute) ||
    (command.startsWith("schedule ") && !execute) ||
    (command === "mission drift" && !execute) ||
    (isExchange && !execute) ||
    (diagnostics.has(command) && importCustody(root) !== null);
  const db = new Journal(root, false, readOnly);
  let keep = false;
  try {
    if (isExchange) {
      db.project();

      return await (
        await import("../exchange/index.js")
      ).exchange(db, command, { ...args, query: positionals[prefix] });
    }
    if (/^live (start|status|stop)$/.test(command))
      return await live(db, command, args);
    if (command === "events replay") {
      const after = Number(v.after ?? 0);
      check(
        Number.isSafeInteger(after) && after >= 0 && after <= db.seq,
        "Invalid journal cursor",
      );
      return replay(db, after);
    }
    const records = [...db.records.values()];
    if (command === "runbook reconcile") {
      db.project(true);
      return db.index();
    }
    if (command === "mission pause")
      return new Maestro(db, mission).pause(!!v["cancel-agents"]);
    // These check the files themselves, once they know that no mission runs.
    if (!/^mission (run|resume|autonomy|advance)$/.test(command))
      try {
        db.project();
      } catch (error) {
        throw command.startsWith("schedule ") ? overtaken(error) : error;
      }
    // Before the reference check, so a missing link shows as a gap.
    if (command === "intent history") {
      const view = intentHistory(db, mission);
      if (v.json || view.status === "BLOCKED") return view;
      console.log(historyText(view));
      if (view.status !== "OBSERVED") process.exitCode = 2;
      return;
    }
    if (command.startsWith("delivery "))
      return await deliveryCommand(db, homes(), command, v);
    const agents = agentSupport(db, homes());
    const runMission = async (resume: boolean) => {
      enforce(db, resume ? "mission.resume" : "mission.run", mission, {
        mission,
      });
      // An explicit resume takes over an execution that ended without a
      // result. Nothing settles while a writer lease is live.
      settleCommands(db, { mission, takeover: () => resume });
      return await new Maestro(db, mission, agents).run(resume);
    };
    const summary = trace(records);
    const by = (kind: string) => records.filter((r) => r.kind === kind);
    if (assuranceRoute || (command === "mission plan" && args.dry))
      return assurance(
        db,
        command === "mission plan" ? "mission simulate" : command,
        args,
        input,
        agents.tasks,
      );
    if (command.startsWith("lesson "))
      return lessonCommand(db, command, args, input);
    if (command.startsWith("schedule "))
      return scheduleCommand(db, positionals[1], args, input);
    if (skillRoute) return await skillsCommand(db, command, args);
    if (pluginRoute) return await pluginsCommand(db, command, args);
    if (hostRoute) return await hostsCommand(db, command, args);
    if (command === "control-center start") {
      const result = await startCenter(
        db,
        port,
        raw === "ui",
        !!v.live && !v.offline,
      );
      keep = true;
      return result;
    }
    if (extension) {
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
      return await intelligence(
        db,
        command,
        options,
        v.file ? input() : undefined,
      );
    }
    switch (command) {
      case "harness catalog":
        enforce(db, "harness.read", "catalog");
        return load(safe(sibling, "config/catalog.yaml"));
      case "discover":
        enforce(db, "inventory", "project");
        return recognize(db, !!v.incremental);
      case "knowledge query":
        enforce(db, "inventory", "project");
        if (v.text !== undefined) {
          enforce(db, "docs.read", "knowledge");
          return find(db, opt("text"), v.kind as string | undefined);
        }
        return recall(db, opt("scope", "project"));
      case "capabilities evaluate":
      case "route explain": {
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
        return decideTask(
          db,
          mission,
          id(opt("task")),
          { answer: v.answer, digest: v.digest, execute } as DecisionOptions,
          agents,
        );
      case "agents review":
        return reviewRun(
          db,
          id(opt("id")),
          { decision: v.decision, digest: v.digest, execute } as ReviewOptions,
          agents,
        );
      case "mission run":
      case "mission resume":
        return await runMission(command === "mission resume");
      case "mission autonomy":
      case "mission advance": {
        enforce(db, "mission.inspect", mission, { mission });
        const file = v.file as string | undefined;
        // An unusable file stops here, before any step.
        if (file !== undefined) messageFile(root, file);
        const delivery = deliverySteps(db, homes(), { mission, file });
        const autonomy = new MissionAutonomy(db, mission, {
          delivery: delivery.view,
          optInDigest: () => {
            const found = optIn(root);
            return typeof found === "string" ? null : found.digest;
          },
          agents,
        });
        if (command === "mission advance" && execute)
          return await autonomy.advance({
            START_TASK: () => runMission(false),
            RESUME: () => runMission(true),
            ...delivery.steps,
          });
        return autonomyCommand(autonomy, {
          mode: v.mode as string | undefined,
          execute: !!execute,
          confirm: v.confirm as string | undefined,
        });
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
        const result = {
          ...new Maestro(db, mission).status(),
          continuity: continuityView(db)(mission),
        };
        check(inspect() === policy, "Stale mission policy");
        db.current();
        return result;
      }
      case "mission drift": {
        const result = missionDrift(db, mission, execute, agents);
        if (result.alerts.length) process.exitCode = 2;
        return result;
      }
      case "checkpoint list":
        enforce(db, "mission.inspect", mission, { mission });
        return by("Checkpoint").filter((c) => c.spec.mission === mission);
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
        return db.index();
      case "runbook status":
        enforce(db, "mission.inspect", "journal");
        return { sequence: db.seq, missions: by("Mission") };
      case "runbook append":
        return execute ? append(db, valid(input())) : { status: "DRY_RUN" };
      case "runbook export":
      case "handoff export":
        enforce(db, "handoff.export", "local-bundle");
        return bundle(db, id(opt("id", "handoff-" + db.seq)));
      case "evidence list":
        enforce(db, "conformance.read", "evidence");
        return by("Evidence");
      case "quality status":
        enforce(db, "conformance.read", "quality");
        return gates(records, db.events);
      case "report executive":
      case "report technical":
        return report(
          db,
          records,
          summary.unverified,
          command === "report technical",
        );
      case "verify":
        return verifyRun(db, records, sibling, opt("run-id"), opt("contract"));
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
        return portal(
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
