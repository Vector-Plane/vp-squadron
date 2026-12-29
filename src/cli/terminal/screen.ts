import { emitKeypressEvents } from "node:readline";

export type Tone = "title" | "selected" | "muted" | "warning";
export interface Line {
  text: string;
  tone?: Tone;
}
export interface Key {
  name: string;
  text: string;
  ctrl: boolean;
}
export interface View<T> {
  frame(columns: number, rows: number): Line[];
  key(key: Key, done: (value: T) => void): void;
  // Runs once a second.
  tick?(): void;
  // Receives a callback that repaints after data arrives between ticks.
  connect?(repaint: () => void): void;
  // Runs once on every exit path, before the terminal is restored.
  close?(): void;
}

// Data can carry terminal controls. Styles are added only after this step.
export const plain = (text: string) =>
  text.replace(/[^\x20-\x7e]/gu, (c) => (/[\p{C}\p{Z}]/u.test(c) ? "?" : c));

export function fit(text: string, columns: number) {
  // One column per character. Full-screen text is ASCII, so nothing is lost.
  const safe = plain(text).replace(/[^\x20-\x7e]/gu, "?");
  return safe.length > columns
    ? safe.slice(0, Math.max(columns - 1, 0)) + "~"
    : safe;
}

export function fullScreen() {
  return !!(
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.env.TERM &&
    process.env.TERM !== "dumb"
  );
}

const styles: Record<Tone, string> = {
  title: "\x1b[1;36m",
  selected: "\x1b[7m",
  muted: "\x1b[2m",
  warning: "\x1b[33m",
};
const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

// Owns raw mode and the alternate screen until the view finishes. The signals
// above, SIGTSTP, errors and a normal exit restore the terminal first. SIGKILL,
// SIGSTOP and a crash of the runtime itself cannot.
export function runScreen<T>(view: View<T>) {
  const { stdin, stdout } = process;
  const color = !process.env.NO_COLOR;
  return new Promise<T>((resolve, reject) => {
    let open = true;
    let suspended = false;
    let painted: string[] = [];
    const enter = () => {
      stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
      stdin.setRawMode(true);
      painted = [];
    };
    const leave = () => {
      try {
        stdin.setRawMode(false);
      } finally {
        stdout.write((color ? "\x1b[0m" : "") + "\x1b[?25h\x1b[?1049l");
      }
    };
    const restore = () => {
      if (!open) return;
      open = false;
      clearInterval(timer);
      stdin.off("keypress", onKey);
      stdin.off("end", onEnd);
      stdout.off("resize", onResize);
      process.off("exit", restore);
      for (const s of signals) process.off(s, onSignal);
      process.off("SIGTSTP", onSuspend);
      process.off("SIGCONT", onContinue);
      stdin.pause();
      try {
        view.close?.();
      } finally {
        leave();
      }
    };
    const guard = (action: () => void) => {
      if (!open) return;
      try {
        action();
      } catch (error) {
        restore();
        reject(error);
      }
    };
    const paint = () => {
      if (!open || suspended) return;
      const columns = stdout.columns || 80;
      const rows = stdout.rows || 24;
      const next = view
        .frame(columns, rows)
        .slice(0, rows)
        .map(({ text, tone }) => {
          const line = fit(text, columns);
          return color && tone ? styles[tone] + line + "\x1b[0m" : line;
        });
      let output = "";
      for (let i = 0; i < Math.max(next.length, painted.length); i++)
        if (next[i] !== painted[i])
          output += "\x1b[" + (i + 1) + ";1H\x1b[2K" + (next[i] ?? "");
      painted = next;
      if (output) stdout.write(output);
    };
    const done = (value: T) => {
      restore();
      resolve(value);
    };
    const onKey = (
      text: string | undefined,
      key: { name?: string; ctrl?: boolean; meta?: boolean },
    ) =>
      guard(() => {
        view.key(
          {
            name: key.name ?? "",
            text: key.ctrl || key.meta ? "" : (text ?? ""),
            ctrl: !!key.ctrl,
          },
          done,
        );
        paint();
      });
    const onEnd = () =>
      guard(() => view.key({ name: "c", text: "", ctrl: true }, done));
    const onResize = () =>
      guard(() => {
        painted = [];
        stdout.write("\x1b[2J");
        paint();
      });
    // The default action keeps the exit status that the sender expects.
    const onSignal = (signal: NodeJS.Signals) => {
      restore();
      process.kill(process.pid, signal);
    };
    // SIGSTOP, because the kernel ignores a default SIGTSTP in an orphaned
    // process group and the view would never come back.
    const onSuspend = () =>
      guard(() => {
        suspended = true;
        leave();
        // A SIGCONT that already arrived must cancel the stop.
        setTimeout(() => {
          if (open && suspended) process.kill(process.pid, "SIGSTOP");
        }, 20);
      });
    // The shell may have reset the modes. Node skips a mode it believes is set.
    const onContinue = () =>
      guard(() => {
        suspended = false;
        stdin.setRawMode(false);
        enter();
        paint();
      });
    const timer = setInterval(
      () =>
        guard(() => {
          view.tick?.();
          paint();
        }),
      1000,
    );
    process.on("exit", restore);
    for (const s of signals) process.on(s, onSignal);
    process.on("SIGTSTP", onSuspend);
    process.on("SIGCONT", onContinue);
    guard(() => {
      emitKeypressEvents(stdin);
      enter();
      stdin.on("keypress", onKey);
      stdin.on("end", onEnd);
      stdout.on("resize", onResize);
      stdin.resume();
      view.connect?.(() => guard(paint));
      paint();
    });
  });
}
