import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { started } from "../adapters/runner/sandbox.js";
import { check, safe } from "../policies/files.js";

// What identifies a process. Another one can get the same number later.
const identity = (pid: number) => pid + " " + (started(pid) ?? "-");
function alive(name: string) {
  const pid = Number(name.split(" ")[0]);
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return identity(pid) === name;
}
export type StopRequest = "pause" | "cancel";
// How the operator reaches a `mission advance` between two steps, when no
// session exists. Each line names what it is for: a process, or the consent of
// one mode change. So a line that stays stops nothing else.
export class AdvanceSignal {
  constructor(private readonly file: string) {}
  private lines() {
    return existsSync(this.file)
      ? readFileSync(this.file, "utf8").split("\n")
      : [];
  }
  private add(line: string) {
    appendFileSync(this.file, line + "\n", { mode: 0o600, flush: true });
  }
  // Every process that is alive, in the order in which they began.
  private advancing() {
    const names = this.lines()
      .filter((line) => line.startsWith("advance "))
      .map((line) => line.slice("advance ".length));
    return [...new Set(names)].filter(alive);
  }
  // Two can begin together, so the order of the lines decides which one stays.
  begin() {
    const own = identity(process.pid);
    this.add("advance " + own);
    check(
      this.advancing()[0] === own,
      "Another mission advance of this mission is active",
    );
  }
  live() {
    return this.advancing().length > 0;
  }
  // This process waits for answers of the operator and goes on after them.
  wait() {
    this.add("waiting " + identity(process.pid));
  }
  waiting() {
    const lines = this.lines();
    return this.advancing().some((name) => lines.includes("waiting " + name));
  }
  // Names the lease that a step of this process is about to take.
  claim(owner: string) {
    const own = identity(process.pid);
    if (this.advancing().includes(own)) this.add(`lease ${owner} ${own}`);
  }
  claimed(owner: string) {
    return this.lines().some((line) => line.startsWith(`lease ${owner} `));
  }
  // False when no advance is alive to read it.
  request(kind: StopRequest) {
    const names = this.advancing();
    for (const name of names) this.add(kind + " " + name);
    return names.length > 0;
  }
  requested(names = this.advancing()): StopRequest | null {
    const lines = this.lines();
    const asked = (kind: StopRequest) =>
      names.some((name) => lines.includes(kind + " " + name));
    return asked("cancel") ? "cancel" : asked("pause") ? "pause" : null;
  }
  // Only for the process that runs now.
  own() {
    return this.requested([identity(process.pid)]);
  }
  // The digest of the event that recorded the mode.
  lower(consent: string) {
    this.add("assisted " + consent);
  }
  lowerings(consent: string) {
    return this.lines().filter((line) => line === "assisted " + consent).length;
  }
}

export const advanceSignal = (root: string, mission: string) =>
  new AdvanceSignal(safe(root, ".squadron/advance-" + mission));

// The pause file of one mission, as seen by one execution.
export class PauseSignal {
  // A request seen before the lease could only address an earlier executor.
  // An explicit resume supersedes it. Any other request still stops this one.
  private readonly superseded: string | undefined;
  constructor(
    private readonly flag: string,
    resume: boolean,
    // A run that is a step of `mission advance` stops for its request too.
    private readonly advance?: AdvanceSignal,
  ) {
    this.superseded = resume ? this.request() : undefined;
  }
  // Rewriting or replacing the file makes a new request.
  private request() {
    const file = lstatSync(this.flag, { bigint: true, throwIfNoEntry: false });
    return file && file.ino + ":" + file.ctimeNs;
  }
  pending() {
    const request = this.request();
    return (
      (request !== undefined && request !== this.superseded) ||
      !!this.advance?.own()
    );
  }
  dropSuperseded() {
    if (this.superseded && this.request() === this.superseded) this.clear();
  }
  // Once admitted, every file on disk addresses this execution.
  present() {
    return existsSync(this.flag) || !!this.advance?.own();
  }
  // The operator accepts that a cancelled call can leave an unknown cost. An
  // earlier build reads the same file as an ordinary pause.
  cancelled() {
    const cancel = (flag: string) =>
      existsSync(flag) && readFileSync(flag, "utf8") === "cancel";
    return cancel(this.flag) || this.advance?.own() === "cancel";
  }
  clear() {
    rmSync(this.flag, { force: true });
  }
}
