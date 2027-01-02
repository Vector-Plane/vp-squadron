import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homes } from "../config/local.js";
import type { AgentSupport } from "../domain/execution.js";
import { LockHeld, ServiceLock } from "../storage/service-lock.js";
import { InterruptedWrite } from "../storage/interrupted.js";
import type { Journal } from "../storage/journal.js";
import { journalCustody } from "../storage/custody.js";
import { atomic, check, digest, safe } from "../policies/files.js";
import { privateText } from "../recovery/inspect.js";
import { diagnose, observationTimeout } from "./schedule.js";
import type { MissionQueue } from "./queue.js";

const denied = {
  status: "BLOCKED",
  reason: "LOCAL_SUPERVISOR_UNAVAILABLE_OR_DENIED",
};
// SQLite reports a full disk as SQLITE_FULL, which is 13.
const isFull = (error: unknown) =>
  error instanceof Error &&
  ((error instanceof InterruptedWrite && error.reason === "STORAGE_FULL") ||
    ("code" in error && error.code === "ENOSPC") ||
    ("errcode" in error && (Number(error.errcode) & 0xff) === 13));
// Name a full disk and what is certain about the request. The queue is the last
// write of a submit or resume, and serve fails before it starts any work. A
// pause or stop can fail between two writes.
function refusal(error: unknown, verb: string) {
  if (error instanceof InterruptedWrite && error.reason !== "STORAGE_FULL")
    return {
      status: "BLOCKED",
      reason: error.reason,
      guidance: error.message,
    };
  if (!isFull(error)) return denied;
  const [outcome, known, next] =
    verb === "serve"
      ? ["NOT_STARTED", "The supervisor did not start.", "start it again"]
      : ["submit", "resume", "schedule"].includes(verb)
        ? [
            "NOT_QUEUED",
            "This request was not queued and nothing of it was recorded.",
            "send it again",
          ]
        : [
            "UNKNOWN",
            "This request may be partly recorded.",
            "check maestro status before you repeat it",
          ];
  return {
    status: "BLOCKED",
    reason: "STORAGE_FULL",
    outcome,
    nextAction: "FREE_DISK_SPACE",
    guidance: `No space is left on the disk of this project or of the Squadron state directory. ${known} Free space there, then ${next}.`,
  };
}
const commands =
  /^(status|doctor|pause|drain|stop|(?:submit|resume) [A-Za-z0-9][A-Za-z0-9_.-]{0,31}|schedule [A-Za-z0-9][A-Za-z0-9_.-]{0,31}(?: [0-9T:.Z-]{24}){2})$/;

function listen(server: Server, path: string) {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

// Each connection carries exactly one bounded, newline-delimited request.
// OS access to the private directory is the local trust boundary.
function frame(
  s: Socket,
  limit: number,
  timeout: number,
  done: (line: string) => void,
) {
  let data = "";
  s.setEncoding("utf8");
  const deadline = setTimeout(() => s.destroy(), timeout);
  s.once("close", () => clearTimeout(deadline));
  s.on("data", (part: string) => {
    data += part;
    if (data.length > limit) {
      s.destroy();
      return;
    }
    if (!data.includes("\n")) return;
    s.pause();
    if (data.indexOf("\n") !== data.length - 1) {
      s.destroy();
      return;
    }
    clearTimeout(deadline);
    done(data.slice(0, -1));
  });
}
function endpoint(locator: string) {
  const key = privateText(locator, "locator");
  check(key !== null && /^[a-f0-9-]{36}$/.test(key), "Bad endpoint");
  const path = ".squadron/m-" + key + ".sock";
  const info = lstatSync(path, { bigint: true });
  check(
    info.isSocket() &&
      info.uid === BigInt(process.getuid!()) &&
      !(info.mode & 0o077n),
    "Untrusted endpoint",
  );
  return { path, info };
}
function counter(value: unknown) {
  check(
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
    "Invalid counter",
  );
  return value;
}

function publishedStatus(
  value: Record<string, unknown>,
  report: ReturnType<typeof diagnose>,
) {
  const { started, heldByPause, rulesChanged, last, refill } = value;
  check(
    typeof started === "string" &&
      new Date(started).toISOString() === started &&
      Date.parse(started) <= Date.parse(report.observedAt) &&
      typeof heldByPause === "boolean" &&
      typeof rulesChanged === "boolean" &&
      value.executor === "native-local" &&
      value.agents === "UNKNOWN",
    "Invalid status",
  );
  check(
    last === null ||
      (typeof last === "object" &&
        "state" in last &&
        typeof last.state === "string" &&
        ["SUSPENDED", "FINISHED", "BLOCKED"].includes(last.state) &&
        "sequence" in last),
    "Invalid receipt",
  );
  check(
    refill &&
      typeof refill === "object" &&
      "status" in refill &&
      (refill.status === "MEASURED" || refill.status === "INSUFFICIENT_SAMPLE"),
    "Invalid refill",
  );
  const metrics = refill as Record<string, unknown>;
  return {
    status: "OBSERVED",
    observedAt: report.observedAt,
    writerRefusals: counter(report.writerRefusals),
    refill: {
      status: refill.status,
      samples: counter(metrics.samples),
      p95Ms: metrics.p95Ms === null ? null : counter(metrics.p95Ms),
      maxMs: counter(metrics.maxMs),
      idleMs: counter(metrics.idleMs),
      explainedMs: counter(metrics.explainedMs),
      overTarget: counter(metrics.overTarget),
      gaps: counter(metrics.gaps),
    },
    nextWriterCheck: report.nextWriterCheck,
    windows: report.windows.map(
      ({ occurrence, dueAt, latestStart, state }) => ({
        occurrence,
        dueAt,
        latestStart,
        state,
      }),
    ),
    instance: report.instance,
    started,
    phase: report.phase,
    queueDepth: report.queueDepth,
    heldByPause,
    setAside: report.setAside ?? [],
    orphanedQueues: counter(value.orphanedQueues),
    rulesChanged,
    activeTasks: counter(value.activeTasks),
    executor: "native-local",
    agents: "UNKNOWN",
    last:
      last === null
        ? null
        : { state: last.state, sequence: counter(last.sequence) },
  };
}

function client(
  locator: string,
  command: string,
  root: string,
  custody: string,
) {
  const { path, info: peer } = endpoint(locator);
  const observing = command === "doctor" || command === "status";
  const timeout = observing ? observationTimeout(command) : 60000;
  const sentAt = Date.now();
  return new Promise<unknown>((resolve) => {
    const socket = createConnection(path, () => socket.write(command + "\n"));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => resolve({ ...denied, outcome: "UNKNOWN" }));
    frame(socket, 16384, timeout, (line) => {
      try {
        const value: unknown = JSON.parse(line);
        if (observing) {
          const current = endpoint(locator);
          check(
            current.path === path &&
              current.info.dev === peer.dev &&
              current.info.ino === peer.ino &&
              current.info.ctimeNs === peer.ctimeNs &&
              journalCustody(root) === custody,
            "Changed owner",
          );
          const diagnosis = diagnose(value, sentAt, command);
          resolve(
            command === "doctor"
              ? diagnosis
              : publishedStatus(value as Record<string, unknown>, diagnosis),
          );
        } else resolve(value);
      } catch {
        resolve(denied);
      }
      socket.destroy();
    });
  });
}

type Agents = (db: Journal) => AgentSupport;

async function serve(
  root: string,
  state: string,
  locator: string,
  agents?: Agents,
) {
  // Only the service needs the whole engine. Clients just send one line.
  const { MissionQueue } = await import("./queue.js");
  // The queue has read the parser version. Load the parser now, so replacing
  // the installed packages cannot mix two versions while the service runs.
  (await import("../discovery/compiler.js")).compiler();
  // Older builds only hold the abstract address. Never substitute another
  // address or infer who holds it. Keep both guards through RPC shutdown.
  let lock: ServiceLock;
  try {
    lock = new ServiceLock(root, ".squadron/maestro.lock");
  } catch (error) {
    if (isFull(error)) throw error;
    return contention(
      error instanceof LockHeld
        ? "SUPERVISOR_LOCK_HELD"
        : "SUPERVISOR_LOCK_UNAVAILABLE",
    );
  }
  try {
    const guard = createServer((socket) => socket.destroy());
    try {
      await listen(guard, "\0squadron-maestro-" + digest(root));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE")
        return contention("SUPERVISOR_ADDRESS_IN_USE");
      throw error;
    }
    try {
      return await runQueue(root, state, locator, MissionQueue, agents);
    } finally {
      await new Promise<void>((done) => guard.close(() => done()));
    }
  } finally {
    lock.close();
  }
}

function contention(
  reason:
    | "SUPERVISOR_ADDRESS_IN_USE"
    | "SUPERVISOR_LOCK_HELD"
    | "SUPERVISOR_LOCK_UNAVAILABLE",
) {
  return {
    status: "BLOCKED",
    reason,
    outcome: "NOT_STARTED",
    nextAction: "CHECK_SUPERVISOR",
    guidance:
      "Run squadron maestro status --offline. Confirm ownership before draining your own supervisor. If ownership is unclear or the lock is unavailable, preserve the files and ask the project owner to inspect the private directory.",
  };
}

async function runQueue(
  root: string,
  state: string,
  locator: string,
  Queue: typeof MissionQueue,
  agents?: Agents,
) {
  const key = randomUUID();
  const path = ".squadron/m-" + key + ".sock";
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  let queue: MissionQueue;
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    frame(socket, 96, 5000, (line) => {
      let result: unknown;
      const [verb, mission = "", due, latest] = line.split(" ");
      try {
        check(commands.test(line), "Unknown command");
        result = queue.request(
          verb === "schedule" ? "submit" : verb,
          mission,
          due,
          latest,
        );
      } catch (error) {
        // Never reflect command arguments or journal content.
        result = refusal(error, verb);
      }
      socket.end(JSON.stringify(result) + "\n", () => socket.destroy());
    });
  });
  server.maxConnections = 16;
  // A signal ends the service and keeps the queue. Only `maestro stop` cancels
  // requests. A repeated signal asks for the same again, so it never ends the
  // process between two writes.
  const leave = () => queue.leave("signal");
  try {
    queue = new Queue(root, state, resolve, agents);
    await listen(server, path);
    atomic(locator, key);
    process.on("SIGINT", leave);
    process.on("SIGTERM", leave);
    queue.start();
    await promise;
    return { status: "STOPPED" };
  } finally {
    if (server.listening)
      await new Promise<void>((done) => server.close(() => done()));
    process.off("SIGTERM", leave);
    process.off("SIGINT", leave);
  }
}
export async function supervise(
  root: string,
  verb: string,
  mission: string,
  due = "",
  latest = "",
  agents?: Agents,
) {
  try {
    check(
      process.platform === "linux" && realpathSync(".") === root,
      "Unsupported host",
    );
    const custody = journalCustody(root);
    const state = homes().state;
    const locator = safe(state, "endpoint-" + digest(root));
    if (verb === "serve") return await serve(root, state, locator, agents);
    check(
      !(due || latest) || (verb === "submit" && due && latest),
      "Invalid schedule",
    );
    const line = due
      ? ["schedule", mission, due, latest].join(" ")
      : mission
        ? verb + " " + mission
        : verb;
    check(commands.test(line), "Bad request");
    return await client(locator, line, root, custody);
  } catch (error) {
    return refusal(error, verb);
  }
}
