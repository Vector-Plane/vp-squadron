import {
  cleanPaste,
  fullScreen,
  pasteEnd,
  pasteMode,
  pasteOpen,
  pasteStart,
  signals,
  unmarked,
  type Paste,
} from "./screen.js";

// Lines that follow each other faster than this were not typed one by one.
const quietMs = 40;
// After Ctrl+C the rest of a paste can still arrive. It is over once this long
// passes without its end mark.
const discardMs = 1500;
const ctrlC = 3;

// The ordinary terminal mode silently drops what passes this length in one line.
const lineBytes = 4095;
export const cutLine =
  "Not added. The terminal cuts a line at " +
  lineBytes +
  " bytes, so nothing of it was kept.";
export const discardedLine = "Nothing ran. The paste was discarded.";

interface Line {
  text: string;
  cut: boolean;
}
interface Typed extends Line {
  pasted: boolean;
  // Ctrl+C dropped what had arrived. The text is empty.
  discarded: boolean;
}

// Asks one question at a time in the ordinary terminal mode. Several lines that
// arrive together never answer anything. They are handed over as a paste.
export class Prompt {
  private rest = Buffer.alloc(0);
  private readonly lines: Line[] = [];
  // The lines of the question that is open now.
  private read: Line[] = [];
  private wake = () => {};
  private ended = false;
  private resume?: NodeJS.Timeout;
  private discard: {
    take: (data: Buffer) => void;
    done: Promise<void>;
  } | null = null;
  private readonly marks = fullScreen();
  constructor(private readonly pasted: (paste: Paste) => string) {
    process.stdin.on("data", this.forward);
    process.stdin.once("end", this.finish);
    for (const s of [process.stdin, process.stdout]) s.on("error", this.lost);
  }
  // The window was closed. Reading or writing can fail before its signal is
  // handled, so the console ends as that signal ends it. This stays on after
  // `close`, because the last write can fail later.
  private readonly lost = (error: NodeJS.ErrnoException) => {
    if (error.code !== "EIO") throw error;
    this.onSignal("SIGHUP");
  };
  // Counts the bytes between line breaks as the terminal does.
  private readonly forward = (data: Buffer) => {
    if (this.discard) return this.discard.take(data);
    let from = 0;
    for (let at; (at = data.indexOf(10, from)) >= 0; from = at + 1) {
      this.add(Buffer.concat([this.rest, data.subarray(from, at)]));
      this.rest = Buffer.alloc(0);
    }
    this.rest = Buffer.concat([this.rest, data.subarray(from)]);
    this.wake();
  };
  private add(line: Buffer) {
    this.lines.push({
      text: line.toString().replace(/\r$/, ""),
      cut: line.length >= lineBytes,
    });
  }
  private readonly finish = () => {
    if (this.rest.length) this.add(this.rest);
    this.ended = true;
    this.wake();
  };
  private readonly onSignal = (signal: NodeJS.Signals) => {
    this.mark(false);
    if (this.discard) process.stdin.setRawMode(false);
    process.kill(process.pid, signal);
  };
  // Ctrl+C, or the same byte inside a paste. The terminal then forgets what it
  // had not delivered, so the start of a paste can be missing. What follows is
  // dropped, or a shell could run it. The console closes only if nothing follows.
  // Another Ctrl+C can come from the same paste, so it only restarts the wait.
  private readonly onInterrupt = () => {
    if (this.discard) return;
    let paste = this.read.length + this.lines.length > 0;
    let ended = false;
    let tail = "";
    // Raw mode also delivers an unfinished line, and Ctrl+C as a plain byte.
    process.stdin.setRawMode(true);
    let resolve = () => {};
    const done = new Promise<void>((r) => (resolve = r));
    const stop = () => {
      if (!paste) return this.onSignal("SIGINT");
      process.stdin.setRawMode(false);
      resolve();
    };
    if (!paste) console.log("\nClosing. Text that still arrives is dropped.");
    let timer = setTimeout(stop, discardMs);
    this.discard = {
      done,
      take: (data) => {
        clearTimeout(timer);
        paste ||= data.some((byte) => byte !== ctrlC);
        tail += data.toString("latin1");
        ended ||= tail.includes(pasteEnd);
        tail = tail.slice(1 - pasteEnd.length);
        timer = setTimeout(stop, ended ? quietMs : discardMs);
      },
    };
    this.wake();
  };
  // The default action stops the process, unless no shell could continue it. The
  // timer then runs at once. After a stop it runs when the shell continues.
  private readonly onSuspend = () => {
    this.mark(false);
    process.kill(process.pid, "SIGTSTP");
    this.resume = setTimeout(() => this.mark(true), 20);
  };
  private readonly onContinue = () => this.mark(true);

  async ask(text: string) {
    for (;;) {
      process.stdout.write(text + "\n> ");
      const read = await this.burst();
      if (read === null) return "cancel";
      if (read.discarded) console.log(discardedLine);
      else if (read.cut) console.log("Nothing ran. " + cutLine);
      else if (read.pasted) console.log(this.pasted(cleanPaste(read.text)));
      else return read.text.trim();
    }
  }
  // One typed line, or everything that arrived together. Null at the end.
  async burst(): Promise<Typed | null> {
    const lines: Line[] = (this.read = []);
    this.mark(true);
    try {
      let open = false;
      let waiting = true;
      for (;;) {
        const line = await this.next(waiting ? undefined : quietMs);
        if (this.discard) {
          await this.discard.done;
          this.discard = null;
          this.lines.length = 0;
          this.rest = Buffer.alloc(0);
          return { text: "", cut: false, pasted: true, discarded: true };
        }
        if (line) {
          lines.push(line);
          if (line.text.includes(pasteStart) || line.text.includes(pasteEnd))
            open = pasteOpen(line.text);
          waiting = false;
        } else if (!open || this.ended) break;
        else {
          // The end of a paste only arrives with the next Enter, and it can be
          // lost. Nothing in the text may end the paste, so Ctrl+C does.
          console.log(
            "Paste received. Press Enter to finish it, or Ctrl+C to discard it.",
          );
          waiting = true;
        }
      }
      if (!lines.length) return null;
      const text = lines.map((l) => l.text).join("\n");
      return {
        text: unmarked(text),
        cut: lines.some((l) => l.cut),
        // An end mark alone is the rest of a paste whose start was lost.
        pasted:
          lines.length > 1 ||
          open ||
          /[\r\u2028\u2029]/.test(text) ||
          (text.includes(pasteEnd) && !text.includes(pasteStart)),
        discarded: false,
      };
    } finally {
      this.mark(false);
    }
  }
  // Lends the keyboard to a full-screen view.
  async lend<T>(open: () => Promise<T>) {
    process.stdin.off("data", this.forward);
    try {
      return await open();
    } finally {
      process.stdin.on("data", this.forward);
      process.stdin.resume();
    }
  }
  close() {
    process.stdin.off("data", this.forward);
    process.stdin.off("end", this.finish);
    process.stdin.pause();
  }

  private async next(ms?: number) {
    if (!this.lines.length && !this.ended && !this.discard)
      await new Promise<void>((resolve) => {
        const timer = ms === undefined ? undefined : setTimeout(resolve, ms);
        this.wake = () => {
          if (!this.lines.length && !this.ended && !this.discard) return;
          clearTimeout(timer);
          resolve();
        };
      });
    return this.discard ? null : (this.lines.shift() ?? null);
  }
  // The terminal marks a paste only while a question is open.
  private mark(on: boolean) {
    if (!process.stdin.isTTY) return;
    clearTimeout(this.resume);
    for (const s of signals)
      process.off(s, s === "SIGINT" ? this.onInterrupt : this.onSignal);
    process.off("SIGTSTP", this.onSuspend);
    process.off("SIGCONT", this.onContinue);
    if (on) {
      for (const s of signals)
        process.on(s, s === "SIGINT" ? this.onInterrupt : this.onSignal);
      process.on("SIGTSTP", this.onSuspend);
      process.on("SIGCONT", this.onContinue);
    }
    if (this.marks) process.stdout.write(on ? pasteMode.on : pasteMode.off);
  }
}
