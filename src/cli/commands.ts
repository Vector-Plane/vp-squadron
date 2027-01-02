import {
  currentSettings,
  homes,
  rawHash,
  settingsPath,
} from "../config/local.js";
import {
  profiles,
  profile,
  plan,
  defaults,
  limits,
} from "../profiles/index.js";
import { bindProfile } from "../profiles/limits.js";
import * as fs from "node:fs";
import { dirname, basename } from "node:path";
import { check, id, pkg, safe, target } from "../policies/files.js";
import { load, loadBundle, valid } from "../domain/record.js";
import { importCustody, refusal } from "../storage/quarantine.js";
import { parseInvocation } from "./arguments.js";
import { confirmed, interactive } from "./confirmation.js";

export async function main() {
  const invocation = parseInvocation(process.argv.slice(2));
  if ("status" in invocation) return invocation;
  const {
    command,
    raw,
    readerCommand,
    exchangeRead,
    isExchange,
    flags: v,
  } = invocation;
  if (command === "control-center start" && v["dry-run"])
    return { status: "DRY_RUN", network: "loopback", sharing: false };
  check(!v.execute || !v["dry-run"], "Conflicting execution flags");
  let root: string;
  try {
    const named = String(v.target ?? ".");
    // The editor starts this command in the copy, away from the project.
    const chat = command === "mcp serve" && v.chat !== undefined;
    if (chat) process.chdir(named);
    root = target(chat ? "." : named);
  } catch (error) {
    if (readerCommand || exchangeRead || command.startsWith("decision "))
      return unavailable(command);
    throw error;
  }
  const tty = !!(
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.CI &&
    !v["non-interactive"] &&
    !v.json &&
    !v["dry-run"]
  );
  const o = invocation.options;
  if (command === "live start" && o.execute && !o.dry && !tty)
    return {
      status: "BLOCKED",
      reason:
        "Live sharing requires an interactive terminal. Omit --execute for a preview.",
    };
  if (!command || (command === "setup" && tty && !v.config && !v.execute)) {
    if (!tty)
      return {
        status: "BLOCKED",
        reason:
          "Use squadron --help or setup --non-interactive --config FILE.yaml [--execute]",
      };
    const { terminal } = await import("./setup/index.js");
    return terminal(root, !!command, !!v.quick);
  }
  if (
    command === "doctor" ||
    command === "status" ||
    command === "control-center status"
  ) {
    const { diagnostics } = await import("../config/doctor.js");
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
  ) {
    const { configuration } = await import("../config/setup.js");
    const { confirmed, interactive } = await import("./confirmation.js");
    return confirmed(
      (confirmation) => configuration(command, o, root, confirmation),
      interactive(v),
      () => undefined,
    );
  }
  if (command === "profiles list") return profiles;
  let pin: ReturnType<typeof rawHash>;
  let c: ReturnType<typeof currentSettings>;
  const decision = command.startsWith("decision ");
  const supervisor = command.startsWith("maestro ");
  const autoresume = command === "maestro autoresume";
  try {
    pin = rawHash();
    c = currentSettings();
    if (decision || supervisor)
      check((pin === null) === (c === null), "Profile changed");
  } catch (error) {
    if (
      exchangeRead ||
      command === "runtime status" ||
      command === "observe status" ||
      command === "observe review" ||
      decision ||
      supervisor
    )
      return unavailable(command);
    throw error;
  }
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
    decision ||
    supervisor ||
    command === "control-center start" ||
    command.startsWith("live ")
  ) {
    bindProfile(() => {
      check(
        (decision || supervisor) && pin === null
          ? !fs.existsSync(settingsPath())
          : pin === rawHash(),
        "Profile changed. Restart and reconcile.",
      );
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

  // These routes hide every failure cause. State this one before they start.
  const custody = importCustody(root);
  if (custody && (supervisor || (decision && v.execute)))
    return refusal(custody);
  if (supervisor && !autoresume) {
    if (selected?.profile === "CI_CD") return unavailable(command);
    const verb = invocation.positionals[1];
    const support =
      verb === "serve"
        ? (await import("../adapters/runner/mission.js")).agentSupport
        : undefined;
    return (await import("../maestro/supervisor.js")).supervise(
      root,
      verb,
      String(v.mission ?? ""),
      String(v["due-at"] ?? ""),
      String(v["latest-start"] ?? ""),
      support && ((db) => support(db, homes())),
    );
  }
  if (command === "recovery release" || command === "recovery settle") {
    const { confirmed, interactive } = await import("./confirmation.js");
    const { release } = await import("../recovery/release.js");
    const { settleImported } = await import("../recovery/settle.js");
    const act = command === "recovery release" ? release : settleImported;
    const request = {
      id: v.id as string | undefined,
      execute: o.execute && !o.dry,
      confirm: v.confirm as string | undefined,
    };
    // Each call opens the journal again, so there is nothing to renew.
    return confirmed<unknown>(
      (confirmation) => act(root, { ...request, confirmation }),
      interactive(v),
      () => null,
    );
  }
  if (autoresume && selected?.profile === "CI_CD") return unavailable(command);
  if (command.startsWith("decision ")) {
    const { decisionCommand } = await import("./decision.js");
    return decisionCommand(root, invocation);
  }
  if (readerCommand || exchangeRead)
    return (await import("./readers.js")).readCommand(root, invocation);
  const agentAction =
    /^agents (run|inspect|findings|allow|settle|clean|copies|limit|usage|release)$/.exec(
      command,
    )?.[1];
  if (agentAction) {
    const runner = await import("../adapters/runner/index.js");
    const actions: Record<
      string,
      (...args: Parameters<typeof runner.runAgent>) => Promise<unknown>
    > = {
      run: runner.runAgent,
      inspect: runner.inspectRun,
      findings: runner.runFindings,
      allow: runner.allowProject,
      settle: runner.settleRun,
      clean: runner.cleanRun,
      copies: runner.agentCopies,
      release: runner.releaseRun,
      limit: runner.limitAgents,
      usage: runner.agentUsage,
    };
    // Each call opens the project again, so there is nothing to renew.
    return confirmed(
      (confirmation) =>
        actions[agentAction](root, { ...o, confirmation }, homes()),
      interactive(v),
      () => {},
    );
  }
  const args = { ...o, retentionDays: selected?.retentionDays ?? 30 };
  if (
    /^workspace (add|list|reconcile|select|remove|inspect|link|impact|graph|export|import|plan|run|resume)$/.test(
      command,
    )
  )
    return (await import("../workspace/index.js")).workspace(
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
    const { distribution } = await import("../distribution/index.js");
    const { confirmed, interactive } = await import("./confirmation.js");
    return confirmed(
      (confirmation) =>
        distribution(command, args, root, homes().data, confirmation),
      interactive(v),
      () => undefined,
    );
  }
  if (
    /^(data (inventory|retention)|backup (create|verify|restore)|export|import)$/.test(
      command,
    )
  )
    return (await import("../backup/index.js")).lifecycle(
      command,
      args,
      root,
      homes().data,
      homes().config,
    );
  if (command === "backup drill")
    return (await import("../backup/drill.js")).drill(args, root, homes().data);
  if (command === "backup key create") {
    const { config, data, state, cache } = homes();
    const reserved = [state, cache];
    const { createRecoveryKey } = await import("../backup/recipient.js");
    return createRecoveryKey(args, { config, data, reserved });
  }

  const opt = invocation.option;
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
  const input = (base = root, read = load) => {
    const file = opt("file");
    check(
      /^[\w./-]+\.yaml$/.test(file) &&
        file
          .split("/")
          .every((s) => !s.startsWith(".") || s === "." || s === ".squadron") &&
        !/(secret|credential|passwd|token|private)/i.test(file),
      "Specify a reviewed YAML file",
    );
    return read(safe(base, file));
  };

  const { projectCommand, routeGroup } = await import("./project.js");
  const group = routeGroup(command);
  const { assuranceRoute, skillRoute, pluginRoute, hostRoute, extension } =
    group;
  check(
    !v.online ||
      (!v.offline &&
        !v["dry-run"] &&
        ["docs resolve", "docs refresh"].includes(command)),
    "Network access requires docs resolve or refresh and cannot be used offline or during a dry run",
  );
  check(!v.force || v.online, "--force requires --online");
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
    return (await import("../intelligence/commands.js")).blueprint(
      command,
      opt("id"),
      opt("version") || undefined,
    );
  if (command === "init") {
    check(v.target, "Explicit --target required");
    return (await import("../runbook/index.js")).init(root, !!v["dry-run"]);
  }
  if (command === "agents list")
    return (await import("../agents/index.js")).agents();
  if (command === "runbook restore" || command === "handoff import") {
    if (!execute) return { status: "DRY_RUN", root };
    return (await import("../runbook/index.js")).reconcile(
      root,
      command === "handoff import"
        ? valid(input(process.cwd(), (path) => loadBundle(path).value))
        : undefined,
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

  return projectCommand({
    root,
    mission,
    port,
    sibling,
    input,
    invocation,
    group,
  });
}

function unavailable(command: string) {
  if (command === "mcp serve")
    throw Error("MCP startup refused. Check arguments and project scope.");
  return { status: "BLOCKED", reason: "READ_SCOPE_UNAVAILABLE" };
}
