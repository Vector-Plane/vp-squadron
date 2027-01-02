import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  statfsSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { check, digest } from "../../policies/files.js";
import type { Egress } from "./egress.js";

const bwrap = "/usr/bin/bwrap";
const systemdRun = "/usr/bin/systemd-run";
const systemctl = "/usr/bin/systemctl";
const home = "/home/agent";
const node = "/opt/agent/node";
const bridge = {
  source: fileURLToPath(new URL("./bridge.js", import.meta.url)),
  inside: "/opt/agent/bridge.mjs",
  port: "3128",
};

export interface Limits {
  memoryBytes: number;
  tasks: number;
  cpuPercent: number;
  // Both are charged to memoryBytes as well.
  tmpBytes: number;
  homeBytes: number;
  // Sampled, not imposed. A fast writer can pass it between two samples.
  minFreeDiskBytes: number;
}
const MiB = 2 ** 20;
export const runLimits: Limits = {
  memoryBytes: 4096 * MiB,
  tasks: 512,
  cpuPercent: 200,
  tmpBytes: 512 * MiB,
  homeBytes: 256 * MiB,
  minFreeDiskBytes: 5e9,
};
const diskSampleMs = 500;
// Longer than Squadron itself waits after the deadline.
const scopeGraceMs = 15000;
// Space that cannot be measured counts as missing.
const lowDisk = (path: string, floor: number) => {
  try {
    const { bavail, bsize } = statfsSync(path);
    return bavail * bsize < floor;
  } catch {
    return true;
  }
};

// The limits cover the whole process tree. systemd-run joins the new scope and
// then becomes the command: same PID, same descriptors and same parent.
const scopeName = (workspace: string) =>
  "squadron-agent-" + digest(workspace).slice(0, 32) + ".scope";
const scoped = (limits: Limits, wallMs: number, workspace?: string) => [
  systemdRun,
  ...["--user", "--scope", "--quiet", "--collect"],
  ...(workspace ? ["--unit=" + scopeName(workspace)] : []),
  // The default description would copy the command line to the system journal.
  "--description=Squadron agent run",
  ...["-p", "MemoryMax=" + limits.memoryBytes, "-p", "MemorySwapMax=0"],
  // systemd ends the scope even when Squadron cannot.
  ...["-p", "RuntimeMaxSec=" + Math.ceil((wallMs + scopeGraceMs) / 1000)],
  ...["-p", "TimeoutStopSec=5"],
  ...["-p", "TasksMax=" + limits.tasks],
  ...["-p", "CPUQuota=" + limits.cpuPercent + "%", "--"],
];
const hostEnvironment = () => ({
  PATH: "/usr/bin:/bin",
  XDG_RUNTIME_DIR: "/run/user/" + process.getuid?.(),
});
const systemPaths = () =>
  ["bin", "lib", "lib64", "sbin"]
    .filter((name) => existsSync("/" + name))
    .flatMap((name) => ["--symlink", "usr/" + name, "/" + name]);
const trusted = (file: string) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.uid === 0 && !(stat.mode & 0o022);
};
const output = (command: string[]) =>
  spawnSync(command[0]!, command.slice(1), {
    cwd: "/",
    env: hostEnvironment(),
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "ignore"],
  }).stdout;

export interface Host {
  sandbox: boolean;
  limits: boolean;
}
let observed: Host | undefined;
// Tries each mechanism once per process. The limits count only when the kernel
// shows the requested values.
export function inspectHost(): Host {
  if (observed) return observed;
  const linux = process.platform === "linux";
  const { memoryBytes, tasks, cpuPercent } = runLimits;
  const read =
    'cd "/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)" && cat memory.max memory.swap.max pids.max cpu.max';
  observed = {
    sandbox:
      linux &&
      trusted(bwrap) &&
      output([
        bwrap,
        ...["--unshare-all", "--unshare-user", "--disable-userns"],
        ...["--ro-bind", "/usr", "/usr", ...systemPaths()],
        ...["--", "/usr/bin/echo", "ready"],
      ]) === "ready\n",
    limits:
      linux &&
      trusted(systemdRun) &&
      output([...scoped(runLimits, 0), "/bin/sh", "-c", read]) ===
        [memoryBytes, 0, tasks, cpuPercent * 1000 + " 100000", ""].join("\n"),
  };
  return observed;
}

// Whether a process of the run in this workspace can still exist. A machine
// without a user manager never had a scope. A manager that gives no answer
// proves nothing.
export function scopeState(workspace: string): "ACTIVE" | "ENDED" | "UNKNOWN" {
  const manager = hostEnvironment().XDG_RUNTIME_DIR + "/systemd/private";
  if (!trusted(systemctl) || !existsSync(manager)) return "ENDED";
  const show = ["--user", "show", "--property=ActiveState", "--value"];
  const state = output([systemctl, ...show, scopeName(workspace)])?.trim();
  if (!state) return "UNKNOWN";
  return ["inactive", "failed"].includes(state) ? "ENDED" : "ACTIVE";
}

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
      mounts: [[root, inside]],
    };
  }
  return null;
}

// Identifies a process across PID reuse. Z and X have already ended.
export function started(pid: number) {
  try {
    const fields = readFileSync("/proc/" + pid + "/stat", "utf8")
      .replace(/^.*\) /s, "")
      .split(" ");
    return /^[ZX]$/.test(fields[0]!) ? null : fields[19];
  } catch {
    return null;
  }
}

interface Request {
  launch: Launch;
  args: string[];
  environment: Record<string, string>;
  nestedSandbox: boolean;
  // Without it, the sandbox has no network at all.
  egress?: Egress;
  signal?: AbortSignal;
  beforeSpawn?: () => void;
  limits?: Limits;
  wallMs: number;
  maxOutputBytes: number;
  input?: string;
  workspace?: { path: string; mask: string };
  login?: { destination: string; content: string };
}
type Interruption =
  "DEADLINE" | "OUTPUT_LIMIT" | "CANCELLED" | "LOW_DISK" | "NETWORK_DOWN";
export interface Outcome {
  ended: "EXITED" | "NOT_STARTED" | Interruption;
  startRefusal?:
    | "ADMISSION_UNCONFIRMED"
    | "CANCELLED"
    | "NETWORK_DOWN"
    | "LOW_DISK";
  exit: number | null;
  signal: string | null;
  stdout: string;
  stdoutBytes: number;
  stderrBytes: number;
  elapsedMs: number;
  // Observed from the first process of the PID namespace, not assumed.
  tree: "TERMINATED" | "UNKNOWN";
}

function sandboxArgs(r: Request, limits: Limits) {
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
    ...["--size", String(limits.tmpBytes), "--tmpfs", "/tmp"],
    ...["--perms", "0700", "--size", String(limits.homeBytes)],
    ...["--tmpfs", home, ...systemPaths()],
    ...["--ro-bind", realpathSync(process.execPath), node],
  ];
  if (!r.nestedSandbox) args.push("--disable-userns");
  if (r.egress) {
    args.push("--ro-bind", bridge.source, bridge.inside);
    args.push("--ro-bind", r.egress.socket, "/run/egress.sock");
    // The program checks the certificates of its provider.
    if (existsSync("/etc/ssl"))
      args.push("--ro-bind", realpathSync("/etc/ssl"), "/etc/ssl");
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
  const command = [...r.launch.command];
  const environment = {
    HOME: home,
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    TMPDIR: "/tmp",
    ...(r.egress && { HTTPS_PROXY: "http://127.0.0.1:" + bridge.port }),
    ...r.environment,
  };
  for (const [name, value] of Object.entries(environment))
    args.push("--setenv", name, value);
  if (r.egress)
    command.unshift(node, bridge.inside, "/run/egress.sock", bridge.port);
  return [...args, "--", ...command, ...r.args];
}

// Every reason to end a run from outside. Returns the way to stop watching.
function watch(
  r: Request,
  limits: Limits,
  kill: (reason: Interruption) => void,
) {
  const listeners = [
    [r.signal, () => kill("CANCELLED")],
    [r.egress?.closed, () => kill("NETWORK_DOWN")],
  ] as const;
  for (const [signal, end] of listeners) signal?.addEventListener("abort", end);
  const deadline = setTimeout(() => kill("DEADLINE"), r.wallMs);
  const disk = setInterval(() => {
    if (r.workspace && lowDisk(r.workspace.path, limits.minFreeDiskBytes))
      kill("LOW_DISK");
  }, diskSampleMs);
  return () => {
    for (const [signal, end] of listeners)
      signal?.removeEventListener("abort", end);
    clearTimeout(deadline);
    clearInterval(disk);
  };
}

const notStarted: Outcome = {
  ended: "NOT_STARTED",
  exit: null,
  signal: null,
  stdout: "",
  stdoutBytes: 0,
  stderrBytes: 0,
  elapsedMs: 0,
  tree: "TERMINATED",
};

export async function contained(
  r: Request,
  host = inspectHost(),
): Promise<Outcome> {
  const from = performance.now();
  const limits = r.limits ?? runLimits;
  // A supervised refusal must neither invite automatic retry nor trigger
  // worktree cleanup without the mission's confirmed authority.
  const refused = (reason: NonNullable<Outcome["startRefusal"]>): Outcome =>
    r.beforeSpawn ? { ...notStarted, startRefusal: reason } : notStarted;
  if (r.signal?.aborted) return refused("CANCELLED");
  if (r.egress?.closed.aborted) return refused("NETWORK_DOWN");
  if (r.workspace && lowDisk(r.workspace.path, limits.minFreeDiskBytes))
    return refused("LOW_DISK");
  // No fallback: if the scope cannot be created now, nothing runs.
  const [file, ...args] = [
    ...(host.limits ? scoped(limits, r.wallMs, r.workspace?.path) : []),
    bwrap,
    ...sandboxArgs(r, limits),
  ];
  const env = hostEnvironment();
  try {
    r.beforeSpawn?.();
  } catch {
    return refused("ADMISSION_UNCONFIRMED");
  }
  if (r.signal?.aborted) return refused("CANCELLED");
  if (r.egress?.closed.aborted) return refused("NETWORK_DOWN");
  const child = spawn(file!, args, {
    // Its own process group. The PID namespace also covers detached children.
    detached: true,
    env,
    cwd: "/",
    stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
  });
  let ended = "EXITED" as Outcome["ended"];
  let stdoutBytes = 0,
    stderrBytes = 0,
    info = "";
  const chunks: Buffer[] = [];
  let first: { pid: number; start: string | null } | undefined;
  const kill = (reason: Interruption) => {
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

  const unwatch = watch(r, limits, kill);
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
  unwatch();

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
