import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { homes } from "../../config/local.js";
import {
  type AgentSupport,
  type AgentTask,
  type AgentTasks,
  type PreparedRun,
  type RunBook,
  type RunIntent,
  type RunRequest,
  type RunResult,
} from "../../domain/execution.js";
import type { Change, Lease } from "../../domain/journal.js";
import { storable } from "../../domain/record.js";
import { check, digest, safe } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { Authorization } from "./authorization.js";
import { Consent } from "./consent.js";
import { execute, prepare } from "./execution.js";
import { runDirectory } from "./index.js";
import { active, RunLedger } from "./ledger.js";
import { optIn } from "./opt-in.js";
import { programs, type AgentProgram } from "./programs.js";
import { committedBy, exceeded } from "./usage.js";
import { started } from "./sandbox.js";
import { Worktree } from "./workspace.js";

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;

// Resolves one task and provider against the opt-in, the consent and the ledger
// of this project. The same rules as agents run.
class ProjectRuns {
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
  resolve({ agent }: AgentTask, provider: string, run: string) {
    const { db, consent, ledger } = this;
    const program = Object.hasOwn(programs, provider)
      ? programs[provider as AgentProgram["id"]]
      : null;
    if (!program) return "UNKNOWN_AGENT";
    const limits = optIn(db.root);
    if (typeof limits === "string") return limits;
    const choice = limits.agents[program.id];
    if (!choice) return "AGENT_NOT_IN_OPT_IN";
    const authorization = new Authorization(db, limits, consent, ledger);
    const { blockers, launch, text, plan } = authorization.plan({
      ...{ root: db.root, run, directory: this.directory(run) },
      ...{ program, choice },
      options: {
        file: agent.prompt,
        path: agent.paths.join(","),
        budget: String(agent.budgetUsd),
      },
    });
    const wallMs = Math.min(plan.wallMs, agent.wallMs);
    return {
      ...{ program, limits, choice, authorization, blockers, launch, text },
      plan: { ...plan, wallMs },
    };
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

// Holds the prompt and the login. Neither ever reaches the journal.
class ReadyRun implements PreparedRun {
  readonly refusal = null;
  constructor(
    readonly intent: RunIntent,
    readonly resolved: Resolved,
    readonly login: Ready["login"],
  ) {}
}

class RunnerTasks implements AgentTasks {
  constructor(private readonly runs: ProjectRuns) {}
  plan(task: AgentTask, provider: string) {
    const resolved = this.runs.resolve(task, provider, "planned-" + task.id);
    if (typeof resolved === "string")
      return { blockers: [resolved], ceilingMicroUsd: 0 };
    return {
      blockers: resolved.blockers.map(String),
      ceilingMicroUsd: resolved.plan.ceilingMicroUsd,
    };
  }
  consented() {
    const { db, consent } = this.runs;
    const limits = optIn(db.root);
    return typeof limits === "string" || consent.problem(db, limits.digest)
      ? []
      : Object.keys(limits.agents);
  }
  async prepare(request: RunRequest, signal: AbortSignal) {
    const { runs } = this;
    const { task, provider, run } = request;
    const resolved = runs.resolve(task, provider, run);
    if (typeof resolved === "string") return { refusal: resolved };
    const { program, launch, blockers, plan, limits } = resolved;
    if (blockers.length || !launch) return { refusal: String(blockers[0]) };
    const over = runs.exceeded(request, plan.ceilingMicroUsd);
    if (over) return { refusal: over };
    if (Worktree.inspect(runs.db.root) !== request.baseRevision)
      return { refusal: "BASE_REVISION_CHANGED" };
    const ready = await prepare(program, launch, plan.wallMs);
    if (ready.refusal !== null) return { refusal: ready.refusal };
    if (signal.aborted) return { refusal: "CANCELLED" };
    const pins = {
      ...plan,
      optInDigest: limits.digest,
      programVersion: ready.version,
      programDigest: digest(readFileSync(launch.entry)),
    };
    const intent = { request, ceilingMicroUsd: plan.ceilingMicroUsd, pins };
    return new ReadyRun(intent, resolved, ready.login);
  }
  async execute(prepared: PreparedRun, signal: AbortSignal) {
    check(prepared instanceof ReadyRun, "Run was not prepared here");
    const { resolved, login, intent } = prepared;
    const { program, launch, text, plan, limits, choice } = resolved;
    const { run, baseRevision: base } = intent.request;
    const { root } = this.runs.db;
    const { result } = await execute(program, launch!, login, {
      ...{ run, root, base, signal, model: choice.model },
      ceiling: plan.ceilingMicroUsd,
      wallMs: plan.wallMs,
      maxOutputBytes: limits.maxOutputBytes,
      paths: plan.paths,
      prompt: text!,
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
    const directory = this.runs.directory(run);
    const file = join(directory, "changes.diff");
    try {
      const bytes = readFileSync(safe(directory, file));
      return digest(bytes) === diffDigest ? { file, bytes } : null;
    } catch {
      return null;
    }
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
        const again = runs.resolve(task, provider, run);
        check(
          typeof again !== "string" && again.limits.digest === pins.optInDigest,
          "Agent authorization changed. Review again",
        );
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
    return this.runs.ledger.update(
      run,
      "AGENT_RUN_" + result.status,
      () => ({ ...kept, ...result, automaticRetry: false }),
      lease,
      others,
    );
  }
}

// Joins agent runs to missions. Two lines wait for other parts of the product:
// a per-provider capacity belongs to dispatch, and `readiness` of the request
// history can be returned here as a third field.
export function agentSupport(db: Journal, home: Homes): AgentSupport {
  const runs = new ProjectRuns(db, home);
  return { tasks: new RunnerTasks(runs), book: new JournalBook(runs) };
}
