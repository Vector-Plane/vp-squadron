import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { check } from "../../policies/files.js";

const bwrap = "/usr/bin/bwrap";
const home = "/home/agent";
const node = "/opt/agent/node";
export const sandboxAvailable = () =>
  process.platform === "linux" &&
  existsSync(bwrap) &&
  statSync(bwrap).uid === 0 &&
  (statSync(bwrap).mode & 0o022) === 0;

export interface Launch {
  entry: string;
  command: string[];
  mounts: [source: string, destination: string][];
}
// The nearest package.json must be the one that publishes this program.
function declares(root: string, entry: string) {
  const { bin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const files = typeof bin === "string" ? [bin] : Object.values(bin ?? {});
  return files.some((file) => join(root, String(file)) === entry);
}
// The product directory is refused so that a repository cannot supply the agent.
export function locate(name: string, project: string): Launch | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    let entry: string;
    try {
      entry = realpathSync(join(dir, name));
      accessSync(entry, constants.X_OK);
    } catch {
      continue;
    }
    const stat = statSync(entry);
    if (!stat.isFile()) continue;
    check(
      !entry.startsWith(project + "/") && !(stat.mode & 0o022),
      "Untrusted agent program location",
    );
    if (!entry.endsWith(".js")) {
      const inside = "/opt/agent/bin/" + name;
      return { entry, command: [inside], mounts: [[entry, inside]] };
    }
    let root = dirname(entry);
    while (!existsSync(join(root, "package.json"))) {
      check(dirname(root) !== root, "Unsupported agent program layout");
      root = dirname(root);
    }
    // Mounting the package must not expose the operator's files.
    const personal = realpathSync(homedir());
    const within = (path: string) =>
      root === "/" || path === root || path.startsWith(root + "/");
    check(
      !within(personal) && !within(project) && declares(root, entry),
      "Unsupported agent program layout",
    );
    // The original directory names let the package resolve its own modules.
    const inside = "/opt/agent/lib/node_modules/" + basename(root);
    return {
      entry,
      command: [node, inside + entry.slice(root.length)],
      mounts: [
        [realpathSync(process.execPath), node],
        [root, inside],
      ],
    };
  }
  return null;
}

// Identifies a process across PID reuse. A zombie has already ended.
export function started(pid: number) {
  try {
    const fields = readFileSync("/proc/" + pid + "/stat", "utf8")
      .replace(/^.*\) /s, "")
      .split(" ");
    return fields[0] === "Z" ? null : fields[19];
  } catch {
    return null;
  }
}

interface Request {
  launch: Launch;
  args: string[];
  environment: Record<string, string>;
  nestedSandbox: boolean;
  network: boolean;
  wallMs: number;
  maxOutputBytes: number;
  input?: string;
  workspace?: { path: string; mask: string };
  login?: { destination: string; content: string };
}
export interface Outcome {
  ended: "EXITED" | "DEADLINE" | "OUTPUT_LIMIT" | "NOT_STARTED";
  exit: number | null;
  signal: string | null;
  stdout: string;
  stdoutBytes: number;
  stderrBytes: number;
  elapsedMs: number;
  // Observed from the first process of the PID namespace, not assumed.
  tree: "TERMINATED" | "UNKNOWN";
}

function sandboxArgs(r: Request) {
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--unshare-user",
    "--cap-drop",
    "ALL",
    "--info-fd",
    "3",
    "--clearenv",
    ...["--ro-bind", "/usr", "/usr", "--proc", "/proc", "--dev", "/dev"],
    ...["--tmpfs", "/tmp", "--perms", "0700", "--tmpfs", home],
  ];
  if (!r.nestedSandbox) args.push("--disable-userns");
  for (const name of ["bin", "lib", "lib64", "sbin"])
    if (existsSync("/" + name))
      args.push("--symlink", "usr/" + name, "/" + name);
  if (r.network) {
    args.push("--share-net");
    for (const name of ["resolv.conf", "hosts", "nsswitch.conf", "ssl"])
      if (existsSync("/etc/" + name))
        args.push("--ro-bind", realpathSync("/etc/" + name), "/etc/" + name);
  }
  for (const [source, destination] of r.launch.mounts)
    args.push("--ro-bind", source, destination);
  if (r.workspace)
    args.push(
      ...["--bind", r.workspace.path, "/workspace"],
      // The agent must not redirect the Git commands that later inspect it.
      ...["--ro-bind", r.workspace.mask, "/workspace/.git"],
      ...["--chdir", "/workspace"],
    );
  if (r.login)
    args.push(
      ...["--perms", "0700", "--dir", dirname(r.login.destination)],
      ...["--perms", "0600", "--file", "4", r.login.destination],
    );
  const environment = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    TMPDIR: "/tmp",
    ...r.environment,
  };
  for (const [name, value] of Object.entries(environment))
    args.push("--setenv", name, value);
  return [...args, "--", ...r.launch.command, ...r.args];
}

export async function contained(r: Request): Promise<Outcome> {
  const from = performance.now();
  const child = spawn(bwrap, sandboxArgs(r), {
    // Its own process group. The PID namespace also covers detached children.
    detached: true,
    env: { PATH: "/usr/bin:/bin" },
    cwd: "/",
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  let ended = "EXITED" as Outcome["ended"];
  let stdoutBytes = 0,
    stderrBytes = 0,
    info = "";
  const chunks: Buffer[] = [];
  let first: { pid: number; start: string | null } | undefined;
  const kill = (reason: "DEADLINE" | "OUTPUT_LIMIT") => {
    if (ended !== "EXITED" || !child.pid || child.exitCode !== null) return;
    ended = reason;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The group ended between the check and the signal.
    }
  };
  const [stdin, stdout, stderr, status, login] = child.stdio as [
    Writable,
    Readable,
    Readable,
    Readable,
    Writable,
  ];
  // A program may end before it reads its input.
  for (const stream of child.stdio) stream?.on("error", () => {});
  stdout.on("data", (data: Buffer) => {
    stdoutBytes += data.length;
    if (stdoutBytes + stderrBytes > r.maxOutputBytes) kill("OUTPUT_LIMIT");
    else chunks.push(data);
  });
  stderr.on("data", (data: Buffer) => {
    stderrBytes += data.length;
    if (stdoutBytes + stderrBytes > r.maxOutputBytes) kill("OUTPUT_LIMIT");
  });
  status.on("data", (data: Buffer) => {
    info = (info + data).slice(0, 1024);
    const pid = Number(/"child-pid":\s*(\d+)/.exec(info)?.[1]);
    if (pid && !first) first = { pid, start: started(pid) };
  });
  login.end(r.login?.content ?? "");
  stdin.end(r.input ?? "");

  const timer = setTimeout(() => kill("DEADLINE"), r.wallMs);
  const closed = new Promise<void>((done) => {
    child.once("error", () => {
      if (!child.pid) ended = "NOT_STARTED";
      done();
    });
    child.once("close", () => done());
  });
  await Promise.race([
    closed,
    // Never wait without a limit for a pipe held by a surviving process.
    wait(r.wallMs + 5000, undefined, { ref: false }),
  ]);
  clearTimeout(timer);

  const alive = () =>
    !!first && first.start !== null && started(first.pid) === first.start;
  for (let i = 0; i < 50 && alive(); i++) {
    if (i === 10)
      try {
        process.kill(first!.pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    await wait(100);
  }
  for (const stream of child.stdio) stream?.destroy();
  return {
    ended,
    exit: child.exitCode,
    signal: child.signalCode,
    stdout: Buffer.concat(chunks).toString("utf8"),
    stdoutBytes,
    stderrBytes,
    elapsedMs: Math.round(performance.now() - from),
    tree:
      ended === "NOT_STARTED" || (first && !alive()) ? "TERMINATED" : "UNKNOWN",
  };
}
