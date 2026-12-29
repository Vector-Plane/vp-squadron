import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateDirectory, type homes } from "../../config/local.js";
import type { Data } from "../../domain/record.js";
import { check, digest, id } from "../../policies/files.js";
import { Journal } from "../../storage/journal.js";
import { amount, Authorization } from "./authorization.js";
import { Consent } from "./consent.js";
import { execute, prepare } from "./execution.js";
import { active, RunLedger } from "./ledger.js";
import { optIn } from "./opt-in.js";
import { programs, type AgentProgram } from "./programs.js";
import { scopeActive, started } from "./sandbox.js";
import { Worktree } from "./workspace.js";

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;
// Run IDs are unique only inside one project.
const runDirectory = (data: string, root: string, run: string) =>
  join(data, "agent-runs", digest(root).slice(0, 16), run);

const blocked = (reason: string, details: Data = {}) => ({
  version: 1,
  status: "BLOCKED",
  reason,
  ...details,
});
// A crash can stop inside the journal commit, which only a writer can roll back
// (SQLITE_READONLY_ROLLBACK), or between the commit and its YAML projection.
const cutShort = (error: unknown) =>
  error instanceof Error &&
  (/^(?:Missing|Conflicting) projection /.test(error.message) ||
    (error as { errcode?: number }).errcode === 776);

const projected = (db: Journal) => db.project();

async function withJournal<T>(
  root: string,
  write: boolean,
  prepare: (db: Journal) => void,
  work: (db: Journal) => T | Promise<T>,
) {
  let db: Journal | undefined;
  try {
    try {
      db = new Journal(root, false, !write);
      prepare(db);
    } catch (error) {
      if (!cutShort(error)) throw error;
      return blocked("RUNBOOK_NEEDS_RECONCILE", {
        detail: (error as Error).message,
        next: "runbook reconcile",
      });
    }
    return await work(db);
  } finally {
    db?.close();
  }
}

export async function runAgent(root: string, options: Data, home: Homes) {
  const program = Object.hasOwn(programs, options.agent)
    ? programs[options.agent as AgentProgram["id"]]
    : null;
  if (!program) return blocked("UNKNOWN_AGENT");
  if (options.offline) return blocked("OFFLINE");
  const limits = optIn(root);
  if (typeof limits === "string") return blocked(limits);
  const choice = limits.agents[program.id];
  if (!choice) return blocked("AGENT_NOT_IN_OPT_IN");

  const consent = new Consent(home.config, root);
  const run = id(String(options.id ?? "run-" + randomUUID().slice(0, 8)));
  return withJournal(root, options.execute === true, projected, async (db) => {
    const ledger = new RunLedger(db, consent);
    const admission = new Authorization(db, limits, consent, ledger);
    const directory = runDirectory(home.data, root, run);
    const request = { root, run, directory, program, choice, options };
    const { blockers, launch, text, plan } = admission.plan(request);
    if (blockers.length || !launch || text === null)
      return blocked(String(blockers[0]), { blockers, ...plan });
    if (options.execute !== true)
      return {
        version: 1,
        status: "PREVIEW",
        experimental: true,
        dispatch: false,
        programInspection: "NOT_EXECUTED",
        ...plan,
      };

    const ready = await prepare(program, launch, plan.wallMs);
    if (ready.refusal !== null)
      return blocked(ready.refusal, { ...plan, ...ready.details });
    const base = Worktree.inspect(root);
    const programDigest = digest(readFileSync(launch.entry));
    const ceiling = plan.ceilingMicroUsd;
    // Reserved before anything is created, so an interruption at any later
    // point leaves a record that agents settle and agents clean can find.
    await ledger.reserve(run, () => {
      const { decision, before } = admission.confirm(
        root,
        run,
        program.id,
        ceiling,
      );
      return {
        before,
        spec: {
          ...plan,
          optInDigest: limits.digest,
          programVersion: ready.version,
          programDigest,
          baseRevision: base,
          reservedMicroUsd: ceiling,
          runner: { pid: process.pid, start: started(process.pid) },
          action: "agent.run",
          decision,
          elapsedMs: 0,
          status: "RESERVED",
          costBasis: "UNKNOWN",
          costMicroUsd: null,
        },
      };
    });
    const { result, shown } = await execute(program, launch, ready.login, {
      run,
      model: choice.model,
      ceiling,
      wallMs: plan.wallMs,
      maxOutputBytes: limits.maxOutputBytes,
      paths: plan.paths,
      prompt: text,
      root,
      directory,
      base,
    });
    await ledger.update(run, "AGENT_RUN_" + result.status, () => ({
      ...result,
      automaticRetry: false,
    }));
    return {
      version: 1,
      experimental: true,
      run,
      agent: program.id,
      baseRevision: base,
      ...result,
      automaticRetry: false,
      applied: false,
      ...shown,
    };
  });
}

// An explicit operator action. The record stays outside the project.
export async function allowProject(root: string, options: Data, home: Homes) {
  const limits = optIn(root);
  if (typeof limits === "string") return blocked(limits);
  const execute = options.execute === true;
  const consent = new Consent(home.config, root);
  return withJournal(root, execute, projected, async (db) => {
    const ledger = new RunLedger(db, consent);
    // Shown before consent. Consent never removes known spending.
    const spending = () => {
      const { runs, unresolved, ...spent } = ledger.spending();
      return { ...spent, knownRuns: runs.size, unresolvedRuns: unresolved };
    };
    const plan = {
      optInDigest: limits.digest,
      totalMicroUsd: limits.totalMicroUsd,
      perCallMicroUsd: limits.perCallMicroUsd,
      paths: limits.paths,
      agents: limits.agents,
      data: "SYNTHETIC",
    };
    if (!execute)
      return {
        version: 1,
        status: "PREVIEW",
        consent: consent.problem(db, limits.digest) ?? "CURRENT",
        ...plan,
        ...spending(),
      };
    if (options.digest !== limits.digest)
      return blocked("CONFIRM_REVIEWED_DIGEST", plan);
    await ledger.approve(limits.digest);
    return { version: 1, status: "RECORDED", ...plan, ...spending() };
  });
}

// The operator reads the real cost at the provider. This never repeats a call.
// A declared cost can be corrected by a later event. A measured one cannot.
export async function settleRun(root: string, options: Data, home: Homes) {
  const run = id(String(options.id ?? ""));
  const cost = amount(String(options.budget ?? ""));
  if (cost === null) return blocked("DECLARE_COST_IN_USD");
  const execute = options.execute === true;
  const consent = new Consent(home.config, root);
  return withJournal(
    root,
    execute,
    (db) => db.project(execute),
    async (db) => {
      const ledger = new RunLedger(db, consent);
      const problem = () => {
        const spec = ledger.find(run);
        if (!consent.historyKept(db)) return "JOURNAL_HISTORY_CHANGED";
        if (!spec) return "UNKNOWN_RUN";
        if (!["UNKNOWN", "DECLARED"].includes(spec.costBasis))
          return "COST_ALREADY_SETTLED";
        if (active(spec)) return "RUN_STILL_ACTIVE";
        return cost > spec.reservedMicroUsd && options.confirm !== run
          ? "CONFIRM_COST_ABOVE_RESERVATION"
          : null;
      };
      const reason = problem();
      const spec = ledger.find(run);
      if (reason || !spec)
        return blocked(reason!, {
          run,
          costMicroUsd: cost,
          reservedMicroUsd: spec?.reservedMicroUsd ?? null,
        });
      // An interrupted run has no observed result. Its cost alone is declared.
      const interrupted = spec.status === "RESERVED";
      const correction = spec.costBasis === "DECLARED";
      const view = {
        run,
        costMicroUsd: cost,
        previousMicroUsd: spec.costMicroUsd,
        correction,
        resultStatus: interrupted ? "INCONCLUSIVE" : spec.status,
        ...(Worktree.leftover(runDirectory(home.data, root, run))
          ? { next: "agents clean --id " + run }
          : {}),
      };
      if (!execute) return { version: 1, status: "PREVIEW", ...view };
      const action = correction
        ? "AGENT_RUN_COST_CORRECTED"
        : "AGENT_RUN_COST_DECLARED";
      await ledger.update(run, action, () => {
        check(!problem(), "Agent run changed. Review again");
        return {
          ...(interrupted
            ? { status: "INCONCLUSIVE", reason: "RUNNER_INTERRUPTED" }
            : {}),
          costBasis: "DECLARED",
          costMicroUsd: cost,
        };
      });
      return { version: 1, status: "RECORDED", costBasis: "DECLARED", ...view };
    },
  );
}

// Removes a leftover worktree. It never changes the recorded cost. It reads the
// journal only, so an interrupted YAML projection does not prevent the cleanup.
export async function cleanRun(root: string, options: Data, home: Homes) {
  const run = id(String(options.id ?? ""));
  return withJournal(
    root,
    false,
    () => {},
    async (db) => {
      const ledger = new RunLedger(db, new Consent(home.config, root));
      const spec = ledger.find(run);
      if (!spec) return blocked("UNKNOWN_RUN");
      const directory = runDirectory(home.data, root, run);
      if (active(spec) || scopeActive(join(directory, "workspace")))
        return blocked("RUN_STILL_ACTIVE");
      privateDirectory(directory);
      const leftover = Worktree.leftover(directory);
      if (options.execute !== true)
        return { version: 1, status: "PREVIEW", run, leftover };
      return Worktree.discard(root, directory)
        ? { version: 1, status: "REMOVED", run, leftover }
        : blocked("WORKTREE_NOT_REMOVED", { run });
    },
  );
}
