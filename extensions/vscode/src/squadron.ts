// Runs the Squadron CLI for reading and checks everything it returns. This file
// does not use the editor API, so it can be exercised without an editor.
import { execFile } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";

const outputLimit = 1 << 20;
const systemPath = "/usr/bin:/bin";
// The watch bounds itself to about eleven seconds. Mission status replays the
// whole journal and takes several seconds on a small project.
const deadlines = { watch: 20_000, mission: 60_000 };
const missionId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const word = /^[A-Z][A-Z0-9_]{0,47}$/;
// Nothing else reaches the CLI. NODE_OPTIONS could load code from a project.
const inherited = [
  "HOME",
  "USER",
  "LANG",
  "LC_ALL",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
];

export const failures = {
  NOT_INITIALIZED:
    "This folder is not a Squadron project. Prepare the command to preview its setup.",
  DATABASE_MISSING:
    "This folder has a runbook but no local journal. Prepare the command to preview a restore.",
  NOT_CONFIGURED:
    "Set squadron.path in your user settings to the absolute path of the Squadron command.",
  PATH_REFUSED:
    "squadron.path and squadron.nodePath must be absolute paths of files outside the open folders. Nothing was started. To observe the Squadron checkout itself, point squadron.path to a built copy in another folder.",
  NOT_FOUND:
    "The configured Squadron or Node file was not found or cannot be executed. Check squadron.path and squadron.nodePath.",
  RUNTIME_MISSING:
    "The editor did not find Node. Set squadron.nodePath in your user settings.",
  TIMED_OUT: "Squadron did not answer in time and was stopped.",
  OUTPUT_LIMIT: "Squadron returned more than 1 MiB and was stopped.",
  INVALID_OUTPUT:
    "Squadron returned something this extension does not recognize. Check that both come from the same version.",
  FAILED:
    "Squadron could not complete the reading. Prepare the command to see its message in the terminal.",
  CANCELLED: "The reading was cancelled.",
} as const;
export type Failure = keyof typeof failures;
export type Outcome<T> =
  { ok: true; value: T } | { ok: false; reason: Failure };

export interface Attention {
  mission: string | null;
  state: string;
  reason: string;
}
export interface Observation {
  status: "OBSERVED" | "ATTENTION" | "UNKNOWN";
  state: string;
  reason: string;
  mission: string | null;
  guidance: string;
  // null means that the missions could not be assessed, never that all is well.
  attention: Attention[] | null;
  observedAt: number | null;
  lastEventAgeMs: number | null;
  missions: Record<(typeof totals)[number], number> | null;
  queue: { pending: number; nextDueAt: number | null } | null;
}
export interface MissionDetail {
  mission: string;
  state: string;
  tasks: { task: string; state: string; attempt: number; objective: string }[];
  checkpoint: string;
  nextAction: string;
}

export const totals = [
  "planned",
  "running",
  "suspended",
  "blocked",
  "finished",
] as const;

export const isMissionId = (value: unknown): value is string =>
  typeof value === "string" && missionId.test(value);

class InvalidOutput extends Error {}
type Fields = Record<string, unknown>;
function need(ok: boolean): asserts ok {
  if (!ok) throw new InvalidOutput();
}
function fields(value: unknown): Fields {
  need(typeof value === "object" && value !== null && !Array.isArray(value));
  return value as Fields;
}
function list(value: unknown): unknown[] {
  need(Array.isArray(value));
  return value;
}
function text(value: unknown): string {
  need(typeof value === "string");
  return value;
}
function code(value: unknown): string {
  need(typeof value === "string" && word.test(value));
  return value;
}
function count(value: unknown): number {
  need(Number.isSafeInteger(value) && (value as number) >= 0);
  return value as number;
}
function time(value: unknown): number {
  const at = Date.parse(text(value));
  need(Number.isFinite(at));
  return at;
}
const optional = <T>(value: unknown, read: (value: unknown) => T) =>
  value === null || value === undefined ? null : read(value);

export function readObservation(value: unknown, exit: number): Observation {
  const v = fields(value);
  need(v.schemaVersion === 1 && v.mode === "READ_ONLY" && v.type === "SAMPLE");
  const { status } = v;
  need(status === "OBSERVED" || status === "ATTENTION" || status === "UNKNOWN");
  need(exit === (status === "OBSERVED" ? 0 : 2));
  const attention = optional(v.attention, (value) =>
    list(value).map((item) => {
      const a = fields(item);
      return {
        mission: optional(a.mission, text),
        state: code(a.state),
        reason: code(a.reason),
      };
    }),
  );
  const observedAt = optional(v.observedAt, time);
  // A healthy result without its evidence is not a healthy result.
  need(
    status !== "OBSERVED" || (observedAt !== null && attention?.length === 0),
  );
  const missions = optional(v.missions, fields);
  const queue = optional(v.queue, fields);
  const pending = optional(queue?.pending, count);
  const journal = optional(v.journal, fields);
  return {
    status,
    state: code(v.state),
    reason: code(v.reason),
    mission: optional(v.mission, text),
    guidance: text(v.guidance),
    attention,
    observedAt,
    lastEventAgeMs: optional(journal?.lastEventAgeMs, count),
    missions:
      missions && missions.planned !== null
        ? {
            planned: count(missions.planned),
            running: count(missions.running),
            suspended: count(missions.suspended),
            blocked: count(missions.blocked),
            finished: count(missions.finished),
          }
        : null,
    queue:
      pending === null
        ? null
        : { pending, nextDueAt: optional(queue?.nextDueAt, time) },
  };
}

export function readMission(value: unknown, mission: string): MissionDetail {
  const v = fields(value);
  need(v.mission === mission);
  const continuity = fields(v.continuity);
  return {
    mission,
    state: code(v.state),
    tasks: list(v.tasks).map((item) => {
      const t = fields(item);
      return {
        task: text(t.task),
        state: code(t.state),
        attempt: count(t.attempt),
        objective: text(t.objective),
      };
    }),
    checkpoint: code(fields(continuity.checkpoint).status),
    nextAction: code(continuity.nextAction),
  };
}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest !== ".." && !rest.startsWith(".." + sep) && !isAbsolute(rest);
};
const resolved = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const isLink = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
// The path and every form it takes while its links are followed, so a link kept
// in the project cannot decide where a trusted path leads.
function route(path: string): string[] {
  const forms = [normalize(path)];
  for (let left = 40; left > 0; left--) {
    const parts = forms[forms.length - 1].split(sep);
    const at = parts.findIndex((_, i) =>
      isLink(parts.slice(0, i + 1).join(sep)),
    );
    if (at < 0) break;
    const link = parts.slice(0, at + 1).join(sep);
    forms.push(
      resolve(dirname(link), readlinkSync(link), ...parts.slice(at + 1)),
    );
  }
  return forms;
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// Quote for a POSIX shell or fish. Refuse what could leave the quotes, end the
// line or act as a key press.
function quoted(argument: string): string | null {
  if (/^[\w./-]+$/.test(argument)) return argument;
  return /['\\\p{C}\u2028\u2029]/u.test(argument) ? null : `'${argument}'`;
}

export interface Settings {
  path: unknown;
  nodePath: unknown;
}

export class SquadronClient {
  constructor(
    private readonly settings: Settings,
    private readonly workspaces: readonly string[],
  ) {}

  watch(cwd: string, signal: AbortSignal): Promise<Outcome<Observation>> {
    if (!existsSync(join(cwd, ".squadron")))
      return Promise.resolve({
        ok: false,
        reason: existsSync(join(cwd, "runbook/index.yaml"))
          ? "DATABASE_MISSING"
          : "NOT_INITIALIZED",
      });
    return this.run(
      cwd,
      ["recovery", "watch", "--offline", "--json"],
      deadlines.watch,
      signal,
      readObservation,
    );
  }

  async mission(
    cwd: string,
    mission: string,
    signal: AbortSignal,
  ): Promise<Outcome<MissionDetail>> {
    if (!isMissionId(mission)) return { ok: false, reason: "INVALID_OUTPUT" };
    return this.run(
      cwd,
      ["mission", "status", "--mission", mission, "--offline", "--json"],
      deadlines.mission,
      signal,
      (value) => readMission(value, mission),
    );
  }

  // The line a person can review and run. It has no line break.
  commandLine(args: readonly string[]): string | null {
    const program = this.program();
    if (!Array.isArray(program)) return null;
    const words = [...program, ...args].map(quoted);
    return words.includes(null) ? null : words.join(" ");
  }

  private outside(path: string) {
    // The editor and the kernel can disagree about ".." after a link.
    if (path.split(sep).includes("..")) return false;
    try {
      const forms = [...route(path), resolved(path)];
      return this.workspaces.every((root) =>
        forms.every(
          (form) => !inside(root, form) && !inside(resolved(root), form),
        ),
      );
    } catch {
      // A route that cannot be read is not known to stay outside.
      return false;
    }
  }

  private program(): string[] | Failure {
    const { path, nodePath } = this.settings;
    if (!path) return "NOT_CONFIGURED";
    const program = nodePath ? [nodePath, path] : [path];
    for (const file of program) {
      if (
        typeof file !== "string" ||
        !isAbsolute(file) ||
        file.includes("\0") ||
        !this.outside(file)
      )
        return "PATH_REFUSED";
      if (!isFile(file)) return "NOT_FOUND";
    }
    return program as string[];
  }

  private environment() {
    const env: NodeJS.ProcessEnv = {};
    for (const name of inherited)
      if (process.env[name] !== undefined) env[name] = process.env[name];
    // A relative or project entry would let a repository supply node or git. An
    // empty PATH does the same, because it stands for the current directory.
    env.PATH =
      (process.env.PATH ?? "")
        .split(delimiter)
        .filter((entry) => isAbsolute(entry) && this.outside(entry))
        .join(delimiter) || systemPath;
    return env;
  }

  private run<T>(
    cwd: string,
    args: string[],
    timeout: number,
    signal: AbortSignal,
    read: (value: unknown, exit: number) => T,
  ): Promise<Outcome<T>> {
    return new Promise((done) => {
      const fail = (reason: Failure) => done({ ok: false, reason });
      if (signal.aborted) return fail("CANCELLED");
      const program = this.program();
      if (!Array.isArray(program)) return fail(program);
      const [file, ...first] = program;
      const child = execFile(
        file,
        [...first, ...args],
        {
          cwd,
          env: this.environment(),
          encoding: "utf8",
          maxBuffer: outputLimit,
          timeout,
          killSignal: "SIGKILL",
          windowsHide: true,
        },
        (error, stdout) => {
          signal.removeEventListener("abort", stop);
          if (signal.aborted) return fail("CANCELLED");
          const exit = error ? error.code : 0;
          if (String(exit) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            return fail("OUTPUT_LIMIT");
          if (error?.killed) return fail("TIMED_OUT");
          if (typeof exit === "string") return fail("NOT_FOUND");
          if (exit === 127) return fail("RUNTIME_MISSING");
          // Exit 2 is a complete answer that asks for attention.
          if (exit !== 0 && exit !== 2) return fail("FAILED");
          try {
            done({ ok: true, value: read(JSON.parse(stdout), exit) });
          } catch {
            fail("INVALID_OUTPUT");
          }
        },
      );
      // The signal option of execFile sends SIGTERM, which a process can ignore.
      const stop = () => child.kill("SIGKILL");
      signal.addEventListener("abort", stop, { once: true });
      child.stdin?.end();
    });
  }
}
