import { isUtf8 } from "node:buffer";
import { createInterface } from "node:readline";
import { escaped } from "../delivery/checks.js";
import {
  challenge,
  confirmationMinutes,
  Unconfirmed,
  type Confirmation,
  type Screen,
} from "../domain/confirmation.js";
import { pasteMode } from "./terminal/screen.js";

// Whether a person can read a screen here and type an answer.
export const interactive = (flags: Record<string, unknown>) =>
  !!process.stdin.isTTY &&
  !!process.stdout.isTTY &&
  !process.env.CI &&
  !flags.json &&
  !flags["non-interactive"] &&
  !flags["dry-run"];

const quietMs = 50;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

// Drops what arrived before a question or right after its answer, until the
// terminal is quiet. It answers nothing here and does not reach the shell.
async function discard() {
  const { stdin } = process;
  if (!stdin.isTTY || stdin.readableEnded || stdin.destroyed) return;
  const until = Date.now() + 1000;
  let arrived = true;
  const drop = () => {
    arrived = true;
  };
  stdin.setRawMode(true);
  stdin.on("data", drop);
  while (arrived && Date.now() < until) {
    arrived = false;
    await pause(quietMs);
  }
  stdin.off("data", drop);
  stdin.pause();
  if (!stdin.destroyed) stdin.setRawMode(false);
}

const mark = (on: boolean) => {
  if (process.env.TERM && process.env.TERM !== "dumb")
    process.stdout.write(on ? pasteMode.on : pasteMode.off);
};
// Node restores the terminal by itself only while no listener takes the signal.
const stopped = (signal: NodeJS.Signals) => {
  mark(false);
  if (!process.stdin.destroyed) process.stdin.setRawMode(false);
  process.kill(process.pid, signal);
};
// The window was closed. Reading or writing can fail before its signal arrives,
// so the command ends as that signal ends it. This stays on after the question,
// because the last write can fail later.
const lost = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EIO") throw error;
  process.off("SIGHUP", stopped);
  process.kill(process.pid, "SIGHUP");
};

function read(question: string, ms?: number) {
  const { stdin: input, stdout: output } = process;
  return new Promise<string>((done) => {
    const lines = createInterface({ input, output });
    const late = ms === undefined ? ms : setTimeout(() => lines.close(), ms);
    let answer = "";
    let pasted = false;
    const key = (_: unknown, { name }: { name?: string }) => {
      if (name === "paste-start") pasted = true;
      if (name !== "paste-end") return;
      pasted = true;
      lines.close();
    };
    input.on("keypress", key);
    lines.on("error", lost);
    // The lines of a marked paste end nothing before its end mark.
    lines.on("line", (text) => {
      if (pasted) return;
      answer = text.trim();
      lines.close();
    });
    lines.once("close", () => {
      clearTimeout(late);
      input.off("keypress", key);
      done(pasted ? "" : answer);
    });
    lines.setPrompt(question);
    lines.prompt();
  });
}

// The one reader for decisions. An ended input, as with Ctrl+D, and a paste that
// the terminal marks give an empty answer, which confirms nothing. Without marks
// a paste looks like typing.
export async function ask(question: string, ms?: number) {
  const { stdin, stdout } = process;
  for (const stream of [stdin, stdout])
    if (!stream.listeners("error").includes(lost)) stream.on("error", lost);
  process.once("SIGTERM", stopped).once("SIGHUP", stopped);
  try {
    await discard();
    if (stdin.readableEnded || stdin.destroyed) return "";
    mark(true);
    const answer = await read(question, ms);
    mark(false);
    await discard();
    return answer;
  } finally {
    process.off("SIGTERM", stopped).off("SIGHUP", stopped);
  }
}

// In a line that is not UTF-8, each byte outside ASCII stays visible.
const readable = (text: string | Buffer) =>
  typeof text === "string"
    ? text
    : text
        .toString("latin1")
        .split("\n")
        .map((line) => {
          const bytes = Buffer.from(line, "latin1");
          return isUtf8(bytes)
            ? bytes.toString("utf8")
            : line.replace(
                /[\x80-\xff]/g,
                (c) => "\\x{" + c.charCodeAt(0).toString(16) + "}",
              );
        })
        .join("\n");

const gutter = "  | ";
// The terminal would continue a long line in the first column, where only
// Squadron writes. Every character that is not ASCII counts as a wide one.
function folded(line: string, first: string, columns: number) {
  const room = Math.max(columns - 1, 20);
  const rows = [first];
  let used = first.length;
  for (const c of line) {
    const width = c === "\t" ? 8 : c < "\x7f" ? 1 : 2;
    if (used + width > room) {
      rows.push(gutter);
      used = gutter.length;
    }
    rows[rows.length - 1] += c;
    used += width;
  }
  return rows;
}

export function screenText(screen: Screen, columns: number) {
  const { command, answer, facts, texts } = screen;
  const shown = Object.entries({ command, ...facts, "your answer": answer });
  return [
    ...shown.flatMap(([name, value]) =>
      folded(
        escaped(value).replace(/\n/g, "\\n").replace(/\t/g, "\\t"),
        name + ": ",
        columns,
      ),
    ),
    ...texts.flatMap(({ title, text }) => [
      "",
      title,
      ...escaped(readable(text))
        .replace(/\n$/, "")
        .split("\n")
        .flatMap((line) => folded(line, gutter, columns)),
    ]),
    "",
  ].join("\n");
}

async function typed(screen: Screen) {
  console.log(screenText(screen, process.stdout.columns || 80));
  const { code, answer } = challenge(screen);
  return answer(
    await ask(
      `Your code is ${code}. It is for this decision only and ends in ${confirmationMinutes} minutes.\n` +
        "Type it to record your answer, or press Enter to stop.\n> ",
      confirmationMinutes * 60000,
    ),
  );
}

const refused = (reason: string, detail: string) => ({
  version: 1,
  status: "BLOCKED",
  reason,
  detail,
});

// Runs a command that may need the code. `act` records only with a valid
// confirmation and otherwise returns the screen to show. `renew` reads what
// other processes wrote while the operator was reading, without holding them.
export async function confirmed<T>(
  act: (confirmation?: Confirmation) => T | Promise<T>,
  terminal: boolean,
  renew: () => unknown,
) {
  const first = await act();
  if (!(first instanceof Unconfirmed) || !terminal) return first;
  const confirmation = await typed(first.screen);
  if (!confirmation)
    return refused(
      "NOT_CONFIRMED",
      "Nothing was recorded. A pasted code does not count. Run the command again and type the new one",
    );
  await renew();
  const last = await act(confirmation);
  return last instanceof Unconfirmed
    ? refused(
        "SCREEN_CHANGED",
        "What you confirmed changed while you were reading. Nothing was recorded. Run the command again",
      )
    : last;
}
