import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { homes } from "../../config/local.js";
import {
  chatConfig,
  guided,
  outOfTime,
  unchanged,
  type ChatTools,
} from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";
import type { ToolAnswer, ToolServer } from "../../interoperability/mcp.js";
import { digest } from "../../policies/files.js";
import { Journal } from "../../storage/journal.js";
import { copyOf } from "./chat-copy.js";
import { readCopy, type Fix, type Returned } from "./chat-return.js";
import { escaped } from "./execution.js";
import { assembled, type Allowed, type Work } from "./handover.js";
import { ProjectRuns } from "./mission.js";

// The two tools that an editor chat gets for one hand-over. They read the task
// and record the returned work. Nothing here reserves, releases, accepts,
// resumes or applies.

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;
type Lease = ReturnType<Journal["lease"]>;
interface Mission {
  find(db: Journal, mission: string): Work | { refusal: string };
  projectMoved(db: Journal, mission: string): boolean;
}

const inputSchema = {
  type: "object",
  properties: {
    key: {
      type: "string",
      maxLength: 80,
      description: "The key in the sentence that you were given.",
    },
  },
  required: ["key"],
  additionalProperties: false,
};
const leaseMs = 30_000;
// Another command can hold the journal for a moment. The shortest limit of a
// client for one call is 60 seconds.
const patienceMs = 15_000;
// A client can cut a longer answer.
const maxShown = 5;
const maxName = 60;

class Refusal extends Error {}
const refuse = (code: string): never => {
  throw new Refusal(code);
};

const said: Record<string, string> = {
  NEEDS_FIX:
    "Nothing was lost. Correct what is listed inside this folder, then call task_return again with the same key.",
  NOTHING_CHANGED:
    "No file in this folder changed yet, so nothing was handed over. Do the task in this folder and call task_return again with the same key.",
  REVIEW_REQUIRED:
    "Handed over. The person will review it. There is nothing else to do.",
  REJECTED: "The time is over and the folder has problems. Tell the person.",
  [unchanged]: "The time is over and nothing changed. Tell the person.",
};
const refusals: Record<string, string> = {
  KEY_NOT_ACCEPTED:
    "This key does not open a task here. Ask the person for the current sentence.",
  CHAT_RUN_EXPIRED:
    "The time to start is over. Finished work can still be returned with task_return.",
  JOURNAL_BUSY: "Squadron is busy. Call again in a moment with the same key.",
  COPY_UNREADABLE:
    "The folder cannot be read now. Stop what is still writing in it and call again with the same key.",
};
const elsewhere =
  " The original project changed. Do not work there and do not undo it: tell the person.";
const hidden =
  " A file whose name starts with a dot cannot be handed over. Remove it if the task does not need it.";

const short = (name: string) => name.slice(0, maxName);
function listed(fixes: Fix[]) {
  let left = maxShown;
  return fixes.map(({ code, names = [], more = 0 }) => {
    const some = names.slice(0, left).map(short);
    left -= some.length;
    const rest = names.length - some.length + more;
    return {
      code,
      ...(some.length ? { names: some } : {}),
      ...(rest ? { more: rest } : {}),
    };
  });
}

// Complete or absent, also after a stop, and before the record that names it.
function keep(directory: string, diff: Buffer) {
  const file = join(directory, "changes.diff");
  const draft = file + ".new";
  rmSync(draft, { force: true });
  writeFileSync(draft, diff, { flag: "wx", mode: 0o600, flush: true });
  renameSync(draft, file);
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class ChatService implements ToolServer {
  // A chat can stay open for the whole time of its task.
  readonly maxRequests = 5000;
  readonly tools = [
    {
      name: "task_take",
      description:
        "Read the task that this key opens. Changes nothing and can be repeated.",
      inputSchema,
      annotations: { readOnlyHint: true },
    },
    {
      name: "task_return",
      description:
        "Check this folder and hand it over for review. Can be repeated.",
      inputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
  ];
  constructor(
    private readonly root: string,
    private readonly run: string,
    private readonly home: Homes,
    private readonly mission: Mission,
  ) {}
  // The list says nothing about the project. Each call checks everything.
  admit() {}
  async call(name: string, key: string, client: Data): Promise<ToolAnswer> {
    try {
      return {
        text:
          name === "task_take"
            ? this.#take(key)
            : JSON.stringify(await this.#return(key, client)),
      };
    } catch (error) {
      const code = error instanceof Refusal ? error.message : "UNAVAILABLE";
      const message =
        refusals[code] ?? "Tell the person this code. Do not try another way.";
      return {
        text: JSON.stringify({ status: "REFUSED", code, message }),
        isError: true,
      };
    }
  }
  // Says the same for another run, a wrong key and a key that was replaced.
  #holder(runs: ProjectRuns, key: string): Data {
    const spec = runs.ledger.find(this.run);
    return spec?.execution === guided.execution &&
      spec.run === this.run &&
      spec.keyDigest &&
      spec.keyDigest === digest(key)
      ? spec
      : refuse("KEY_NOT_ACCEPTED");
  }
  // Everything that agents chat checked, read again.
  #admitted(db: Journal, runs: ProjectRuns, spec: Data) {
    const work = this.mission.find(db, String(spec.mission));
    if ("refusal" in work) return refuse(work.refusal);
    const allowed = runs.chat(work.task);
    if (typeof allowed === "string") return refuse(allowed);
    const [refusal] = allowed.blockers;
    if (refusal) return refuse(refusal);
    // The ledger and the ordered handovers share this journal cut. An old
    // receipt can still be read, but only the current copy can do new work.
    if (
      work.request.mission !== spec.mission ||
      work.task.id !== spec.task ||
      work.request.attemptId !== spec.attemptId ||
      work.runs.at(-1) !== spec
    )
      return refuse("RUN_CLOSED");
    return { ...work, allowed };
  }
  #take(key: string) {
    const db = new Journal(this.root, false, true);
    try {
      const runs = new ProjectRuns(db, this.home);
      const spec = this.#holder(runs, key);
      if (spec.status !== "RESERVED") return refuse("RUN_CLOSED");
      const work = this.#admitted(db, runs, spec);
      if (outOfTime(spec)) return refuse("CHAT_RUN_EXPIRED");
      const text = this.#text(runs, spec, work);
      return [
        `Work only in this folder: ${copyOf(runs.directory(this.run))}`,
        `Return before ${spec.expiresAt}.`,
        `Do not run git init or install packages. The files .claude, .cursor, .vscode and ${chatConfig[(spec.tools as ChatTools).client]} in this folder belong to the editor and to this hand-over. Leave them as they are. When done, call task_return with the same key. If it answers NEEDS_FIX, correct what it lists and call it again.`,
        "",
        text,
      ].join("\n");
    } finally {
      db.close();
    }
  }
  // Exactly the text that the hand-over recorded, or none.
  #text(runs: ProjectRuns, spec: Data, work: Work & { allowed: Allowed }) {
    const reads = assembled(runs, work, work.allowed);
    if (typeof reads === "string") return refuse(reads);
    return digest(reads.input) === spec.inputDigest
      ? reads.input
      : refuse("CHAT_TEXT_CHANGED");
  }
  async #lease(db: Journal): Promise<Lease> {
    const from = performance.now();
    for (;;)
      try {
        return db.lease(randomUUID(), leaseMs);
      } catch (error) {
        if (!(Number(db.writerStatus()?.expires) > Date.now())) throw error;
        if (performance.now() - from >= patienceMs)
          return refuse("JOURNAL_BUSY");
        await wait(300);
      }
  }
  async #return(key: string, client: Data) {
    const db = new Journal(this.root);
    try {
      const runs = new ProjectRuns(db, this.home);
      // A wrong key never waits and never writes.
      this.#holder(runs, key);
      const lease = await this.#lease(db);
      try {
        db.refreshIfStale();
        return await this.#conclude(db, runs, key, client, lease);
      } finally {
        db.release(lease);
      }
    } finally {
      db.close();
    }
  }
  async #conclude(
    db: Journal,
    runs: ProjectRuns,
    key: string,
    client: Data,
    lease: Lease,
  ) {
    const spec = this.#holder(runs, key);
    if (typeof spec.returnedLate === "boolean") return this.#again(spec);
    if (spec.status !== "RESERVED") return refuse("RUN_CLOSED");
    const { task, allowed } = this.#admitted(db, runs, spec);
    // The time counts from the call, not from the end of the reading.
    const returnedLate = outOfTime(spec);
    const accepted = runs.accepted({ inputs: spec.inputs ?? [] });
    if (typeof accepted === "string") return refuse(accepted);
    const directory = runs.directory(this.run);
    let seen: Returned;
    try {
      seen = readCopy({
        ...{ root: this.root, directory, base: spec.baseRevision },
        accepted: accepted.map(({ bytes }) => bytes),
        selected: spec.context.files.map(({ path }: Data) => String(path)),
        allowed: task.agent.paths,
        protect: allowed.limits.protect,
        tools: spec.tools as ChatTools,
        beat: () => db.heartbeat(lease, leaseMs),
      });
    } catch {
      // The chat can still be writing. Nothing is recorded.
      return refuse("COPY_UNREADABLE");
    }
    const { fixes, changes, diff, clientFiles } = seen;
    const projectChanged = this.mission.projectMoved(db, spec.mission);
    if (!returnedLate && fixes.length)
      return {
        status: "NEEDS_FIX",
        reasons: listed(fixes),
        message:
          said.NEEDS_FIX +
          (fixes.some(({ code }) => code === "HIDDEN_NAME") ? hidden : ""),
      };
    if (!returnedLate && !diff)
      return {
        status: "NOTHING_CHANGED",
        message: said.NOTHING_CHANGED + (projectChanged ? elsewhere : ""),
      };
    const [status, reason] = diff
      ? ["REVIEW_REQUIRED", "UNREVIEWED_CHANGE"]
      : fixes.length
        ? ["REJECTED", fixes[0]!.code]
        : ["FAILED", unchanged];
    const result = {
      ...{ status, reason, returnedLate, projectChanged, clientFiles },
      ...{ costBasis: guided.costBasis, costMicroUsd: null },
      violations: fixes.map(({ code }) => code),
      changedPaths: diff ? changes.map(({ path }) => path) : null,
      filesChanged: changes.length,
      filesDigest: digest(JSON.stringify(changes)),
      diffDigest: diff && digest(diff),
      diffBytes: diff?.length ?? null,
      declaredClient: {
        name: escaped(String(client.name ?? "")).slice(0, maxName),
        version: escaped(String(client.version ?? "")).slice(0, maxName),
        proof: "UNVERIFIED",
      },
    };
    if (diff) keep(directory, diff);
    const others = () => [];
    await runs.ledger.conclude(this.run, result, { lease, others });
    return this.#answer(result);
  }
  // The key ended with the first result, so this only repeats it.
  #again(spec: Data) {
    const { status: result, ...answer } = this.#answer(spec);
    return { status: "ALREADY_RETURNED", result, ...answer };
  }
  #answer({ status, reason, changedPaths }: Data) {
    const files: string[] = changedPaths ?? [];
    return {
      status: String(status),
      ...(files.length
        ? {
            changed: files.length,
            files: files.slice(0, maxShown).map((path) => short(escaped(path))),
          }
        : { reason: String(reason) }),
      message: said[reason === unchanged ? unchanged : status] ?? "",
    };
  }
}
