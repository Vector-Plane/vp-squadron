import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fit, fullScreen, plain, runScreen, type Line } from "./screen.js";

type Ask = (prompt: string) => Promise<string>;
interface Command {
  line: string;
  // WRITE commands change project files or the journal exactly as listed.
  effect: "READ" | "WRITE";
  about: string;
}
const read = (line: string, about: string): Command => ({
  line,
  effect: "READ",
  about,
});
const write = (line: string, about: string): Command => ({
  line,
  effect: "WRITE",
  about,
});

// Frequent commands only. The CLI help stays the complete reference. No line
// carries --execute: applying a preview is typed by the operator in a shell.
export const commands: readonly Command[] = [
  read("observe status", "Mission, wave and task totals"),
  read("mission status --mission ID", "State, budget and continuity"),
  read("mission summary --mission ID", "What happened and what is open"),
  read("mission autonomy --mission ID", "Mode and next allowed step"),
  read("mission context --mission ID", "Context size of each agent task"),
  read("mission passport --mission ID", "Revision and checkpoint evidence"),
  read("mission validation-plan --mission ID", "Validation preview"),
  read("checkpoint list --mission ID", "Recorded checkpoints"),
  read("events replay", "First 100 journal events"),
  read("observe review", "SPEC and ADR reference gaps"),
  read("kernel status", "Journal head and projection check"),
  read("runbook validate", "Runbook structure check"),
  read("runbook status", "Journal position and missions"),
  read("maestro status --offline", "Local supervisor and queue"),
  read("maestro doctor --offline", "Queue timing and intervention"),
  read("runtime status", "Local resources and parallel limit"),
  read("recovery inspect --offline --json", "Offline journal diagnosis"),
  read(
    "recovery watch --offline --json",
    "One sample of stalled or active work",
  ),
  read(
    "mission acknowledge --mission ID",
    "Preview marking a failure as seen. Applying needs --execute",
  ),
  read("doctor", "Installation and project diagnostics"),
  read("evidence list", "Recorded evidence"),
  read("quality status", "Quality gates"),
  read("report executive", "Decision summary"),
  read("spec validate", "Specification references"),
  read("adr list", "Architecture decisions"),
  read("agents list", "Registered roles"),
  read("config show", "Active local settings"),
  read("backup create --id NAME", "Preview. Applying needs --execute"),
  write("discover", "Inventory the project and record it"),
  write("mission plan --mission ID", "Record a mission from the defaults"),
  write("mission run --mission ID", "Run a planned mission now"),
  write("mission pause --mission ID", "Request a pause"),
  write("mission resume --mission ID", "Resume a paused mission now"),
  write("runbook reconcile", "Rebuild missing runbook files"),
  write("route explain", "Record a routing explanation"),
  write("capabilities evaluate", "Record a capability evaluation"),
];

export function search(query: string) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const typed = terms.join(" ");
  const rank = ({ line }: Command) =>
    line === typed || line.split(" --")[0] === typed
      ? 0
      : line.toLowerCase().startsWith(typed)
        ? 1
        : 2;
  return commands
    .filter((c) => {
      const text = [c.line, c.effect, c.about].join(" ").toLowerCase();
      return terms.every((t) => text.includes(t));
    })
    .sort((a, b) => rank(a) - rank(b));
}

function commandRow({ line, effect, about }: Command, columns: number) {
  const width = Math.min(40, columns - 10);
  const text = effect.padEnd(5) + "  " + line.padEnd(width);
  return columns >= 80 ? text + "  " + about : text.trimEnd();
}

function pickOnScreen() {
  let query = "";
  let at = 0;
  let page = 10;
  return runScreen<Command | null>({
    frame(columns, rows) {
      const found = search(query);
      page = Math.max(rows - 6, 1);
      at = Math.max(0, Math.min(at, found.length - 1));
      const from = Math.max(0, Math.min(at - page + 1, found.length - page));
      const lines: Line[] = [
        { text: "Squadron / Command palette", tone: "title" },
        { text: "Search: " + query + "_" },
        { text: "" },
        ...found.slice(from, from + page).map((c, i): Line => ({
          text: (from + i === at ? "> " : "  ") + commandRow(c, columns - 2),
          tone: from + i === at ? "selected" : undefined,
        })),
      ];
      if (!found.length) lines.push({ text: "No matching command." });
      while (lines.length < rows - 2) lines.push({ text: "" });
      return [
        ...lines.slice(0, Math.max(rows - 2, 0)),
        { text: found[at]?.about ?? "", tone: "muted" },
        {
          text: "Enter choose  Esc cancel  WRITE commands ask before running",
          tone: "muted",
        },
      ];
    },
    // A pasted line break never chooses a command.
    paste({ text }) {
      query = plain((query + (text ?? "")).replace(/\s+/g, " ")).slice(0, 60);
      at = 0;
    },
    key({ name, text, ctrl }, done) {
      if (name === "escape" || (ctrl && name === "c")) done(null);
      else if (name === "return" || name === "enter") {
        const choice = search(query)[at];
        if (choice) done(choice);
      } else if (name === "up") at--;
      else if (name === "down") at++;
      else if (name === "pageup") at -= page;
      else if (name === "pagedown") at += page;
      else if (name === "home") at = 0;
      else if (name === "end") at = commands.length;
      else if (name === "backspace" || (ctrl && name === "u")) {
        query = ctrl ? "" : query.slice(0, -1);
        at = 0;
      } else if (/^[\x20-\x7e]$/.test(text) && query.length < 60) {
        query += text;
        at = 0;
      }
    },
  });
}

async function pickByNumber(ask: Ask) {
  const found = search(
    await ask("Search commands by name. Enter lists every command."),
  );
  const columns = process.stdout.columns || 80;
  found.forEach((c, i) =>
    console.log(
      fit(
        String(i + 1).padStart(2) + "  " + commandRow(c, columns - 4),
        columns,
      ),
    ),
  );
  if (!found.length) {
    console.log("No matching command.");
    return null;
  }
  return found[Number(await ask("Number to choose. Enter to return.")) - 1];
}

// The child gets no terminal input, so it cannot open an interactive flow.
function run(root: string, args: string[]) {
  const cli = fileURLToPath(new URL("../index.js", import.meta.url));
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root,
      stdio: ["ignore", "inherit", "inherit"],
    });
    // Ctrl+C reaches the child through the terminal. Let it finish cleanly.
    const wait = () => {};
    const stop = (signal: NodeJS.Signals) => {
      child.kill(signal);
      release();
      process.kill(process.pid, signal);
    };
    const release = () => {
      process.off("SIGINT", wait);
      process.off("SIGTERM", stop);
      process.off("SIGHUP", stop);
    };
    process.on("SIGINT", wait);
    process.on("SIGTERM", stop);
    process.on("SIGHUP", stop);
    child.once("error", (error) => {
      release();
      reject(error);
    });
    child.once("close", (code, signal) => {
      release();
      if (code === 2)
        console.log("Exit 2: the result above needs attention or is blocked.");
      else if (code !== 0)
        console.log("Finished with " + (signal ?? "exit " + code));
      resolve();
    });
  });
}

export async function palette(
  ask: Ask,
  root: string,
  screen: <T>(open: () => Promise<T>) => Promise<T>,
) {
  const choice = fullScreen()
    ? await screen(pickOnScreen)
    : await pickByNumber(ask);
  if (!choice) return;
  const args: string[] = [];
  for (const part of choice.line.split(" ")) {
    if (part !== "ID" && part !== "NAME") {
      args.push(part);
      continue;
    }
    const value = await ask(
      (part === "ID" ? "Mission ID" : "Name") + " for " + choice.line,
    );
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(value)) {
      console.log("Nothing ran. Use letters, digits, dots, _ or hyphens.");
      return;
    }
    args.push(value);
  }
  console.log(
    "\n" +
      (choice.effect === "WRITE"
        ? "This command writes to the project:"
        : "Read-only:") +
      "\n  squadron " +
      args.join(" ") +
      "\n  in " +
      plain(root),
  );
  if (
    choice.effect === "WRITE" &&
    (await ask("Type run to execute exactly this line. Enter to return.")) !==
      "run"
  ) {
    console.log("Nothing ran.");
    return;
  }
  await run(root, args);
}
