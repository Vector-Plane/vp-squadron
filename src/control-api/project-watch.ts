import { homedir } from "node:os";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { homes, rawHash } from "../config/local.js";
import {
  cacheAge,
  cacheTime,
  comparisonRemaining,
  patienceMs,
  type CacheTime,
} from "../discovery/cache-age.js";
import type { ProjectState } from "../discovery/index.js";
import { checkComparison } from "../governance/index.js";

const currentMs = 5000;
const idleMs = 120000;

type Grant = { project: string; policyHash: string };

// One comparison per room. A stopped thread keeps its slot until exit.
export class ProjectWatch {
  private grant?: Grant;
  private thread?: Worker;
  private pin?: string | null;
  private reading?: Promise<void>;
  private cancelRead?: () => void;
  private last?: { state: ProjectState | null; at: CacheTime };
  private idle?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private stopping = false;
  private retirement?: Promise<void>;
  private finishRetirement?: () => void;
  private closed = false;

  constructor(private readonly root: string) {}

  need(grant?: Grant) {
    if (this.closed) return;
    if (
      this.grant?.project !== grant?.project ||
      this.grant?.policyHash !== grant?.policyHash
    )
      this.rest();
    this.grant = grant && { ...grant };
  }

  private authorized() {
    if (!this.grant || this.closed || this.stopping) return false;
    try {
      const { project, policyHash } = this.grant;
      checkComparison(this.root, project, policyHash);
      if (this.thread && rawHash() !== this.pin)
        throw Error("Settings changed");
      return true;
    } catch {
      this.need();
      return false;
    }
  }

  look() {
    this.begin(cacheTime());
  }

  private begin(started: CacheTime) {
    if (!this.authorized()) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.rest(), idleMs).unref();
    if (this.reading || (this.last && cacheAge(this.last.at) < currentMs))
      return;
    // Never offer an earlier comparison while a replacement is outstanding.
    this.last = undefined;
    const generation = this.generation;
    this.reading = this.ask(started)
      .catch(() => {
        this.stopThread();
        return null;
      })
      .then((state) => {
        this.reading = undefined;
        if (generation !== this.generation || !this.authorized()) return;
        const received = cacheTime();
        this.last =
          state && cacheAge(started, received) < patienceMs
            ? { state, at: started }
            : { state: null, at: received };
      });
  }

  current(): ProjectState | undefined {
    if (
      !this.last ||
      !this.authorized() ||
      cacheAge(this.last.at) >= patienceMs
    )
      return undefined;
    return this.last.state ?? undefined;
  }

  mark(): string {
    const state = this.current();
    return state ? JSON.stringify(state) : this.grant ? "unknown" : "";
  }

  async ready() {
    const started = cacheTime();
    if (this.retirement && this.grant && !this.closed) {
      // A mission change can invalidate a healthy worker just before this
      // read. Only its exit may advance the generation while we wait.
      const generation = this.generation;
      await Promise.all([this.retirement, this.reading]);
      if (
        this.stopping ||
        this.generation !== generation + 1 ||
        cacheAge(started) >= patienceMs
      )
        return;
    }
    this.begin(started);
    await this.reading;
  }

  close() {
    this.closed = true;
    this.grant = undefined;
    this.finishRetirement?.();
    this.rest();
  }

  private async ask(started: CacheTime) {
    comparisonRemaining(started);
    const thread = (this.thread ??= this.open());
    const remaining = comparisonRemaining(started);
    return new Promise<ProjectState | null>((resolve) => {
      const end = (state: ProjectState | null) => {
        clearTimeout(timer);
        this.cancelRead = undefined;
        thread.off("message", told).off("exit", lost);
        resolve(state);
      };
      const told = (message: unknown) => {
        if (
          message &&
          typeof message === "object" &&
          "state" in message &&
          message.state &&
          typeof message.state === "object" &&
          "revision" in message.state &&
          typeof message.state.revision === "string" &&
          /^(?:UNVERSIONED|[a-f0-9]{40}|[a-f0-9]{64})$/.test(message.state.revision) &&
          "fingerprint" in message.state &&
          typeof message.state.fingerprint === "string" &&
          /^[a-f0-9]{64}$/.test(message.state.fingerprint)
        )
          return end({
            revision: message.state.revision,
            fingerprint: message.state.fingerprint,
          });
        end(null);
      };
      const lost = () => end(null);
      const timer = setTimeout(() => {
        this.stopThread();
        end(null);
      }, remaining).unref();
      this.cancelRead = lost;
      thread.once("message", told).once("exit", lost);
      try {
        comparisonRemaining(started);
        thread.postMessage(started);
      } catch {
        this.stopThread();
        end(null);
      }
    });
  }

  private open() {
    const address = new URL("../discovery/project-worker.js", import.meta.url);
    this.pin = rawHash();
    const thread = new Worker(address, {
      workerData: { root: this.root, pin: this.pin, ...this.grant },
      execArgv: [],
      // Git needs the same ignore configuration as the CLI. Never inherit
      // provider credentials, debugging flags or the full process environment.
      env: {
        PATH: "/usr/bin:/bin",
        HOME: homedir(),
        XDG_CONFIG_HOME: dirname(homes().config),
      },
    });
    thread
      .on("error", () => this.stopThread())
      .on("exit", () => {
        this.thread = undefined;
        this.stopping = false;
        this.retirement = undefined;
        this.last = undefined;
        this.generation++;
      })
      .unref();
    return thread;
  }

  private stopThread() {
    if (!this.thread || this.stopping) return;
    this.stopping = true;
    this.last = undefined;
    this.generation++;
    void this.thread.terminate().catch(() => {
      // A failed termination cannot release the slot.
    });
  }

  private rest() {
    clearTimeout(this.idle);
    this.generation++;
    this.last = undefined;
    this.cancelRead?.();
    const thread = this.thread;
    if (thread && !this.stopping && !this.closed) {
      // Share one exit listener. A timeout releases waiting readers, never
      // the worker slot. A failed comparison does not take this path.
      this.retirement = new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          thread.off("exit", finish);
          this.finishRetirement = undefined;
          resolve();
        };
        const timer = setTimeout(finish, patienceMs).unref();
        this.finishRetirement = finish;
        thread.once("exit", finish);
      });
    }
    this.stopThread();
  }
}
