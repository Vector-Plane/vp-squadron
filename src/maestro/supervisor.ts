import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homes } from "../config/local.js";
import { journalCustody } from "../storage/custody.js";
import { atomic, check, digest, safe } from "../policies/files.js";
import { MissionQueue } from "./queue.js";

const denied = {
  status: "BLOCKED",
  reason: "LOCAL_SUPERVISOR_UNAVAILABLE_OR_DENIED",
};
const commands =
  /^(status|pause|stop|(?:submit|resume) [A-Za-z0-9][A-Za-z0-9_.-]{0,31})$/;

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
function frame(s: Socket, limit: number, done: (line: string) => void) {
  let data = "";
  s.setEncoding("utf8");
  const deadline = setTimeout(() => s.destroy(), limit === 64 ? 5000 : 60000);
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
function client(locator: string, command: string) {
  const file = lstatSync(locator);
  check(
    file.isFile() &&
      file.uid === process.getuid?.() &&
      !(file.mode & 0o077) &&
      file.size === 36,
    "Bad locator",
  );
  const key = readFileSync(locator, "utf8");
  check(/^[a-f0-9-]{36}$/.test(key), "Bad endpoint");
  const path = ".squadron/m-" + key + ".sock";
  const info = lstatSync(path);
  check(
    info.isSocket() && info.uid === process.getuid?.() && !(info.mode & 0o077),
    "Untrusted endpoint",
  );
  return new Promise<unknown>((resolve) => {
    const socket = createConnection(path, () => socket.write(command + "\n"));
    socket.on("error", () => socket.destroy());
    socket.on("close", () => resolve({ ...denied, outcome: "UNKNOWN" }));
    frame(socket, 4096, (line) => {
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve(denied);
      }
      socket.destroy();
    });
  });
}

async function serve(root: string, state: string, locator: string) {
  // A kernel-owned exclusive address disappears on crash. It accepts no
  // commands. A separate per-launch private filesystem socket carries RPC.
  const guard = createServer((socket) => socket.destroy());
  await listen(guard, "\0squadron-maestro-" + digest(root));
  const key = randomUUID();
  const path = ".squadron/m-" + key + ".sock";
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  let queue: MissionQueue;
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    frame(socket, 64, (line) => {
      let result: unknown = denied;
      try {
        check(commands.test(line), "Unknown command");
        const [verb, mission = ""] = line.split(" ");
        result = queue.request(verb, mission);
      } catch {
        /* never reflect command arguments or journal content */
      }
      socket.end(JSON.stringify(result) + "\n", () => socket.destroy());
    });
  });
  server.maxConnections = 16;
  const drain = () => queue.stop();
  try {
    queue = new MissionQueue(root, state, resolve);
    await listen(server, path);
    atomic(locator, key);
    process.once("SIGINT", drain);
    process.once("SIGTERM", drain);
    queue.start();
    await promise;
    return { status: "STOPPED" };
  } finally {
    process.off("SIGTERM", drain);
    process.off("SIGINT", drain);
    if (server.listening)
      await new Promise<void>((done) => server.close(() => done()));
    guard.close();
  }
}
export async function supervise(root: string, verb: string, mission: string) {
  try {
    check(
      process.platform === "linux" && realpathSync(".") === root,
      "Unsupported host",
    );
    journalCustody(root);
    const state = homes().state;
    const locator = safe(state, "endpoint-" + digest(root));
    if (verb === "serve") return await serve(root, state, locator);
    const line = mission ? verb + " " + mission : verb;
    check(commands.test(line), "Bad request");
    return await client(locator, line);
  } catch {
    return denied;
  }
}
