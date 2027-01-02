import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { started } from "../adapters/runner/sandbox.js";
import { check, digest } from "../policies/files.js";

// What tells one run of the computer, and one session of its user, from the
// next. Null when this host does not show it.
export interface Host {
  boot: string | null;
  session: string | null;
}
const hex = /^[0-9a-f]{64}$/;
export function readHost(value: Record<string, unknown> | null): Host {
  const { boot, session } = value ?? {};
  check(
    [boot, session].every(
      (part) => part === null || (typeof part === "string" && hex.test(part)),
    ),
    "Invalid host",
  );
  return { boot, session } as Host;
}

// The systemd manager of this user, found above this process. It lives as long
// as the session and starts again with the next one.
function manager() {
  const seen = new Set<number>();
  for (let pid = process.ppid; pid > 1;) {
    if (seen.has(pid)) return null;
    seen.add(pid);
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const field = (name: string) =>
      new RegExp(`^${name}:\\s*(\\S+)`, "m").exec(status)?.[1];
    if (
      field("Name") === "systemd" &&
      statSync("/proc/" + pid).uid === process.getuid?.()
    )
      return pid;
    const parent = Number(field("PPid"));
    if (!Number.isSafeInteger(parent)) return null;
    pid = parent;
  }
  return null;
}
const attempt = <T>(read: () => T) => {
  try {
    return read();
  } catch {
    return null;
  }
};
export function currentHost(): Host {
  const boot = attempt(() => {
    const value = readFileSync(
      "/proc/sys/kernel/random/boot_id",
      "utf8",
    ).trim();
    return value ? digest(value) : null;
  });
  const pid = attempt(manager);
  const start = pid && started(pid);
  return {
    boot,
    session: boot && start ? digest([boot, pid, start].join(" ")) : null,
  };
}

// Only a difference between two known values proves it. A service that was
// stopped and started again shows none.
export function restarted(before: Host, now: Host) {
  const differs = (a: string | null, b: string | null) =>
    a !== null && b !== null && a !== b;
  return differs(before.boot, now.boot) || differs(before.session, now.session);
}

// A signal does not say why it came. The service managers do say whether they
// are ending. Without a clear yes the answer is no.
function ending(args: string[]) {
  return new Promise<boolean>((resolve) => {
    execFile(
      "/usr/bin/systemctl",
      [...args, "is-system-running"],
      {
        timeout: 2000,
        killSignal: "SIGKILL",
        env: {
          PATH: "/usr/bin:/bin",
          LC_ALL: "C",
          XDG_RUNTIME_DIR: "/run/user/" + process.getuid?.(),
        },
      },
      (error, stdout) =>
        resolve((!error || error.code === 1) && stdout.trim() === "stopping"),
    );
  });
}
export async function shuttingDown() {
  const answers = await Promise.all([ending(["--user"]), ending([])]);
  return answers.includes(true);
}
