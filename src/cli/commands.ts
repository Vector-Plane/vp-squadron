import { configuration } from "../config/setup.js";
import { currentSettings, homes, rawHash } from "../config/local.js";
import { diagnostics } from "../config/doctor.js";
import { workspace } from "../workspace/index.js";
import { distribution } from "../distribution/index.js";
import { lifecycle } from "../backup/index.js";
import {
  profiles,
  profile,
  plan,
  defaults,
  limits,
} from "../profiles/index.js";
import { bindProfile } from "../profiles/limits.js";
import { terminal } from "./setup/index.js";
import { installExtension } from "../intelligence/registry.js";
import { assurance } from "../assurance/index.js";
import { skillsCommand } from "../skills/index.js";
import { pluginsCommand } from "../plugins/index.js";
import { hostsCommand } from "../hosts/index.js";
import { live } from "../live/index.js";
import { replay } from "../control-api/state.js";
import { startCenter } from "../control-api/index.js";
import { serveMcp } from "../interoperability/mcp.js";
import { enforce } from "../governance/index.js";
import { verifyCenter } from "../evidence/center.js";
import { verifyFoundry } from "../evidence/foundry.js";
import { blueprint, intelligence } from "../intelligence/commands.js";
import * as fs from "node:fs";
import { dirname, basename } from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "node:http";
import { check, id, pkg, safe, target, digest } from "../policies/files.js";
import { load, valid } from "../domain/record.js";
import { agents, evaluate, route } from "../agents/index.js";
import { Journal, files } from "../storage/journal.js";
import { trace } from "../specs/index.js";
import { init, append, bundle, reconcile } from "../runbook/index.js";
import { recognize, recall } from "../knowledge/index.js";
import { Maestro } from "../maestro/index.js";
import { serve } from "../api/index.js";
import { render } from "../publication/index.js";
import { verify } from "../evidence/index.js";
import { gates } from "../quality/index.js";
function preview(out: string, port: number, expected: string) {
  check(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    "Use port 1024..65535",
  );
  const html = fs.readFileSync(safe(out, "index.html"));
  check(digest(html) === expected, "Preview integrity mismatch");
  createServer((req, res) => {
    if (
      req.headers.host !== "127.0.0.1:" + port ||
      req.method !== "GET" ||
      !["/", "/index.html"].includes(req.url ?? "")
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    res.end(html);
  })
    .listen(port, "127.0.0.1", () =>
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + port })),
    )
    .once("error", (e) => {
      console.error(JSON.stringify({ error: e.message }));
      process.exitCode = 1;
    });
}
export async function main() {
  const options: Record<string, { type: "boolean" | "string" }> = {};
  for (const k of [
    "help",
    "quick",
    "local",
    "live",
    "plan",
    "all",
    "step",
    "non-interactive",
    "json",
    "dry-run",
    "execute",
    "incremental",
    "illustrate",
    "critical",
    "sample",
    "strict",
    "offline",
    "online",
    "force",
  ])
    options[k] = { type: "boolean" };
  for (const k of [
    "workspace",
    "origin",
    "kind",
    "channel",
    "config",
    "digest",
    "sha256",
    "confirm",
    "profile",
    "target",
    "component",
    "technology",
    "version",
    "topic",
    "task",
    "legacy",
    "destination",
    "contract",
    "path",
    "intent",
    "source",
    "type",
    "capability",
    "action",
    "environment",
    "after",
    "id",
    "mission",
    "role",
    "scope",
    "domain",
    "effort",
    "budget",
    "exclude",
    "port",
    "file",
    "run-id",
  ])
    options[k] = { type: "string" };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options,
  });
  const raw = positionals.join(" ");
  if (v.plan) v["dry-run"] = true;
  check(!(v.live && v.local), "Choose one UI mode");
  const isExchange = positionals[0] === "exchange";
  const prefix =
    isExchange && ["registry", "pack"].includes(positionals[1]) ? 3 : 2;
  const command = ["ui", "start"].includes(raw)
    ? "control-center start"
    : isExchange
      ? positionals.slice(0, prefix).join(" ")
      : raw;
  if (isExchange)
    check(positionals.length <= prefix + 1, "Use a single package handle");
  if (command === "control-center start" && v["dry-run"])
    return { status: "DRY_RUN", network: "loopback", sharing: false };
  check(!v.execute || !v["dry-run"], "Conflicting execution flags");
  const root = target(String(v.target ?? "."));
  if (command === "setup" || command.startsWith("config ") || !command)
    check(
      !v.profile && !(v.quick && v.config),
      "Choose one setup mode. Select profiles via --config or the advanced wizard.",
    );
  const tty = !!(
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.CI &&
    !v["non-interactive"] &&
    !v.json &&
    !v["dry-run"]
  );
  const o = { ...v, dry: !!v["dry-run"], execute: !!v.execute };
  if (!command || (command === "setup" && tty && !v.config && !v.execute)) {
    if (!tty)
      return {
        status: "BLOCKED",
        reason:
          "Use squadron --help or setup --non-interactive --config FILE.yaml [--execute]",
      };
    return terminal(root, !!command, !!v.quick);
  }
  if (
    command === "doctor" ||
    command === "status" ||
    command === "control-center status"
  ) {
    let active;
    try {
      active = currentSettings();
    } catch {
      return diagnostics(root);
    }
    if (active) bindProfile(() => limits(active));
    return diagnostics(root);
  }
  if (command === "stop" || command === "control-center stop")
    return {
      status: "BLOCKED",
      reason:
        "Use Ctrl+C in the foreground service terminal. No PID is signalled.",
    };
  if (
    command === "setup" ||
    /^config (show|validate|plan|apply|restore)$/.test(command)
  )
    return configuration(command, o);
  if (command === "profiles list") return profiles;
  const pin = rawHash();
  const c = currentSettings();
  if (command === "profiles inspect")
    return profile(String(v.profile ?? c?.profile ?? "STANDALONE"));
  if (command === "deployment plan")
    return plan(
      c ?? defaults(),
      String(v.profile ?? c?.profile ?? "STANDALONE"),
    );
  check(
    !v.profile || !c || v.profile === c.profile,
    "Reconfigure the active profile before changing modes.",
  );
  if (command === "live start")
    check(!v.offline, "Live preview disabled offline");
  const selected = c ?? (v.profile ? defaults(String(v.profile)) : null);
  if (
    selected ||
    command === "control-center start" ||
    command.startsWith("live ")
  ) {
    bindProfile(() => {
      check(pin === rawHash(), "Profile changed. Restart and reconcile.");
      return selected ? limits(selected) : null;
    });
  }
  if (selected) {
    check(
      !v.online || selected.documentation === "reviewed",
      "Online access disabled by local settings.",
    );
    check(
      selected.profile !== "CI_CD" ||
        !["api serve", "docs preview", "control-center start"].includes(
          command,
        ),
      "Listener disabled in CI_CD",
    );
  }
  const args = { ...o, retentionDays: selected?.retentionDays ?? 30 };
  if (
    /^workspace (add|list|reconcile|select|remove|inspect|link|impact|graph|export|import|plan|run|resume)$/.test(
      command,
    )
  )
    return workspace(
      command,
      { ...args, workspace: v.workspace ?? selected?.workspace },
      root,
      homes().data,
    );
  if (
    /^(install|update|rollback|uninstall|distribution (inspect|verify))$/.test(
      command,
    )
  ) {
    check(
      !v.execute || tty,
      "Installation changes require an interactive terminal without CI or --json.",
    );
    return distribution(command, args, root, homes().data);
  }
  if (
    /^(data (inventory|retention)|backup (create|verify|restore)|export|import)$/.test(
      command,
    )
  )
    return lifecycle(command, args, root, homes().data);

  const opt = (name: string, fallback = "") => String(v[name] ?? fallback);
  const mission = id(opt("mission", "demo"));
  const port = Number(
    opt(
      "port",
      command === "docs preview"
        ? "4318"
        : command === "control-center start"
          ? raw === "ui"
            ? "4350"
            : String(selected?.port ?? 4320)
          : "4317",
    ),
  );
  const sibling = safe(dirname(root), basename(root) + "-harness-e2e");
  const execute = v.execute && !v["dry-run"];
  const input = (base = root) => {
    const file = opt("file");
    check(
      /^[\w./-]+\.yaml$/.test(file) &&
        file
          .split("/")
          .every((s) => !s.startsWith(".") || s === "." || s === ".squadron") &&
        !/(secret|credential|passwd|token|private)/i.test(file),
      "Specify a reviewed YAML file",
    );
    return load(safe(base, file));
  };
  const assuranceRoute =
    /^(intent inspect|requirements validate|trace explain|graph export|impact plan|polic(?:y|ies) explain|approval (?:status|revoke)|tools (?:list|inspect|authorize|invoke)|trust (?:inventory|sbom)|provenance (?:record|verify)|release (?:propose|readiness)|mission simulate|budget (?:forecast|status)|observe (?:timeline|trace)|conformance (?:catalog|run|report))$/.test(
      command,
    );
  const skillRoute = /^(skills |git |runbook skills$)/.test(command);
  const pluginRoute = command.startsWith("plugins ");
  const hostRoute =
    /^(host |runtime |session |harness (list|discover|inspect|plan|report)$)/.test(
      command,
    );
  const extension =
    /^(foundry|stack|blueprint) |^docs (query|status|export|discover|resolve|refresh|project)$/.test(
      command,
    );
  check(
    !v.online ||
      (!v.offline &&
        !v["dry-run"] &&
        ["docs resolve", "docs refresh"].includes(command)),
    "Network access requires docs resolve or refresh and cannot be used offline or during a dry run",
  );
  check(!v.force || v.online, "--force requires --online");
  check(!v.execute || !v["dry-run"], "Conflicting execution flags");
  check(
    !v["dry-run"] ||
      extension ||
      isExchange ||
      command === "live start" ||
      assuranceRoute ||
      skillRoute ||
      pluginRoute ||
      hostRoute ||
      command === "mission plan" ||
      [
        "init",
        "harness init",
        "handoff import",
        "runbook append",
        "runbook restore",
        "runbook migrate",
      ].includes(command),
    "No dry-run for this command",
  );
  if (command.startsWith("blueprint "))
    return blueprint(command, opt("id"), opt("version") || undefined);
  if (command === "init") {
    check(v.target, "Explicit --target required");
    return init(root, !!v["dry-run"]);
  }
  if (command === "agents list") return agents();
  if (command === "runbook restore" || command === "handoff import") {
    if (!execute) return { status: "DRY_RUN", root };
    return reconcile(
      root,
      command === "handoff import" ? valid(input(process.cwd())) : undefined,
    );
  }
  if (command === "harness init") {
    check(!fs.existsSync(sibling), "Preserving existing sibling");
    if (execute) {
      const paths = [
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "README.md",
        "config/catalog.yaml",
        "src/cli.ts",
        "src/workflows.ts",
        "src/foundry.ts",
        "src/center.ts",
        "src/planning.ts",
        "src/workbench.ts",
        "src/release.ts",
      ];
      fs.mkdirSync(sibling, { mode: 0o700 });
      for (const file of paths) {
        const dest = safe(sibling, file);
        fs.mkdirSync(dirname(dest), { recursive: true });
        fs.copyFileSync(
          safe(pkg, "templates/harness-e2e/" + file),
          dest,
          fs.constants.COPYFILE_EXCL,
        );
      }
      fs.writeFileSync(
        safe(sibling, ".gitignore"),
        "node_modules/\ndist/\nevidence/\nreports/\n.env*\n",
        { flag: "wx" },
      );
    }
    return { sibling, status: execute ? "SCAFFOLDED" : "DRY_RUN" };
  }

  const db = new Journal(root, false, isExchange && !execute);
  let keep = false;
  try {
    if (isExchange) {
      db.project();

      return await (
        await import("../exchange/index.js")
      ).exchange(db, command, { ...o, query: positionals[prefix] });
    }
    if (/^live (start|status|stop)$/.test(command))
      return await live(db, command, o);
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
    if (command === "mission pause") return new Maestro(db, mission).pause();
    if (!["mission run", "mission resume"].includes(command)) db.project();
    const summary = trace(records);
    const by = (kind: string) => records.filter((r) => r.kind === kind);
    const args = { ...v, dry: !!v["dry-run"], execute: !!execute };
    if (assuranceRoute || (command === "mission plan" && args.dry))
      return assurance(
        db,
        command === "mission plan" ? "mission simulate" : command,
        args,
        input,
      );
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
    if (command === "mcp serve") {
      await serveMcp(db);
      return;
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

      const options = {
        ...v,
        dry: !!v["dry-run"],
        execute: !!execute,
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
    const motor = new Maestro(db, mission);
    const out = safe(root, ".squadron/site");
    switch (command) {
      case "harness catalog":
        enforce(db, "harness.read", "catalog");
        return load(safe(sibling, "config/catalog.yaml"));
      case "discover":
        enforce(db, "inventory", "project");
        return recognize(db, !!v.incremental);
      case "knowledge query":
        enforce(db, "inventory", "project");
        return recall(db, opt("scope", "project"));
      case "capabilities evaluate":
      case "route explain": {
        const result =
          command === "route explain"
            ? route(v as Record<string, string | boolean>)
            : evaluate();
        db.commit([
          db.change(
            "runtime/capabilities.yaml",
            "Capability",
            "capabilities",
            result,
          ),
        ]);
        return result;
      }
      case "spec validate":
        return trace(records, !!v.strict);
      case "adr list":
        return by("ADR");
      case "mission plan": {
        const graph = v.file
          ? input()
          : load(safe(pkg, "config/squadron.defaults.yaml"));
        return motor.plan(graph, graph?.loop);
      }
      case "mission run":
      case "mission resume":
        return await motor.run(command.endsWith("resume"));
      case "mission status":
        enforce(db, "mission.inspect", mission, { mission });
        return motor.status();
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
      case "report technical": {
        enforce(db, "mission.inspect", "journal");
        enforce(db, "conformance.read", "quality");
        const review = gates(records, db.events);
        const progress = by("Mission").map((m) => ({
          id: m.metadata.id,
          state: m.spec.state,
        }));
        const coverage = by("Evidence").map((e) => ({
          run: e.spec.run,
          status: e.spec.status,
          observations: e.spec.observations,
        }));
        const report = {
          decision: review.status,
          progress,
          coverage,
          unverified: summary.unverified,
        };
        return command.endsWith("technical")
          ? {
              ...report,
              gates: review.gates,
              evidence: by("Evidence"),
              findings: by("Finding"),
              latest: by("Checkpoint").at(-1),
              sequence: db.seq,
            }
          : report;
      }
      case "verify": {
        enforce(db, "harness.read", "evidence");
        enforce(db, "conformance.read", "evidence");
        const run = id(opt("run-id")),
          directory = safe(sibling, "evidence/" + run);
        check(
          !v.contract || v.contract === "foundry" || v.contract === "center",
          "Unknown contract",
        );
        const result =
          v.contract === "center"
            ? verifyCenter(directory)
            : v.contract === "foundry"
              ? verifyFoundry(
                  directory,
                  db.records.get("architecture/scaffold-manifest.yaml")?.spec,
                )
              : verify(directory);
        const path = "quality/evidence/" + run + ".yaml";
        const previous = db.records.get(path);
        const payload = {
          ...result,
          method: result.rules,
          run,
          digest:
            "sha256" in result ? result.sha256 : digest(JSON.stringify(result)),
          environment: "loopback",
          provenance: "UNATTESTED",
          scenarioIds:
            v.contract === "center"
              ? ["center"]
              : v.contract === "foundry"
                ? ["foundry-http-v1"]
                : "scenario" in result && result.scenario === "all"
                  ? ["control", "session"]
                  : (previous?.spec.scenarioIds ?? []),
          evaluationProject: by("Manifest")[0].spec.project,
        };
        if (
          !previous ||
          JSON.stringify(previous.spec) !== JSON.stringify(payload)
        ) {
          const change = db.change(
            path,
            "Evidence",
            "http-" + run,
            payload,
            "GATE_EVALUATED",
          );
          trace([...records.filter((r) => r !== previous), change.record]);
          db.commit([change]);
        }
        return result;
      }
      case "api serve": {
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
          db.db.close();
          console.error(JSON.stringify({ error: e.message }));
          process.exitCode = 1;
        });
        keep = true;
        return;
      }
      case "docs build":
      case "docs preview": {
        enforce(db, "docs.build", "public-portal");
        const build = by("Build").find((r) => r.metadata.id === "site-build");
        const viewing = command === "docs preview";
        if (viewing) check(build, "Build first");
        const sample = viewing ? build?.spec.sample : !!v.sample;
        const base = pkg + "examples/sample-runbook";
        const pages = sample
          ? files(base).map((p) => valid(load(safe(base, p))))
          : records;
        trace(pages);
        const info = render(pages, viewing ? undefined : out);
        if (viewing) {
          check(
            build?.spec.digest === info.digest,
            "Stale preview. Build again",
          );
          return preview(out, port, info.digest);
        }
        db.commit([
          db.change("publication/build.yaml", "Build", "site-build", {
            ...info,
            sample: !!v.sample,
          }),
        ]);
        return info;
      }

      default:
        throw Error("Unknown command. See --help");
    }
  } finally {
    if (!keep) db.db.close();
  }
}
