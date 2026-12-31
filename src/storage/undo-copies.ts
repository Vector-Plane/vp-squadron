import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { digest, safe } from "../policies/files.js";

const named =
  /^undo-(\d+)-(\d+)-(\d+)-([0-9a-f]{12})-([0-9a-f]{12})-[A-Za-z0-9]{6}$/;
const contents = new Set([
  ".squadron",
  ".squadron/state.sqlite",
  ".squadron/state.sqlite-journal",
]);

const short = (file: string) =>
  digest("squadron-undo " + readFileSync(file, "utf8").trim()).slice(0, 12);
const startOf = (pid: string) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
};
// The process start, PID namespace, boot and host tell a dead owner from a
// reused PID, another container or another machine. Null outside Linux.
function owner() {
  try {
    // Another PID namespace can still show the /proc of its parent.
    if (readlinkSync("/proc/self") !== String(process.pid)) return null;
    return {
      start: startOf("self"),
      space: readlinkSync("/proc/self/ns/pid").replace(/\D/g, ""),
      boot: short("/proc/sys/kernel/random/boot_id"),
      host: short("/etc/machine-id"),
    };
  } catch {
    return null;
  }
}

// The name carries the owner, so no crash can leave a copy without one.
export function createUndoCopy(root: string) {
  const own = owner();
  const name = own
    ? [process.pid, own.start, own.space, own.boot, own.host].join("-") + "-"
    : "";
  return mkdtempSync(join(safe(root, ".squadron"), "undo-" + name));
}

function ownerOf(name: string) {
  const [, pid, start, space, boot, host] = named.exec(name) ?? [];
  const own = owner();
  if (!pid || !own || host !== own.host) return "UNKNOWN";
  if (boot !== own.boot) return "DEAD";
  if (space !== own.space) return "UNKNOWN";
  try {
    return startOf(pid) === start ? "ALIVE" : "DEAD";
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ESRCH" ? "DEAD" : "UNKNOWN";
  }
}

// Exactly what the rehearsal writes, private and owned by this user.
function isOurs(path: string) {
  try {
    const uid = process.getuid?.();
    const folder = lstatSync(path);
    return (
      folder.isDirectory() &&
      folder.uid === uid &&
      !(folder.mode & 0o077) &&
      readdirSync(path, { recursive: true }).every((entry) => {
        const name = String(entry);
        const stat = lstatSync(join(path, name));
        return (
          contents.has(name) &&
          stat.uid === uid &&
          (name === ".squadron"
            ? stat.isDirectory()
            : stat.isFile() && stat.nlink === 1)
        );
      })
    );
  } catch {
    return false;
  }
}

// Private copies that a killed process left behind. Only the first group is
// proven to be ours without a living owner. A copy in use is in neither.
export function leftUndoCopies(root: string) {
  const folder = safe(root, ".squadron");
  const abandoned: string[] = [];
  const unproven: string[] = [];
  for (const name of readdirSync(folder)) {
    if (!name.startsWith("undo-")) continue;
    const state = ownerOf(name);
    if (state === "DEAD" && isOurs(join(folder, name))) abandoned.push(name);
    else if (state !== "ALIVE") unproven.push(name);
  }
  return { abandoned, unproven };
}

export function removeUndoCopies(root: string) {
  try {
    for (const name of leftUndoCopies(root).abandoned)
      rmSync(join(root, ".squadron", name), { recursive: true, force: true });
  } catch {
    // Housekeeping never blocks the work. Doctor still names what is left.
  }
}
