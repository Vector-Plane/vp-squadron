import { randomBytes, randomUUID } from "node:crypto";
import type { homes } from "../../config/local.js";
import {
  chatConfig,
  chats,
  chatClients,
  chatWork,
  guided,
  maxChatText,
  outOfTime,
  type ChatChange,
  type ChatClient,
  type ChatTools,
} from "../../domain/chat.js";
import type { AgentTask, RunRequest } from "../../domain/execution.js";
import type { Data } from "../../domain/record.js";
import { audit, SourceDenied } from "../../governance/index.js";
import { contextRecord, lessonsRecord } from "../../knowledge/context.js";
import { digest } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { authorize, gitReadGrant } from "./authorization.js";
import type { chatRequest } from "./chat.js";
import {
  buildCopy,
  copyOf,
  changedTools,
  moveTools,
  toolsState,
  toolsText,
} from "./chat-copy.js";
import { ProjectRuns } from "./mission.js";
import { blocked } from "./operator.js";
import { assemblePrompt } from "./prompt.js";
import { occupied } from "./repository.js";
import { Worktree } from "./workspace.js";

// Hands the task of a mission to an editor chat: a copy of the offered files,
// the tools of that one task and a key that the operator pastes in the chat.
// It starts no program and writes nothing in the project or in the settings of
// an editor. Only this run changes, never the task.

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;
type Lease = ReturnType<Journal["lease"]>;
export type Allowed = Exclude<ReturnType<typeof chatRequest>, string>;
export interface Work {
  request: RunRequest;
  task: AgentTask;
  fingerprint: string;
  runs: Data[];
  sameRules: boolean;
}
type FindWork = () => Work | { refusal: string; next?: string };

// The whole text of the task for the chat, and what it was made from.
export function assembled(
  runs: ProjectRuns,
  { request, task }: Work,
  by: Allowed,
) {
  const { limits } = by;
  const start = runs.start(request, limits.protect);
  if ("refusal" in start) return String(start.refusal);
  const { baseRevision: base } = request;
  const context = runs.context(task, base, start.diffs, request.mission)!;
  const lessons = runs.lessons(
    ...([
      limits,
      context,
      base,
      start.diffs,
      request.lessons,
      request.mission,
    ] as const),
  );
  const input = assemblePrompt(
    ...([limits, by.text!, context, lessons?.sent] as const),
  );
  return { start, context, lessons, input };
}
type Reads = Exclude<ReturnType<typeof assembled>, string>;

const maxCopies = 3;
const keyWarning =
  "This makes the key in use invalid. A chat that has it can no longer return its work. Close the window of that chat first";

// What one command would do now. Nothing is written to find out.
interface Plan extends Work {
  authorizeSource: () => void;
  allowed: Allowed;
  client: ChatClient;
  run: string;
  // The open hand-over that this command continues.
  open: Data | null;
  tools: ChatTools;
  text: string;
  reads: Reads;
}
type Refused = ReturnType<typeof blocked>;
const isRefused = (value: object): value is Refused => "status" in value;

class Handover {
  readonly #runs: ProjectRuns;
  constructor(
    private readonly db: Journal,
    home: Homes,
    private readonly find: FindWork,
    private readonly wanted: string | undefined,
  ) {
    this.#runs = new ProjectRuns(db, home);
  }
  #copies(attemptRuns: Data[]) {
    return attemptRuns
      .map(({ run }) => String(run))
      .filter((run) => Worktree.leftover(this.#runs.directory(run)));
  }
  #client(allowed: ChatClient[]) {
    const { wanted } = this;
    const choices = { clients: allowed };
    if (wanted === undefined)
      return allowed.length === 1
        ? allowed[0]!
        : blocked("CHAT_CLIENT_REQUIRED", choices);
    if (!chatClients.includes(wanted as ChatClient))
      return blocked("UNKNOWN_CHAT_CLIENT", choices);
    return allowed.includes(wanted as ChatClient)
      ? (wanted as ChatClient)
      : blocked("CHAT_CLIENT_NOT_IN_OPT_IN", choices);
  }
  plan(): Plan | Refused {
    try {
      return this.#plan();
    } catch (error) {
      if (error instanceof SourceDenied) return blocked("POLICY_DENY");
      throw error;
    }
  }
  #plan(): Plan | Refused {
    const { db } = this;
    const work = this.find();
    if ("refusal" in work)
      return blocked(work.refusal, work.next ? { next: work.next } : {});
    const { request, task, runs } = work;
    if (!request.mission) return blocked("POLICY_DENY");
    const { authorize: authorizeSource } = gitReadGrant(db, request.mission);
    const allowed = this.#runs.chat(task, request.mission);
    if (typeof allowed === "string") return blocked(allowed);
    const [refusal] = allowed.blockers;
    if (refusal) return blocked(refusal, { blockers: allowed.blockers });
    if (!work.sameRules) return blocked("LOCK_CHANGED");
    const client = this.#client(allowed.chat.clients);
    if (typeof client === "object") return client;
    const last = runs.at(-1);
    const open = last?.status === "RESERVED" ? last : null;
    if (open && outOfTime(open))
      return blocked("CHAT_RUN_EXPIRED", {
        run: open.run,
        next: `agents release --id ${open.run} --execute`,
      });
    const base = request.baseRevision;
    if (!open) {
      if (this.#runs.head(request.mission) !== base)
        return blocked("BASE_REVISION_CHANGED");
      const copies = this.#copies(runs);
      if (copies.length >= maxCopies)
        return blocked("COPIES_TO_CLEAN", { copies });
    }
    if (occupied(db.root, base, chatConfig[client], authorizeSource))
      return blocked("MCP_CONFIG_EXISTS", { path: chatConfig[client] });
    const turn = runs.length + 1;
    // The same name in the preview and in the hand-over that follows it.
    const run = open
      ? String(open.run)
      : "chat-" + digest(request.attemptId + "/chat/" + turn).slice(0, 24);
    const text = toolsText(db.root, run);
    const tools = { client, path: chatConfig[client], digest: digest(text) };
    const reads = assembled(this.#runs, work, allowed);
    if (typeof reads === "string") return blocked(reads);
    if (reads.input.length > maxChatText) return blocked("CHAT_TEXT_TOO_LONG");
    // A lesson can have changed. The chat may have read the earlier text.
    if (open && digest(reads.input) !== open.inputDigest)
      return blocked("CHAT_TEXT_CHANGED", {
        run,
        next: `agents release --id ${run} --execute`,
      });
    authorizeSource();
    const next = {
      ...work,
      allowed,
      client,
      run,
      open,
      tools,
      text,
      reads,
      authorizeSource,
    };
    return this.#conflict(next) ?? next;
  }
  // A file that the chat changed, or that is in the way, stops the command
  // before anything is written, so the key in use stays valid.
  #conflict({ open, run, tools }: Plan): Refused | null {
    if (!open) return null;
    const directory = this.#runs.directory(run);
    const copy = copyOf(directory);
    const release = `agents release --id ${run} --execute`;
    const change = open.change as ChatChange | null;
    const known = change
      ? [change.from, change.to].filter((t) => t !== null)
      : [open.tools as ChatTools];
    const started = !!open.tools || !!change?.from;
    if (Worktree.foreign(directory) || (started && !Worktree.copied(directory)))
      return blocked("CHAT_COPY_MISSING", { run, next: release });
    // Another Node or another place of Squadron. Only a new copy can name it.
    if (change && change.to.digest !== tools.digest)
      return blocked("CHAT_TOOLS_OUTDATED", { run, next: release });
    const changed = changedTools(copy, known);
    if (changed) return blocked("MCP_CONFIG_CHANGED", { run, path: changed });
    return known.some(({ path }) => path === tools.path) ||
      toolsState(copy, tools) === "ABSENT"
      ? null
      : blocked("MCP_CONFIG_EXISTS", { run, path: tools.path });
  }
  view({ client, run, open, tools, text, allowed, task }: Plan) {
    const { name, by } = chats[client];
    return {
      ...{ run, task: task.id, client, name, by, ...guided },
      folder: copyOf(this.#runs.directory(run)),
      file: { path: tools.path, content: text },
      minutes: open ? null : allowed.chat.maxMinutes,
      expiresAt: open?.expiresAt ?? null,
      ...(open ? { warning: keyWarning } : {}),
      others:
        "Open this folder only in the chat that you chose. Squadron cannot stop another chat from reading it",
      undo: `agents release --id ${run} --execute, then agents clean --id ${run}`,
    };
  }
  // Re-read both the private consent and the project opt-in after any
  // contention. A still valid Git permission does not imply chat consent.
  #admit(plan: Plan) {
    plan.authorizeSource();
    try {
      const current = this.#runs.chat(plan.task, plan.request.mission);
      if (
        typeof current !== "string" &&
        !current.blockers.length &&
        current.limits.digest === plan.allowed.limits.digest &&
        current.text === plan.allowed.text
      )
        return;
    } catch {
      // A missing or unverifiable consent cannot authorize a transition.
    }
    throw new SourceDenied("Chat authorization unavailable");
  }
  // Recorded before anything is created. A crash at any later point leaves a run
  // that this command, agents release and agents clean can find.
  async #reserve(plan: Plan, lease: Lease) {
    const { db } = this;
    const { request, task, allowed, fingerprint, run, tools, runs } = plan;
    const { limits, chat } = allowed;
    const { start, context, lessons, input } = plan.reads;
    const { baseRevision: base, attemptId, mission } = request;
    const change: ChatChange = { from: null, to: tools };
    await this.#runs.ledger.reserve(
      run,
      () => {
        this.#admit(plan);
        const decision = authorize(db, "chat", limits);
        return {
          with: [audit(db, decision)],
          spec: {
            ...{ agent: "chat", execution: guided.execution, reason: chatWork },
            ...{ mission, task: task.id, attemptId, handover: runs.length + 1 },
            ...{ baseRevision: base, fingerprint, optInDigest: limits.digest },
            paths: task.agent.paths,
            promptDigest: digest(allowed.text!),
            // Of the whole text that the chat reads. The text is not kept.
            inputDigest: digest(input),
            context: {
              ...contextRecord(context, base),
              ...(lessons ? { lessons: lessonsRecord(lessons) } : {}),
            },
            ...(start.tree
              ? { inputs: request.inputs, startTree: start.tree }
              : {}),
            expiresAt: new Date(
              Date.now() + chat.maxMinutes * 60_000,
            ).toISOString(),
            ...{ tools: null, change, keyDigest: null },
            containment: { spend: "NONE" },
            ...{ reservedMicroUsd: 0, costMicroUsd: null },
            costBasis: guided.costBasis,
            ...{ action: "agent.chat", decision: decision.id, elapsedMs: 0 },
            status: "RESERVED",
          },
        };
      },
      lease,
    );
  }
  // Ends a recorded change. Each file is absent or exactly as recorded, so it
  // does not matter where an earlier command stopped.
  #finish({ run, text, request, authorizeSource }: Plan): Refused | null {
    const spec = this.#runs.ledger.find(run)!;
    if (spec.mission !== request.mission) return blocked("RUN_CLOSED", { run });
    authorizeSource();
    const change = spec.change as ChatChange;
    const directory = this.#runs.directory(run);
    if (!change.from && !Worktree.copied(directory)) {
      const request = { inputs: spec.inputs ?? [] };
      const accepted = this.#runs.accepted(request);
      if (typeof accepted === "string") return blocked(accepted, { run });
      buildCopy(
        { root: this.db.root, directory, base: spec.baseRevision },
        accepted.map(({ bytes }) => bytes),
        spec.context.files.map(({ path }: Data) => String(path)),
        change.to,
        text,
        authorizeSource,
      );
      return null;
    }
    const path = moveTools(directory, change, text);
    return path === null ? null : blocked("MCP_CONFIG_CHANGED", { run, path });
  }
  #update(plan: Plan, action: string, change: Data, lease: Lease) {
    return this.#runs.ledger.update(
      plan.run,
      action,
      () => {
        // Consent may have been held by a different project while we waited.
        this.#admit(plan);
        return change;
      },
      lease,
    );
  }
  async execute(plan: Plan, lease: Lease) {
    try {
      return await this.#issue(plan, lease);
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      if (!this.#runs.ledger.find(plan.run)) return blocked("POLICY_DENY");
      return blocked("CHAT_HANDOVER_INTERRUPTED", {
        run: plan.run,
        next: "Review the existing reservation and current access before releasing this run",
      });
    }
  }
  async #issue(plan: Plan, lease: Lease) {
    const { run, tools } = plan;
    plan.authorizeSource();
    if (!plan.open) {
      await this.#reserve(plan, lease);
    } else {
      let from = plan.open.tools as ChatTools;
      const pending = plan.open.change as ChatChange | null;
      if (pending) {
        const refused = this.#finish(plan);
        if (refused) return refused;
        from = pending.to;
      }
      // The key in use ends here, before the first file changes.
      const change: ChatChange = { from, to: tools };
      plan.authorizeSource();
      await this.#update(
        plan,
        "AGENT_RUN_CHANGING",
        { tools: null, change, keyDigest: null },
        lease,
      );
    }
    this.db.heartbeat(lease);
    const refused = this.#finish(plan);
    if (refused) return refused;
    const key = randomBytes(16).toString("hex");
    plan.authorizeSource();
    await this.#update(
      plan,
      "AGENT_RUN_HANDED_OVER",
      { tools, change: null, keyDigest: digest(key) },
      lease,
    );
    // This fact is already durable. Never return the key on an unconfirmed
    // grant, or suggest that the reservation was rolled back.
    try {
      this.#admit(plan);
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      return blocked("CHAT_KEY_WITHHELD", {
        run,
        recorded: "AGENT_RUN_HANDED_OVER",
        next: "Review the recorded hand-over and current access before releasing this run",
      });
    }
    const { expiresAt } = this.#runs.ledger.find(run)!;
    return {
      ...{ version: 1, status: "HANDED_OVER" },
      ...this.view({ ...plan, open: null }),
      expiresAt,
      // Shown once. Only its digest is kept.
      paste: `Call task_take with key ${key}, do the task in this folder, then call task_return with the same key.`,
      next: "Open the folder in a new window, trust it, allow the squadron tools and paste the sentence in that chat",
    };
  }
}

export async function handOver(
  db: Journal,
  home: Homes,
  find: FindWork,
  { client, execute }: { client?: string; execute: boolean },
) {
  const handover = new Handover(db, home, find, client);
  if (!execute) {
    const plan = handover.plan();
    if (isRefused(plan)) return plan;
    try {
      plan.authorizeSource();
    } catch (error) {
      if (error instanceof SourceDenied) return blocked("POLICY_DENY");
      throw error;
    }
    return {
      ...{ version: 1, status: "PREVIEW", ...handover.view(plan) },
      // Exactly what the chat gets from task_take, besides the folder and
      // the time. It names files of the project.
      text: plan.reads.input,
    };
  }
  let lease: Lease;
  try {
    lease = db.lease(randomUUID(), 30_000);
  } catch (error) {
    if (Number(db.writerStatus()?.expires) > Date.now())
      return blocked("JOURNAL_BUSY");
    throw error;
  }
  try {
    db.refreshIfStale();
    // Decided under the lease, so two commands never prepare the same task.
    const plan = handover.plan();
    return isRefused(plan) ? plan : await handover.execute(plan, lease);
  } finally {
    db.release(lease);
  }
}
