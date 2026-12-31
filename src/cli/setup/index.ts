import { existsSync } from "node:fs";
import {
  currentSettings,
  homes,
  version,
  readInput,
  rawHash,
} from "../../config/local.js";
import {
  pending,
  proposal,
  preview,
  save,
  applySetup,
  keepsSettings,
  keptSettings,
  needsCode,
  stages,
  type Draft,
} from "../../config/setup.js";
import { projectStatus, storage, diagnostics } from "../../config/doctor.js";
import {
  defaults,
  limits,
  profiles,
  validate,
  type Settings,
} from "../../profiles/index.js";
import { currentProject, workspace, portfolio } from "../../workspace/index.js";
import { installations } from "../../hosts/discovery.js";
import { safe, check } from "../../policies/files.js";
import { init } from "../../runbook/index.js";
import { bindProfile } from "../../profiles/limits.js";
import { parseInvocation } from "../arguments.js";
import { readCommand, readStatus } from "../readers.js";
import { jsonOutput } from "../output.js";
import { confirmed } from "../confirmation.js";
import { wrapAscii } from "../help.js";
import { journalCustody } from "../../storage/custody.js";
import { Composer } from "../terminal/composer.js";
import { palette } from "../terminal/palette.js";
import { Prompt } from "../terminal/prompt.js";
import { show as watch } from "../terminal/watch.js";

type Ask = (prompt: string) => Promise<string>;
// Lends the keyboard to a full-screen view or to the reader of a code, then
// returns it to the prompt.
type Screen = <T>(open: () => Promise<T>) => Promise<T>;
// Shows the same preview as squadron ask --preview. It sends nothing.
async function compose(composer: Composer, prompt: Prompt, root: string) {
  const text = await composer.open(prompt);
  if (text === null) {
    console.log("Nothing was submitted. /compose reopens the draft.");
    return;
  }
  const request = parseInvocation(["ask", "--preview", "--", text]);
  const result =
    "command" in request ? await readCommand(root, request) : request;
  show(result);
  if (result && "status" in result && result.status === "PREVIEW")
    composer.accepted(text);
  else console.log("The draft was kept. /compose reopens it.");
}
const show = (value: unknown) => console.log(jsonOutput(value));
const stop = (s: string) => ["cancel", "exit", "q"].includes(s);

function snapshotScope(root: string) {
  try {
    return journalCustody(root);
  } catch {
    return null;
  }
}

async function consoleView(
  prompt: Prompt,
  composer: Composer,
  root: string,
  c: Settings,
  pin: string | null,
) {
  const home = homes().data;
  const ask: Ask = (text) => prompt.ask(text);
  const screen: Screen = (open) => prompt.lend(open);
  for (;;) {
    const project = currentProject(home, root);
    const here = project?.root ?? root;
    const custody = snapshotScope(here);
    const state = projectStatus(here);
    console.log(
      "\nSquadron / Workspace   " +
        c.profile +
        "   " +
        (project
          ? project.workspace + "/" + project.id
          : "Unregistered directory"),
    );
    if (state.adopted) {
      for (const m of state.missions ?? []) console.log(m.id, m.state);
      if (state.checkpoint)
        console.log(
          "Checkpoint",
          state.checkpoint,
          "· Inspect mission status before any resume.",
        );
    }
    const choice = await ask(
      wrapAscii(
        "[1] Projects   [2] " +
          (project
            ? "Inspect"
            : state.adopted
              ? "Register"
              : "Preview adoption") +
          "   [3] Doctor   [4] Recovery   [q] Exit\n/control   /events   /palette   /compose   /status   /help   /exit",
      ),
    );
    if (!choice || stop(choice) || choice === "/exit") return;
    if (choice === "/help") {
      console.log(
        wrapAscii(
          "/control  Mission Control, read-only and updated from the journal\n/events   Live transcript of journal events\n/palette  Search commands. Writing ones ask before running\n/compose  Write or paste a question of several lines and preview it\n/status   Read a local mission snapshot\n/help     Show console commands\n/exit     Close this console only",
        ),
      );
      continue;
    }
    if (choice === "/palette") {
      await palette(ask, here, screen);
      continue;
    }
    if (choice === "/compose") {
      await compose(composer, prompt, here);
      continue;
    }
    if (["/status", "/control", "/events"].includes(choice)) {
      if (!custody || !state.adopted) {
        console.log(
          wrapAscii(
            "Snapshot requires an adopted project with verified local journal ownership.",
          ),
        );
        continue;
      }
      try {
        const verifyScope = () => {
          check(
            JSON.stringify(currentProject(home, root)) ===
              JSON.stringify(project) && journalCustody(here) === custody,
            "Workspace changed",
          );
          check(rawHash() === pin, "Configuration changed");
        };
        verifyScope();
        if (choice !== "/status") {
          const refusal = await screen(() =>
            watch(here, choice === "/events" ? "events" : "control"),
          );
          if (refusal) show(refusal);
          continue;
        }
        const { sequence, observedAt, missions, waves, tasks, agents } =
          await readStatus(here);
        verifyScope();
        console.log(
          wrapAscii(
            [
              "Squadron / Local snapshot #" + sequence,
              observedAt,
              "Missions  " + missions.total,
              "Waves     " + waves.completed + "/" + waves.total + " complete",
              "Tasks     " + tasks.completed + "/" + tasks.total + " complete",
              "Blocked   " + tasks.blocked,
              "Active tasks  " + tasks.active,
              "Agents    " + agents,
            ].join("\n"),
          ),
        );
      } catch {
        console.log(
          wrapAscii(
            "Snapshot unavailable. Check access and reopen the workspace.",
          ),
        );
        return;
      }
      continue;
    }
    if (choice === "3") {
      show(await diagnostics(here));
      continue;
    }
    if (choice === "4") {
      show(state);
      console.log(
        "From the project root, inspect checkpoint list and mission status --mission ID. Reconcile pending effects before mission resume --mission ID.",
      );
      continue;
    }
    if (choice === "1") {
      const rows = portfolio(home, root).projects;
      rows.forEach((p, i) =>
        console.log(
          i + 1,
          p.workspace,
          p.id,
          p.status,
          p.active ? "selected" : "",
          p.current ? "here" : "",
        ),
      );
      if (!rows.length) {
        console.log(
          "No registered projects. Open a project directory and choose 2.",
        );
        continue;
      }
      const s = await ask(
        "Number to select for reference only. Enter to return. Commands still use the current directory.",
      );
      if (s && rows[Number(s) - 1]) {
        const { workspace: group, id } = rows[Number(s) - 1];
        show(
          await workspace(
            "workspace select",
            { workspace: group, id, execute: true },
            root,
            home,
          ),
        );
      }
      continue;
    }
    if (choice !== "2") continue;
    if (project) {
      show(state);
      continue;
    }
    if (!state.adopted) {
      if (existsSync(safe(root, "runbook"))) {
        console.log("Existing runbook. Review runbook restore first.");
        continue;
      }
      if (
        (await ask(
          "Type scan to inventory eligible files here without writing.",
        )) !== "scan"
      )
        continue;
      const plan = init(root, true);
      show(plan);
      console.log(
        "Creates .squadron/ and runbook/ here. Existing instructions stay intact. A sibling <project>-harness-e2e requires a separate harness init.",
      );
      if (JSON.stringify(plan.classification).includes("GREENFIELD"))
        console.log(
          "Start with blueprint list and foundry plan --file INPUT.yaml after adoption. No scaffold will run.",
        );
      if ((await ask("Type adopt to initialize this directory.")) !== "adopt")
        continue;
      check(
        JSON.stringify(init(root, true)) === JSON.stringify(plan),
        "Inventory changed. Preview again.",
      );
      init(root, false, plan);
    }
    const id = await ask(
      "Project alias to register in " + c.workspace + " (Enter to skip)",
    );
    if (!id || stop(id)) continue;
    const opts = { workspace: c.workspace, id, target: "." };
    show(await workspace("workspace add", opts, root, home));
    if ((await ask("Type register to save this mapping.")) === "register")
      show(
        await workspace(
          "workspace add",
          { ...opts, execute: true },
          root,
          home,
        ),
      );
  }
}
async function review(ask: Ask, screen: Screen, d: Draft, root: string) {
  // The code replaces the typed word. Nobody has to answer twice.
  const coded = () => needsCode(d, "setup", root);
  const apply = async () => {
    if (!coded()) return !applySetup(d, "setup", root);
    const refused = await screen(() =>
      confirmed(
        (confirmation) => applySetup(d, "setup", root, confirmation),
        true,
        () => undefined,
      ),
    );
    // The assistant offers a new code itself, so no command has to run again.
    if (refused)
      console.log("Nothing was recorded. A pasted code does not count.");
    return !refused;
  };
  let asked = false;
  if (d.state === "APPLYING") {
    check(
      rawHash() === d.baseline || rawHash() === d.expected,
      "Settings diverged. Preserve the draft and reconcile manually.",
    );
    console.log(
      "Recovering previously confirmed setup. Existing effects will be checked.",
    );
    if (coded()) return apply();
    show(preview(d));
    if ((await ask("Type resume to reconcile.")) !== "resume") return false;
    return apply();
  }
  for (;;) {
    const stage = stages[d.step];
    save(d, stage);
    const c = d.proposed;
    let response = "";
    let update: Partial<Settings> = {};
    if (stage === "DIAGNOSING") {
      show(storage(root));
      console.log(
        "Private local storage. No telemetry, login or provider required. No services will start.",
      );
    } else if (stage === "PROFILE_SELECTION" && d.mode === "advanced") {
      response = await ask(
        "Profile STANDALONE / OFFLINE / CI_CD [" + c.profile + "]",
      );
      if (response && response !== "back" && !stop(response)) {
        const next = profiles.find((p) => p.id === response);
        if (!next || next.status !== "LOCAL") {
          console.log(next?.requires ?? "Choose a listed local profile.");
          continue;
        }
        const parallel = Math.min(c.parallel, next.parallel);
        const documentation =
          next.network === "disabled" ? "offline" : c.documentation;
        if (parallel !== c.parallel || documentation !== c.documentation)
          console.log(
            "Draft limits for " +
              next.id +
              ": documentation " +
              documentation +
              ", parallel tasks " +
              parallel +
              ". Review before applying. Back keeps these limits.",
          );
        update = { profile: next.id, parallel, documentation };
      }
    } else if (stage === "INTEGRATIONS") {
      projectStatus(root);
      for (const i of installations(root).filter(
        (i) => i.installation === "DETECTED",
      ))
        console.log(
          i.id,
          i.observedVersion ?? "version unknown",
          i.permission,
          i.health,
        );
      console.log(
        "Discovery uses metadata. Repository mode uses reviewed file handoff. No automatic host changes.",
      );
      if (d.mode === "advanced") {
        response = await ask(
          "Integration manual / repository [" + c.integration + "]",
        );
        if (response)
          update = { integration: response as Settings["integration"] };
      }
    } else if (stage === "WORKSPACE") {
      console.log(
        "Projects are registered separately in the console. The registry stays in your private data directory.",
      );
      if (d.mode === "advanced") {
        response = await ask("Workspace ID [" + c.workspace + "]");
        if (response) update = { workspace: response };
      }
    } else if (stage === "POLICIES" && d.mode === "advanced") {
      response = await ask(
        "Port, review days, parallel tasks, attempts, wall ms (space separated) [" +
          [c.port, c.retentionDays, c.parallel, c.attempts, c.wallMs].join(
            " ",
          ) +
          "]",
      );
      if (response && response !== "back" && !stop(response)) {
        if (!/^\d+(?:\s+\d+){4}$/.test(response)) {
          console.log("Enter exactly five whole numbers, back or cancel.");
          continue;
        }
        const [port, retentionDays, parallel, attempts, wallMs] = response
          .split(/\s+/)
          .map(Number);
        update = { port, retentionDays, parallel, attempts, wallMs };
      }
    } else if (stage === "VALIDATING") {
      validate(c);
      const p = projectStatus(root);
      if (p.adopted)
        console.log(
          "Project journal #" +
            p.sequence +
            ". Inspect skills list and plugins list before activation.",
        );
    } else if (stage === "REVIEW_REQUIRED") {
      const code = coded();
      if (!code) show(preview(d));
      response =
        code && !asked
          ? "apply"
          : await ask(
              `Type apply ${code ? "for a new code" : "to save"}, back to revise or cancel to pause.`,
            );
      if (response === "apply") {
        if (await apply()) return true;
        asked = true;
        continue;
      }
      if (!response) response = "cancel";
      if (response !== "back" && !stop(response)) continue;
    }
    if (stop(response)) {
      save(d, "PARTIAL");
      console.log("Paused. Run squadron to resume.");
      return false;
    }
    if (response === "back") {
      asked = false;
      d.mode = "advanced";
      d.step = Math.max(1, d.step - 1);
      if (stages[d.step] === "VALIDATING") d.step--;
      continue;
    }
    try {
      d.proposed = validate({ ...c, ...update });
    } catch {
      console.log(
        "Invalid choice or profile limit. Try again, back or cancel.",
      );
      continue;
    }
    d.step++;
  }
}
export async function terminal(
  root: string,
  configure: boolean,
  quick: boolean,
) {
  const composer = new Composer();
  const prompt = new Prompt((paste) => composer.keep(paste));
  const ask: Ask = (text) => prompt.ask(text);
  try {
    console.log(
      "\nVECTORPLANE  /  SQUADRON    " +
        version +
        "   " +
        process.platform +
        " " +
        process.arch +
        "   Node " +
        process.version,
    );
    let c, old;
    try {
      c = currentSettings();
      old = pending();
    } catch {
      console.log(
        "Setup cannot be validated. Preserve the original settings and journal. Check permissions and restore a trusted copy before continuing.",
      );
      if ((await ask("Type doctor to inspect, or Enter to exit.")) === "doctor")
        show(await diagnostics(root));
      return {
        status: "BLOCKED",
        reason: "Review local setup. No automatic repair.",
      };
    }
    let d: Draft | undefined;
    if (old && !["READY", "CANCELLED"].includes(old.state)) {
      const a = await ask(
        old.state === "APPLYING"
          ? "Setup APPLYING. Choose resume, review or exit."
          : "Setup " + old.state + ". Choose resume, review, restart or exit.",
      );
      if (a === "review") {
        show(preview(old));
        return;
      }
      if (a === "resume") d = old;
      else if (
        a === "restart" &&
        old.state !== "APPLYING" &&
        (await ask(
          "Type restart to close this draft and preserve its history.",
        )) === "restart"
      ) {
        save(old, "CANCELLED");
        configure = true;
      } else return;
    }
    if (!d && (!c || configure)) {
      console.log(
        "First-run and configuration / local, no paid services\n1 Quick   2 Advanced   3 Import settings YAML   4 Remote (blocked)   5 Offline   6 Exit",
      );
      const choice =
        (await ask(
          "Choose a mode to start a private recoverable draft." +
            (quick ? " [Enter for quick]" : ""),
        )) || (quick ? "1" : "6");
      if (choice === "4")
        return {
          status: "BLOCKED",
          reason: "No authenticated remote connector is configured.",
        };
      if (!["1", "2", "3", "5"].includes(choice)) return;
      if (choice === "1" && keepsSettings(c, root)) console.log(keptSettings);
      else {
        const candidate =
          choice === "3"
            ? readInput(
                await ask("Reviewed settings YAML relative to this directory"),
              )
            : choice === "2" && c
              ? c
              : defaults(choice === "5" ? "OFFLINE" : "STANDALONE");
        d = proposal(
          candidate,
          choice === "2" ? "advanced" : "quick",
          old?.seq ?? 0,
        );
        console.log(
          "Use Enter for defaults, back to revise and cancel to pause.",
        );
      }
    }
    if (d && !(await review(ask, (open) => prompt.lend(open), d, root))) return;
    const active = currentSettings();
    check(active, "Missing setup. Run squadron setup.");
    const pin = rawHash();
    bindProfile(() => {
      check(rawHash() === pin, "Configuration changed. Reopen the console.");
      return limits(active);
    });
    await consoleView(prompt, composer, root, active, pin);
  } finally {
    prompt.close();
  }
}
