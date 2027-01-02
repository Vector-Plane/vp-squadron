import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readiness, requestPath } from "../../assurance/history.js";
import type { homes } from "../../config/local.js";
import { isChatTask, maxChatText } from "../../domain/chat.js";
import {
  reachOf,
  withoutText,
  type AgentSupport,
  type AgentSupervision,
  type AgentTask,
  type AgentTasks,
  type PreparedRun,
  type RunBook,
  type RunIntent,
  type RunRequest,
  type RunResult,
} from "../../domain/execution.js";
import type { Change, Lease } from "../../domain/journal.js";
import type { AgentView } from "../../distillation/agent.js";
import { storable, type Data } from "../../domain/record.js";
import {
  contextRecord,
  lessonsRecord,
  renderContext,
  selectContext,
  type Selection,
  type Sources,
} from "../../knowledge/context.js";
import { sharePolicy, SourceDenied } from "../../governance/index.js";
import { check, digest, safe } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { Authorization, gitReadGrant, permission, promptSize } from "./authorization.js";
import { chatOffer, chatRequest } from "./chat.js";
import { Consent } from "./consent.js";
import { execute, prepare } from "./execution.js";
import { runDirectory } from "./index.js";
import { active, RunLedger } from "./ledger.js";
import { lessonsFor, type LessonOffer } from "./lessons.js";
import { optIn, type OptIn } from "./opt-in.js";
import { programs, type AgentProgram } from "./programs.js";
import { assemblePrompt } from "./prompt.js";
import { started } from "./sandbox.js";
import {
  settled,
  summaryDenied,
  summaryOffer,
  wholeSummary,
} from "./summary.js";
import { composed, sourcesOf } from "./sources.js";
import { committedBy, exceeded } from "./usage.js";
import { Worktree } from "./workspace.js";

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;

// Resolves one task and provider against the opt-in, the consent and the ledger
// of this project. The same rules as agents run.
export class ProjectRuns {
  readonly consent: Consent;
  readonly ledger: RunLedger;
  constructor(
    readonly db: Journal,
    private readonly home: Homes,
  ) {
    this.consent = new Consent(home.config, db.root);
    this.ledger = new RunLedger(db, db.root, this.consent);
  }
  directory(run: string) {
    return runDirectory(this.home.data, this.db.root, run);
  }
  // What every task of one reading shares, because each fact starts Git. Null
  // outside a reading, so a start always reads the facts again.
  #facts: Map<string, unknown> | null = null;
  reading<T>(read: () => T): T {
    if (this.#facts) return read();
    this.#facts = new Map();
    try {
      return sharePolicy(this.db, read);
    } finally {
      this.#facts = null;
    }
  }
  #once<T>(name: string, read: () => T): T {
    if (!this.#facts) return read();
    if (!this.#facts.has(name)) this.#facts.set(name, read());
    return this.#facts.get(name) as T;
  }
  private probe<T>(
    name: string,
    mission: string | undefined,
    read: (authorize: () => void) => T,
  ) {
    const { binding, authorize } = gitReadGrant(this.db, mission);
    const key = JSON.stringify([
      name,
      mission,
      binding.project,
      binding.policyHash,
    ]);
    const result = this.#once(key, () => read(authorize));
    authorize();
    return result;
  }
  limits(mission?: string) {
    try {
      return this.probe("limits", mission, (authorize) =>
        optIn(this.db.root, authorize),
      );
    } catch (error) {
      if (error instanceof SourceDenied) return "POLICY_DENY";
      throw error;
    }
  }
  head(mission?: string) {
    return this.probe("head", mission, (authorize) =>
      Worktree.inspect(this.db.root, authorize),
    );
  }
  resolve(
    { agent }: AgentTask,
    provider: string,
    { run, mission }: Pick<RunRequest, "run" | "mission">,
  ) {
    const { db, consent, ledger } = this;
    const program = Object.hasOwn(programs, provider)
      ? programs[provider as AgentProgram["id"]]
      : null;
    if (!program) return "UNKNOWN_AGENT";
    const limits = this.limits(mission);
    if (typeof limits === "string") return limits;
    const choice = limits.agents[program.id];
    if (!choice) return "AGENT_NOT_IN_OPT_IN";
    const authorization = new Authorization(
      db,
      limits,
      consent,
      ledger,
      mission,
    );
    const { blockers, launch, text, plan } = authorization.plan({
      ...{ root: db.root, run, directory: this.directory(run) },
      ...{ program, choice },
      options: {
        file: agent.prompt,
        path: agent.paths.join(","),
        budget: String(agent.budgetUsd),
      },
    });
    if (summaryDenied(db, limits, mission)) blockers.push("SUMMARY_DENIED");
    const wallMs = Math.min(plan.wallMs, agent.wallMs);
    return {
      ...{ program, limits, choice, authorization, blockers, launch, text },
      plan: { ...plan, wallMs },
    };
  }
  chat(task: AgentTask, mission?: string) {
    const limits = this.limits(mission);
    return typeof limits === "string"
      ? limits
      : chatRequest(this.db, limits, this.consent, task);
  }
  // The exact accepted bytes, or the reason to refuse.
  accepted({ inputs }: Pick<RunRequest, "inputs">) {
    const accepted: { run: string; bytes: Buffer }[] = [];
    for (const { run, diffDigest } of inputs) {
      const diff = this.diff(run, diffDigest);
      if (!diff) return "INPUT_DIFF_UNAVAILABLE_OR_CHANGED:" + run;
      accepted.push({ run, bytes: diff.bytes });
    }
    return accepted;
  }
  // Read once and kept for the whole run, so a later change of a file has no
  // effect. Refused before anything is reserved.
  start(request: RunRequest, protect: string[]) {
    const accepted = this.accepted(request);
    if (typeof accepted === "string") return { refusal: accepted };
    if (!accepted.length) return { diffs: [] };
    try {
      const { db, home } = this;
      const start = composed(
        db.root,
        home.data,
        request.baseRevision,
        accepted,
        protect,
        gitReadGrant(db, request.mission).authorize,
      );
      return "refusal" in start
        ? start
        : { diffs: accepted.map((a) => a.bytes), tree: start.tree };
    } catch {
      return { refusal: "INPUT_UNAVAILABLE" };
    }
  }
  diff(run: string, diffDigest: string) {
    const directory = this.directory(run);
    const file = join(directory, "changes.diff");
    try {
      const bytes = readFileSync(safe(directory, file));
      return digest(bytes) === diffDigest ? { file, bytes } : null;
    } catch {
      return null;
    }
  }
  #sources?: { key: string; value: Sources };
  // Null when the task asked for every file.
  context(
    { agent, ...task }: AgentTask,
    base: string,
    diffs: Buffer[],
    mission: string,
  ) {
    if (reachOf({ agent, ...task }) === "commit") return null;
    return selectContext(this.sources(base, diffs, mission), {
      paths: [...agent.paths, ...task.writes],
      files: agent.files ?? [],
    });
  }
  private sources(base: string, diffs: Buffer[], mission: string) {
    const { db, home } = this;
    const { binding, authorize } = gitReadGrant(db, mission);
    const key = JSON.stringify([
      mission,
      binding.project,
      binding.policyHash,
      base,
      ...diffs.map((diff) => digest(diff)),
    ]);
    if (this.#sources?.key !== key)
      this.#sources = {
        key,
        value: sourcesOf(db.root, home.data, base, diffs, authorize),
      };
    authorize();
    return this.#sources.value;
  }
  // The mission holds the journal writer from its preparation to its end, so no
  // lesson can change between this answer and the reservation.
  lessons(
    limits: OptIn,
    context: Selection | null,
    base: string,
    diffs: Buffer[],
    reviewed: string[] | undefined,
    mission: string,
  ) {
    return lessonsFor(
      this.db,
      limits,
      () => this.sources(base, diffs, mission),
      {
        offered: context?.files.map((f) => f.path),
        reviewed,
      },
    );
  }
  summary(
    limits: OptIn,
    {
      task,
      mission,
      follows,
      reason,
    }: Pick<RunRequest, "task" | "mission" | "follows"> &
      Pick<Parameters<AgentTasks["plan"]>[2], "reason">,
  ) {
    const audience = { mission, task: task.id, follows, reason };
    return summaryOffer(this.db, limits, audience, () =>
      this.#once("summary " + mission, () => wholeSummary(this.db, mission)),
    );
  }
  // Every attempt and leg counts, with its reservation until its cost is known.
  exceeded({ mission, task, ceilings }: RunRequest, asked: number) {
    const entries = [...this.ledger.spending().entries.values()];
    const { taskMicroUsd, missionMicroUsd } = ceilings;
    const levels = [
      { level: "TASK", limit: taskMicroUsd, scope: { mission, task: task.id } },
      { level: "MISSION", limit: missionMicroUsd, scope: { mission } },
    ] as const;
    const stated = levels.flatMap(({ level, limit: limitMicroUsd, scope }) =>
      limitMicroUsd === null
        ? []
        : [
            {
              level,
              limitMicroUsd,
              committedMicroUsd: committedBy(entries, scope),
            },
          ],
    );
    return exceeded(stated, asked).at(0) ?? null;
  }
}

type Resolved = Exclude<ReturnType<ProjectRuns["resolve"]>, string>;
type Ready = Extract<Awaited<ReturnType<typeof prepare>>, { refusal: null }>;

const textOf = (summary: AgentView | null) =>
  summary && "text" in summary ? summary.text : "";

// Holds the prompt and the login. Neither ever reaches the journal.
class ReadyRun implements PreparedRun {
  readonly refusal = null;
  constructor(
    readonly intent: RunIntent,
    readonly resolved: Resolved,
    readonly login: Ready["login"],
    readonly context: Selection | null,
    readonly lessons: LessonOffer | null,
    readonly summary: AgentView | null,
    readonly accepted: Buffer[],
    readonly authorize: () => void,
  ) {}
}

// A legacy caller may still supply only an AbortSignal. Refuse before
// resolving a program, reading a login or opening an egress channel.
function requireSupervision(guard: AgentSupervision) {
  check(
    guard?.signal instanceof AbortSignal &&
      typeof guard.beforeSpawn === "function" &&
      typeof guard.checkOwner === "function",
    "Mission supervision required",
  );
  guard.checkOwner();
}

class RunnerTasks implements AgentTasks {
  constructor(private readonly runs: ProjectRuns) {}
  reading<T>(read: () => T) {
    return this.runs.reading(read);
  }
  plan(
    task: AgentTask,
    provider: string,
    start: Parameters<AgentTasks["plan"]>[2],
  ) {
    const { runs } = this;
    const { root } = runs.db;
    const resolved = isChatTask(task)
      ? runs.chat(task, start.mission)
      : runs.resolve(task, provider, {
          ...{ run: "planned-" + task.id, mission: start.mission },
        });
    if (typeof resolved === "string")
      return {
        ...{ blockers: [resolved], unmeasured: resolved },
        ceilingMicroUsd: 0,
      };
    const { text, limits } = resolved;
    const chat = "chat" in resolved ? resolved.chat : null;
    const plan = {
      blockers: resolved.blockers.map(String),
      ceilingMicroUsd: resolved.plan.ceilingMicroUsd,
      promptBytes: promptSize(root, task.agent.prompt),
    };
    const without = (unmeasured: string) => ({
      ...{ ...plan, unmeasured },
      ...(chat ? { chat: chatOffer(chat) } : {}),
      blockers: [...plan.blockers, unmeasured],
    });
    try {
      const head = runs.head(start.mission);
      const base = start.baseRevision ?? head;
      if (base !== head) plan.blockers.push("BASE_REVISION_CHANGED");
      const accepted = runs.accepted({ inputs: start.inputs ?? [] });
      if (typeof accepted === "string") return without(accepted);
      const diffs = accepted.map(({ bytes }) => bytes);
      const context = runs.context(task, base, diffs, start.mission);
      const reviewed = start.lessons;
      const lessons = runs.lessons(
        limits,
        context,
        base,
        diffs,
        reviewed,
        start.mission,
      );
      const summary = runs.summary(limits, { ...start, task });
      const input =
        text &&
        assemblePrompt(limits, text, context, lessons?.sent, textOf(summary));
      if (chat && input && input.length > maxChatText)
        plan.blockers.push("CHAT_TEXT_TOO_LONG");
      const shown = {
        ...plan,
        ...(chat ? { chat: chatOffer(chat, input) } : {}),
        ...(input ? { inputBytes: Buffer.byteLength(input) } : {}),
        ...(lessons ? { lessons } : {}),
        ...(summary ? { summary } : {}),
      };
      if (!context) return shown;
      const { files, omitted } = context;
      const bytes = Buffer.byteLength(renderContext(context));
      return { ...shown, offered: { files: files.length, bytes, omitted } };
    } catch (error) {
      return without(
        error instanceof SourceDenied ? "POLICY_DENY" : "CONTEXT_UNAVAILABLE",
      );
    }
  }
  optInDigest(mission?: string) {
    const limits = this.runs.limits(mission);
    return typeof limits === "string" ? null : limits.digest;
  }
  limitDigest() {
    const { limitMicroUsd, limit } = this.runs.consent.book();
    return digest(JSON.stringify([limitMicroUsd, limit.quotas]));
  }
  consented(mission?: string) {
    const { db, consent } = this.runs;
    const limits = this.runs.limits(mission);
    return typeof limits === "string" || consent.problem(db, limits.digest)
      ? []
      : Object.keys(limits.agents);
  }
  #admitted(request: RunRequest) {
    const { runs } = this;
    const { task, provider } = request;
    const resolved = runs.resolve(task, provider, request);
    if (typeof resolved === "string") return resolved;
    const { launch, blockers, plan } = resolved;
    if (blockers.length || !launch) return String(blockers[0]);
    const over = runs.exceeded(request, plan.ceilingMicroUsd);
    if (over) return over;
    return runs.head(request.mission) === request.baseRevision
      ? { ...resolved, launch }
      : "BASE_REVISION_CHANGED";
  }
  refusal(request: RunRequest) {
    const resolved = this.#admitted(request);
    if (typeof resolved === "string") return resolved;
    const inputs = this.runs.accepted(request);
    return typeof inputs === "string" ? inputs : null;
  }
  async prepare(request: RunRequest, supervision: AgentSupervision) {
    requireSupervision(supervision);
    const { runs } = this;
    const { task } = request;
    const resolved = this.#admitted(request);
    if (typeof resolved === "string") return { refusal: resolved };
    const { program, launch, plan, limits } = resolved;
    const { authorize } = gitReadGrant(runs.db, request.mission);
    const start = runs.start(request, limits.protect);
    if ("refusal" in start) return { refusal: String(start.refusal) };
    const { baseRevision: base } = request;
    let context: Selection | null;
    let lessons: LessonOffer | null;
    let summary: AgentView | null;
    try {
      context = runs.context(task, base, start.diffs, request.mission);
      const reviewed = request.lessons;
      lessons = runs.lessons(
        limits,
        context,
        base,
        start.diffs,
        reviewed,
        request.mission,
      );
      summary = runs.summary(limits, request);
    } catch {
      return { refusal: "CONTEXT_UNAVAILABLE" };
    }
    authorize();
    const ready = await prepare(program, launch, plan.wallMs, supervision);
    authorize();
    if (ready.refusal !== null) return { refusal: ready.refusal };
    if (supervision.signal.aborted) return { refusal: "CANCELLED" };
    const pins = {
      ...plan,
      optInDigest: limits.digest,
      programVersion: ready.version,
      programDigest: digest(readFileSync(launch.entry)),
      context: {
        ...(context
          ? contextRecord(context, base)
          : { version: 1, base, reach: "commit" }),
        ...(lessons ? { lessons: lessonsRecord(lessons) } : {}),
        ...(summary ? { summary: withoutText(summary) } : {}),
      },
      ...(start.tree ? { inputs: request.inputs, startTree: start.tree } : {}),
    };
    const intent = { request, ceilingMicroUsd: plan.ceilingMicroUsd, pins };
    return new ReadyRun(
      intent,
      resolved,
      ready.login,
      context,
      lessons,
      summary,
      start.diffs,
      authorize,
    );
  }
  async execute(prepared: PreparedRun, supervision: AgentSupervision) {
    requireSupervision(supervision);
    check(prepared instanceof ReadyRun, "Run was not prepared here");
    const { resolved, login, intent, context, lessons, accepted } = prepared;
    const { summary } = prepared;
    const { program, launch, text, plan, limits, choice } = resolved;
    const { run, baseRevision: base } = intent.request;
    const { root } = this.runs.db;
    // The reservation has the last word about what is told.
    const told = this.runs.ledger.find(run)?.context?.summary;
    const { result } = await execute(program, launch!, login, {
      ...{ run, root, base, accepted, model: choice.model },
      supervision: {
        signal: supervision.signal,
        checkOwner: supervision.checkOwner,
        beforeSpawn: () => {
          // The reservation owns its budget already. Recheck consent and
          // policy without attempting a second reservation or dispatch.
          prepared.authorize();
          const current = this.runs.limits(intent.request.mission);
          check(
            typeof current !== "string" &&
              current.digest === limits.digest &&
              !permission(this.runs.db, current, this.runs.consent, program.id)
                .some(([blocked]) => blocked),
            "Agent authorization changed before launch",
          );
          supervision.beforeSpawn();
        },
      },
      authorize: () => {
        prepared.authorize();
        supervision.checkOwner();
      },
      ceiling: plan.ceilingMicroUsd,
      wallMs: plan.wallMs,
      maxOutputBytes: limits.maxOutputBytes,
      paths: plan.paths,
      protect: limits.protect,
      prompt: assemblePrompt(
        ...([limits, text!, context, lessons?.sent] as const),
        told?.digest ? textOf(summary) : "",
      ),
      proposals: limits.context.proposals,
      ...(context ? { selected: context.files.map((f) => f.path) } : {}),
      directory: this.runs.directory(run),
    });
    const { status, reason, costBasis, costMicroUsd, diffDigest, ...observed } =
      result;
    return {
      ...{ status, reason, costBasis, costMicroUsd, observed },
      diffDigest: diffDigest ?? null,
    } as RunResult;
  }
  diff(run: string, diffDigest: string) {
    return this.runs.diff(run, diffDigest);
  }
}

class JournalBook implements RunBook {
  constructor(private readonly runs: ProjectRuns) {}
  find(run: string) {
    return this.runs.ledger.find(run);
  }
  active(mission: string) {
    return (
      [...this.runs.ledger.recorded().values()]
        // This process has no other mission execution while it asks.
        .filter((e) => e.mission === mission && e.owner?.pid !== process.pid)
        .filter(active)
        .map((e) => String(e.run))
    );
  }
  reserve(intent: RunIntent, others: () => Change[], lease: Lease) {
    const { runs } = this;
    const { request, ceilingMicroUsd, pins } = intent;
    const { run, mission, task, provider } = request;
    const { attemptId, leg, causedBy, baseRevision } = request;
    return runs.ledger.reserve(
      run,
      () => {
        const again = runs.resolve(task, provider, request);
        check(
          typeof again !== "string" &&
            again.limits.digest === pins.optInDigest &&
            !again.blockers.includes("SUMMARY_DENIED"),
          "Agent authorization changed. Review again",
        );
        const { context } = pins;
        const summary: Data | undefined =
          context.summary &&
          settled(context.summary, runs.summary(again.limits, request));
        check(
          !runs.exceeded(request, ceilingMicroUsd),
          "Another agent run used the task or mission ceiling",
        );
        const { decision, before } = again.authorization.confirm(
          runs.db.root,
          run,
          again.program,
          ceilingMicroUsd,
        );
        return {
          with: [before, ...others()],
          spec: {
            ...pins,
            context: { ...context, ...(summary ? { summary } : {}) },
            ...{ mission, task: task.id, attemptId, leg, causedBy },
            baseRevision,
            reservedMicroUsd: ceilingMicroUsd,
            runner: { pid: process.pid, start: started(process.pid) },
            action: "agent.run",
            decision,
            elapsedMs: 0,
            status: "RESERVED",
            costBasis: "UNKNOWN",
            costMicroUsd: null,
          },
        };
      },
      lease,
    );
  }
  dispatched(run: string, lease: Lease) {
    const status = "DISPATCHED";
    return this.runs.ledger.update(
      run,
      "AGENT_RUN_DISPATCHED",
      () => ({ status }),
      lease,
    );
  }
  settle(
    run: string,
    { observed, ...result }: RunResult,
    others: () => Change[],
    lease: Lease,
  ) {
    // A name chosen by the program must not cost us the record of its price.
    const kept = storable(observed) ? observed : { observationsWithheld: true };
    return this.runs.ledger.conclude(
      run,
      { ...kept, ...result },
      { lease, others },
    );
  }
}

// A mission without a request keeps running as before. Once a request exists,
// its agent tasks wait for the decision of the operator.
const approval: NonNullable<AgentSupport["readiness"]> = (db, mission) =>
  db.records.has(requestPath(mission))
    ? readiness(db, mission)
    : { status: "APPROVED", reason: null };

// Joins agent runs to missions. One line waits for another part of the product:
// a per-provider capacity belongs to dispatch.
export function agentSupport(db: Journal, home: Homes): AgentSupport {
  const runs = new ProjectRuns(db, home);
  return {
    tasks: new RunnerTasks(runs),
    book: new JournalBook(runs),
    readiness: approval,
  };
}
