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
  chatProvider,
  guided,
  outOfTime,
  unchanged,
  type ChatTools,
} from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";
import { decide, sharePolicy, SourceDenied } from "../../governance/index.js";
import type { ToolAnswer, ToolServer } from "../../interoperability/mcp.js";
import { digest } from "../../policies/files.js";
import { Journal } from "../../storage/journal.js";
import { gitReadGrant, permission } from "./authorization.js";
import { copyOf } from "./chat-copy.js";
import { readCopy, type Fix, type Returned } from "./chat-return.js";
import { escaped } from "./execution.js";
import { assembled, type Allowed, type Work } from "./handover.js";
import { ProjectRuns } from "./mission.js";
import { optIn } from "./opt-in.js";
import { GitLimit } from "./repository.js";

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
  RECEIPT_UNAVAILABLE:
    "A return may already be recorded. Ask the owner to check the journal and access before trying again.",
  KEY_NOT_ACCEPTED:
    "This key does not open a task here. Ask the person for the current sentence.",
  CHAT_RUN_EXPIRED:
    "The time to start is over. Finished work can still be returned with task_return.",
  JOURNAL_BUSY: "Squadron is busy. Call again in a moment with the same key.",
  JOURNAL_UNCERTAIN:
    "The journal lease could not be confirmed. Ask the owner to check the recorded result before trying again.",
  COPY_OUTPUT_LIMIT:
    "Git returned too much data to inspect the folder. Ask the owner to review the project size.",
  COPY_TOO_SLOW:
    "Reading the folder took too long. Remove unnecessary large files or call again with the same key when the computer is less busy.",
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

// The file precedes its journal receipt. An orphan is never a receipt.
function keep(
  directory: string,
  diff: Buffer,
  db: Journal,
  recheck: () => void,
  fence: () => void,
) {
  const file = join(directory, "changes.diff");
  const draft = file + "." + randomUUID() + ".new";
  const fd = openSync(draft, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, diff);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    recheck();
    // Prevent a competing writer from taking the lease during publication.
    db.transaction(() => {
      fence();
      renameSync(draft, file);
    });
    const folder = openSync(directory, "r");
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  } finally {
    rmSync(draft, { force: true });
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
      const code =
        error instanceof Refusal
          ? error.message
          : error instanceof SourceDenied
            ? "POLICY_DENY"
            : "UNAVAILABLE";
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
    const allowed = runs.chat(work.task, work.request.mission);
    if (typeof allowed === "string") return refuse(allowed);
    if (allowed.limits.digest !== spec.optInDigest)
      return refuse("LOCK_CHANGED");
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
    // A known receipt needs no writer. Recheck under the lease below if a
    // concurrent return was still in flight when we opened this snapshot.
    const view = new Journal(this.root, false, true);
    try {
      const runs = new ProjectRuns(view, this.home);
      const spec = this.#holder(runs, key);
      if (typeof spec.returnedLate === "boolean")
        return this.#again(runs, spec);
      if (spec.status !== "RESERVED") return refuse("RUN_CLOSED");
    } finally {
      view.close();
    }
    const db = new Journal(this.root);
    try {
      const runs = new ProjectRuns(db, this.home);
      // The return may have settled while the writer was opening.
      const spec = this.#holder(runs, key);
      if (typeof spec.returnedLate === "boolean")
        return this.#again(runs, spec);
      if (spec.status !== "RESERVED") return refuse("RUN_CLOSED");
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
    if (typeof spec.returnedLate === "boolean") return this.#again(runs, spec);
    if (spec.status !== "RESERVED") return refuse("RUN_CLOSED");
    const { task, allowed, request } = this.#admitted(db, runs, spec);
    const { authorize } = gitReadGrant(db, request.mission);
    // The time counts from the call, not from the end of the reading.
    const returnedLate = outOfTime(spec);
    const accepted = runs.accepted({ inputs: spec.inputs ?? [] });
    if (typeof accepted === "string") return refuse(accepted);
    const directory = runs.directory(this.run);
    const renew = () => {
      try {
        db.heartbeat(lease, leaseMs);
      } catch (error) {
        if (
          error instanceof Error &&
          "errcode" in error &&
          [5, 6].includes(Number(error.errcode) & 0xff)
        )
          refuse("JOURNAL_BUSY");
        refuse("JOURNAL_UNCERTAIN");
      }
    };
    const fence = () => {
      authorize();
      renew();
    };
    const recheck = () => {
      const current = this.#holder(runs, key);
      if (current.status !== "RESERVED" || current.attemptId !== spec.attemptId)
        refuse("RUN_CLOSED");
      this.#admitted(db, runs, current);
      fence();
    };
    let seen: Returned;
    try {
      seen = readCopy({
        authorize,
        ...{ root: this.root, directory, base: spec.baseRevision },
        accepted: accepted.map(({ bytes }) => bytes),
        selected: spec.context.files.map(({ path }: Data) => String(path)),
        allowed: task.agent.paths,
        protect: allowed.limits.protect,
        tools: spec.tools as ChatTools,
        beat: renew,
      });
    } catch (error) {
      if (error instanceof Refusal || error instanceof SourceDenied)
        throw error;
      if (error instanceof GitLimit)
        return refuse(
          error.limit === "TIME" ? "COPY_TOO_SLOW" : "COPY_OUTPUT_LIMIT",
        );
      // The chat can still be writing. Nothing is recorded.
      return refuse("COPY_UNREADABLE");
    }
    authorize();
    const { fixes, changes, diff, clientFiles } = seen;
    const projectChanged = this.mission.projectMoved(db, spec.mission);
    recheck();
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
    // RunLedger invokes this under the operator lock, before journal commit.
    const others = () => {
      recheck();
      if (diff) {
        keep(directory, diff, db, recheck, fence);
        recheck();
      }
      return [];
    };
    await runs.ledger.conclude(this.run, result, { lease, others });
    const recorded = this.#holder(runs, key);
    this.#receipt(runs, recorded);
    return this.#answer(recorded);
  }
  // A recorded receipt may outlive task admission. Reading its paths still
  // requires current authority even when the caller knows the original key.
  #receipt(runs: ProjectRuns, spec: Data) {
    const { mission, optInDigest } = spec;
    const { db, consent } = runs;
    try {
      if (
        typeof spec.returnedLate !== "boolean" ||
        !(
          spec.status === "REVIEW_REQUIRED" ||
          (spec.returnedLate &&
            (spec.status === "REJECTED" ||
              (spec.status === "FAILED" && spec.reason === unchanged)))
        ) ||
        typeof mission !== "string" ||
        !mission ||
        typeof optInDigest !== "string" ||
        !optInDigest
      )
        return refuse("RECEIPT_UNAVAILABLE");
      const { binding, authorize } = gitReadGrant(db, mission);
      const permitted = () => {
        const grant = decide(db, "mission.inspect", mission, { mission });
        return (
          grant.decision === "ALLOW" &&
          grant.project === binding.project &&
          grant.policyHash === binding.policyHash &&
          decide(db, "mcp.read", "agent-run/" + chatProvider).decision ===
            "ALLOW"
        );
      };
      if (!sharePolicy(db, permitted) || consent.problem(db, optInDigest))
        return refuse("RECEIPT_UNAVAILABLE");
      // optIn checks the repository index. Use this receipt's grant at the
      // subprocess boundary as well as before disclosing the stored names.
      const limits = optIn(db.root, authorize);
      authorize();
      if (
        typeof limits === "string" ||
        !limits.chat ||
        limits.digest !== optInDigest ||
        !sharePolicy(
          db,
          () =>
            permitted() &&
            !permission(db, limits, consent, chatProvider).some(
              ([deny]) => deny,
            ),
        )
      )
        refuse("RECEIPT_UNAVAILABLE");
      authorize();
    } catch {
      return refuse("RECEIPT_UNAVAILABLE");
    }
  }
  #again(runs: ProjectRuns, spec: Data) {
    this.#receipt(runs, spec);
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
