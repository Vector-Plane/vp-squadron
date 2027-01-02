import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateDirectory, type homes } from "../../config/local.js";
import { typedInTerminal, unconfirmed } from "../../domain/confirmation.js";
import { isGuided, notCounted } from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";
import { check, digest, id } from "../../policies/files.js";
import {
  contextRecord,
  lessonsRecord,
  type Selection,
  type Sources,
} from "../../knowledge/context.js";
import { InterruptedWrite } from "../../storage/interrupted.js";
import { caughtUp } from "../../storage/caught-up.js";
import { Journal } from "../../storage/journal.js";
import {
  amount,
  Authorization,
  gitReadGrant,
  readOptIn,
} from "./authorization.js";
import { chatOffer } from "./chat.js";
import { Consent, runName } from "./consent.js";
import {
  consentScreen,
  costScreen,
  type CostWarning,
} from "./decision-screens.js";
import { holder, keptCopies, listCopies, uncommitted } from "./copies.js";
import { withoutCommits } from "../../governance/commits.js";
export { unknownCopies } from "./copies.js";
import { escaped, execute, loginSecrets, prepare } from "./execution.js";
import { findingsOf, inspection, inspectionCost } from "./inspection.js";
import { active, labels, RunLedger } from "./ledger.js";
import {
  blocked,
  declareOutside,
  limitSpending,
  nextStep,
  openCosts,
  usageReport,
} from "./operator.js";
import { lessonsFor } from "./lessons.js";
import { noJournalText, type OptIn } from "./opt-in.js";
import { programs, type AgentProgram } from "./programs.js";
import { assemblePrompt } from "./prompt.js";
import { started } from "./sandbox.js";
import { countFiles, notInCommit } from "./repository.js";
import { namedFiles, sourcesOf } from "./sources.js";
import { isSettled, notMetered, usd } from "./usage.js";
import { Worktree, type Change } from "./workspace.js";

type Homes = Pick<ReturnType<typeof homes>, "config" | "data">;
// Run IDs are unique only inside one project.
export const runDirectory = (data: string, root: string, run: string) =>
  join(data, "agent-runs", digest(root).slice(0, 16), run);

// A crash can stop inside the journal commit, which only a writer can roll back
// (SQLITE_READONLY_ROLLBACK), or between the commit and its YAML projection.
const cutShort = (error: unknown) =>
  error instanceof Error &&
  (/^(?:Missing|Conflicting) projection .*runbook reconcile/.test(
    error.message,
  ) ||
    (error instanceof InterruptedWrite && !error.unsafe));

async function withJournal<T>(
  root: string,
  write: boolean,
  prepare: (db: Journal) => unknown,
  work: (db: Journal) => T | Promise<T>,
) {
  let db: Journal | undefined;
  try {
    try {
      db = new Journal(root, false, !write);
      await prepare(db);
    } catch (error) {
      if (error instanceof InterruptedWrite && write)
        return blocked(error.reason, { next: error.message });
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

// What the agent would be offered. Outside a mission no task states it, so the
// operator has to. Every named file is offered, or the run is refused.
function offer(
  root: string,
  data: string,
  options: Data,
  authorize: () => void,
) {
  const { reach, files } = options;
  const refuse = (refusal: string, omitted?: Data) => ({ refusal, omitted });
  if (!reach === !files || (reach && reach !== "commit"))
    return refuse("REACH_REQUIRED");
  const base = Worktree.inspect(root, authorize);
  if (options.base !== undefined && options.base !== base)
    return refuse("BASE_REVISION_CHANGED");
  if (reach) {
    const context: Data = { version: 1, base, reach };
    context.fileCount = countFiles(root, base, authorize);
    return { context, selection: null };
  }
  try {
    const sources = sourcesOf(root, data, base, [], authorize);
    const selection = namedFiles(sources, String(files).split(","));
    return Object.keys(selection.omitted).length
      ? refuse("FILES_NOT_OFFERED", selection.omitted)
      : { context: contextRecord(selection, base), selection };
  } catch {
    return refuse("CONTEXT_UNAVAILABLE");
  }
}

// Asked for the preview and again under the writer lease. The committed files
// are read once, because the revision of the run cannot change.
function adviceFor(
  db: Journal,
  limits: OptIn,
  data: string,
  base: string,
  selection: Selection | null,
  authorize: () => void,
) {
  let read: Sources | undefined;
  const sources = () => {
    authorize();
    return (read ??= sourcesOf(db.root, data, base, [], authorize));
  };
  const offered = selection?.files.map((f) => f.path);
  return () => lessonsFor(db, limits, sources, { offered });
}

export const runAgent = (root: string, options: Data, home: Homes) =>
  callAgent(root, options, home);

// One advisory review of the diff that a finished run left.
export const inspectRun = (
  root: string,
  { id: inspects, file: _, ...options }: Data,
  home: Homes,
) => callAgent(root, options, home, id(String(inspects ?? "")));

export async function runFindings(root: string, options: Data, home: Homes) {
  const run = id(String(options.id ?? ""));
  return withJournal(root, false, caughtUp, async (db) => {
    const ledger = new RunLedger(db, root, new Consent(home.config, root));
    return ledger.find(run)
      ? {
          version: 1,
          status: "REPORTED",
          run,
          ...findingsOf(ledger.specs(), run),
        }
      : blocked("UNKNOWN_RUN");
  });
}

async function callAgent(
  root: string,
  options: Data,
  home: Homes,
  inspects?: string,
) {
  const program = Object.hasOwn(programs, options.agent)
    ? programs[options.agent as AgentProgram["id"]]
    : null;
  if (!program) return blocked("UNKNOWN_AGENT");
  if (options.offline) return blocked("OFFLINE");
  const consent = new Consent(home.config, root);
  const kind = inspects === undefined ? "run-" : "inspect-";
  const run = id(String(options.id ?? kind + randomUUID().slice(0, 8)));
  return withJournal(root, options.execute === true, caughtUp, async (db) => {
    const stated = readOptIn(db);
    if (stated === "POLICY_DENY")
      return blocked(stated, { blockers: [stated] });
    if (typeof stated === "string") return blocked(stated);
    const { authorize } = gitReadGrant(db);
    // A reviewer gets the change and nothing else that could steer it.
    const limits =
      inspects === undefined ? stated : { ...stated, context: noJournalText };
    const choice = limits.agents[program.id];
    if (!choice) return blocked("AGENT_NOT_IN_OPT_IN");
    const ledger = new RunLedger(db, root, consent);
    const work = labels(options);
    const admission = new Authorization(db, limits, consent, ledger);
    const place = (name: string) => runDirectory(home.data, root, name);
    const directory = place(run);
    const find = (name: string) => ledger.find(name);
    const review =
      inspects === undefined
        ? null
        : inspection(root, home.data, limits, find, place, inspects, authorize);
    authorize();
    if (review && "refusal" in review)
      return blocked(review.refusal, { inspects });
    const request = {
      ...{ root, run, directory, program, choice, options },
      ...(review ? { text: review.text } : {}),
    };
    const { blockers, launch, text, plan: limited } = admission.plan(request);
    if (blockers.length || !launch || text === null)
      return blocked(String(blockers[0]), { blockers, ...limited });
    const offered = review ?? offer(root, home.data, options, authorize);
    authorize();
    if ("refusal" in offered) {
      const { refusal, omitted } = offered;
      const details = { blockers: [refusal], ...limited };
      return blocked(refusal, omitted ? { ...details, omitted } : details);
    }
    const { context, selection } = offered;
    const advice = adviceFor(
      db,
      limits,
      home.data,
      context.base,
      selection,
      authorize,
    );
    const lessons = advice();
    authorize();
    const plan: typeof limited & Data = {
      ...limited,
      context: {
        ...context,
        ...(lessons ? { lessons: lessonsRecord(lessons) } : {}),
      },
      ...(review ? { paths: review.paths, ...review.record } : {}),
    };
    if (options.execute !== true)
      return {
        version: 1,
        status: "PREVIEW",
        experimental: true,
        dispatch: false,
        programInspection: "NOT_EXECUTED",
        ...plan,
        // The exact text. Repeat its digest with --lessons to send it.
        ...(lessons ? { lessons } : {}),
        ...(review ? { changes: review.changes, cost: inspectionCost } : {}),
      };
    // Nothing to send needs no digest, unless the operator expected something.
    if (
      (lessons?.sent.length || options.lessons !== undefined) &&
      options.lessons !== lessons?.digest
    )
      return blocked("LESSONS_NOT_REVIEWED", { ...plan, lessons });

    const ready = await prepare(program, launch, plan.wallMs);
    if (ready.refusal !== null)
      return blocked(ready.refusal, { ...plan, ...ready.details });
    const head = Worktree.inspect(root, authorize);
    // A review reads one exact diff, whatever the project has committed since.
    const base = review?.base ?? head;
    if (context.base !== base) return blocked("BASE_REVISION_CHANGED", plan);
    const programDigest = digest(readFileSync(launch.entry));
    const ceiling = plan.ceilingMicroUsd;
    // Reserved before anything is created, so an interruption at any later
    // point leaves a record that agents settle and agents clean can find.
    await ledger.reserve(run, () => {
      authorize();
      check(
        advice()?.digest === lessons?.digest,
        "Lessons changed. Review again",
      );
      const { decision, before } = admission.confirm(
        root,
        run,
        program,
        ceiling,
      );
      return {
        with: [before],
        spec: {
          ...plan,
          ...work,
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
      authorize,
      run,
      model: choice.model,
      ceiling,
      wallMs: plan.wallMs,
      maxOutputBytes: limits.maxOutputBytes,
      paths: plan.paths,
      protect: limits.protect,
      prompt: assemblePrompt(limits, text, selection, lessons?.sent),
      proposals: limits.context.proposals,
      ...(selection ? { selected: selection.files.map((f) => f.path) } : {}),
      ...(review ? { accepted: review.accepted, collect: review.collect } : {}),
      root,
      directory,
      base,
    });
    await ledger.conclude(run, result, undefined, (text) =>
      // The result itself goes to stdout.
      console.error(JSON.stringify({ waiting: text })),
    );
    return withoutCommits(db, {
      version: 1,
      experimental: true,
      run,
      agent: program.id,
      baseRevision: base,
      ...result,
      automaticRetry: false,
      applied: false,
      ...shown,
    });
  });
}

// An explicit operator action. The record stays outside the project.
export async function allowProject(root: string, options: Data, home: Homes) {
  const execute = options.execute === true;
  const consent = new Consent(home.config, root);
  return withJournal(root, execute, caughtUp, async (db) => {
    const limits = readOptIn(db);
    if (typeof limits === "string") return blocked(limits);
    const { authorize } = gitReadGrant(db);
    const ledger = new RunLedger(db, root, consent);
    // Shown before consent. Consent never removes known spending.
    const spending = () => {
      const spent = ledger.spending();
      return {
        committedMicroUsd: spent.committedMicroUsd,
        notInJournalMicroUsd: spent.notInJournalMicroUsd,
        operatorLimitMicroUsd: spent.operatorLimitMicroUsd,
        operatorCommittedMicroUsd: spent.operatorCommittedMicroUsd,
        notCounted,
        knownRuns: spent.entries.size,
        unresolvedRuns: spent.unresolved,
        openCosts: openCosts(spent.entries, spent.recorded),
      };
    };
    const plan = {
      optInDigest: limits.digest,
      totalMicroUsd: limits.totalMicroUsd,
      perCallMicroUsd: limits.perCallMicroUsd,
      paths: limits.paths,
      protect: limits.protect,
      // Protected all the same. A name with a typing error shows here.
      protectNotInCommit: notInCommit(root, limits.protect, authorize),
      agents: limits.agents,
      ...(limits.chat ? { chat: chatOffer(limits.chat) } : {}),
      context: limits.context,
      // These commands run the code that an agent wrote, inside the sandbox.
      delivery: limits.delivery,
      data: "SYNTHETIC",
    };
    const problem = consent.problem(db, limits.digest);
    if (!execute)
      return {
        version: 1,
        status: "PREVIEW",
        consent: problem ?? "CURRENT",
        ...(problem && nextStep[problem] ? { next: nextStep[problem] } : {}),
        ...plan,
        ...spending(),
      };
    if (options.digest !== undefined && options.digest !== limits.digest)
      return blocked("CONFIRM_REVIEWED_DIGEST", plan);
    const open = () => {
      authorize();
      const { committedMicroUsd, openCosts } = spending();
      const now = consent.problem(db, limits.digest);
      const { protectNotInCommit } = plan;
      const state = { committedMicroUsd, openCosts, protectNotInCommit };
      const screen = consentScreen(root, limits, {
        ...state,
        consent: now ?? "CURRENT",
        ...(now && nextStep[now] ? { next: nextStep[now] } : {}),
      });
      return unconfirmed(screen, options.confirmation);
    };
    const refused = options.confirmation
      ? await ledger.approve(limits.digest, open)
      : open();
    return (
      refused ?? {
        ...{ version: 1, status: "RECORDED", ...plan, ...spending() },
        ...typedInTerminal,
      }
    );
  });
}

// The operator reads the real cost at the provider. This never repeats a call.
// A declared cost can be corrected later. A measured one cannot.
export async function settleRun(root: string, options: Data, home: Homes) {
  const run = runName(String(options.id ?? ""));
  const cost = amount(String(options.budget ?? ""));
  if (cost === null) return blocked("DECLARE_COST_IN_USD");
  if (options.confirm !== undefined && options.confirm !== run)
    return blocked("CONFIRM_DIFFERS", { run });
  const execute = options.execute === true;
  const consent = new Consent(home.config, root);
  if (options.agent !== undefined)
    return declareOutside(consent, id(run), cost, options);
  return withJournal(
    root,
    execute,
    (db) => db.project(execute),
    async (db) => {
      const ledger = new RunLedger(db, root, consent);
      const examine = () => {
        const found = ledger.matching(run);
        const [first] = found;
        const reason = () => {
          if (!consent.historyKept(db)) return "JOURNAL_HISTORY_CHANGED";
          if (!first) return "UNKNOWN_RUN";
          if (found.length > 1) return "AMBIGUOUS_RUN";
          if (first.entry.basis === notMetered) return "COST_NOT_METERED";
          if (["MEASURED", "NOT_STARTED"].includes(first.entry.basis))
            return "COST_ALREADY_SETTLED";
          return active(first.entry) ? "RUN_STILL_ACTIVE" : null;
        };
        return { found, first, reason: reason() };
      };
      const { found, first, reason } = examine();
      if (reason || !first)
        return blocked(reason!, {
          run,
          costMicroUsd: cost,
          reservedMicroUsd: first?.entry.reservedMicroUsd ?? null,
          ...(found.length > 1 ? { keys: found.map(({ key }) => key) } : {}),
        });
      const { key, entry, lost } = first;
      const recheck = () => {
        const now = examine();
        check(
          !now.reason &&
            now.first?.key === key &&
            now.first.lost === lost &&
            now.first.entry.revision === entry.revision,
          "Agent run changed. Review again",
        );
      };
      const spec = lost ? undefined : ledger.find(entry.run!);
      // An interrupted run has no observed result. Its cost alone is declared.
      const interrupted =
        !spec || ["RESERVED", "DISPATCHED"].includes(spec.status);
      const correction = entry.basis === "DECLARED";
      const warning: CostWarning | null =
        entry.basis === "UNRECORDED"
          ? "UNRECORDED_COST"
          : cost > entry.reservedMicroUsd
            ? "COST_ABOVE_RESERVATION"
            : correction && cost !== entry.microUsd
              ? "REPLACES_EARLIER_COST"
              : null;
      const view = {
        run,
        costMicroUsd: cost,
        ...(warning ? { warning } : {}),
        previousMicroUsd: isSettled(entry) ? entry.microUsd : null,
        correction,
        // PRIVATE_RECORD: the journal has lost this run.
        recordedIn: lost ? "PRIVATE_RECORD" : "JOURNAL",
        resultStatus: interrupted ? "INCONCLUSIVE" : spec.status,
        ...(entry.run &&
        Worktree.leftover(runDirectory(home.data, root, entry.run))
          ? { next: "agents clean --id " + entry.run }
          : {}),
      };
      if (!execute) return { version: 1, status: "PREVIEW", ...view };
      const { agent, mission, task, reservedMicroUsd } = entry;
      const about = {
        ...(key === run ? {} : { key }),
        agent: agent ?? "unknown",
        work: mission ? `mission ${mission}, task ${task}` : "No mission",
        "reserved for the call": "US$ " + usd(reservedMicroUsd),
        "result of the call": view.resultStatus,
      };
      // The recheck under the lease covers everything that this screen shows.
      const screen = costScreen(view, about, warning);
      const open = unconfirmed(screen, options.confirmation);
      if (open) return open;
      if (lost) await ledger.declareLost(key, cost, recheck);
      else
        await ledger.update(
          entry.run!,
          correction ? "AGENT_RUN_COST_CORRECTED" : "AGENT_RUN_COST_DECLARED",
          () => {
            recheck();
            return {
              ...(interrupted
                ? { status: "INCONCLUSIVE", reason: "RUNNER_INTERRUPTED" }
                : {}),
              costBasis: "DECLARED",
              costMicroUsd: cost,
              ...typedInTerminal,
            };
          },
        );
      return {
        ...{ version: 1, status: "RECORDED", costBasis: "DECLARED", ...view },
        ...typedInTerminal,
      };
    },
  );
}

export const limitAgents = (root: string, options: Data, home: Homes) =>
  limitSpending(new Consent(home.config, root), options);

export async function agentUsage(root: string, options: Data, home: Homes) {
  const mission =
    options.mission === undefined ? null : id(String(options.mission));
  const consent = new Consent(home.config, root);
  return withJournal(root, false, caughtUp, async (db) =>
    usageReport(db, root, consent, mission),
  );
}

// Who holds each separate working copy of this project, and until when.
export async function agentCopies(root: string, _: Data, home: Homes) {
  return withJournal(
    root,
    false,
    () => {},
    async (db) => {
      const ledger = new RunLedger(db, root, new Consent(home.config, root));
      const place = (run: string) => runDirectory(home.data, root, run);
      return {
        version: 1,
        status: "REPORTED",
        copies: withoutCommits(db, listCopies(ledger, place)),
      };
    },
  );
}

const copiesOf = (db: Journal, home: Homes, mission?: string) =>
  keptCopies(
    new RunLedger(db, db.root, new Consent(home.config, db.root)),
    (run) => runDirectory(home.data, db.root, run),
    mission,
  );
export const missionCopies = (db: Journal, home: Homes, mission: string) =>
  copiesOf(db, home, mission);
export const projectCopies = (root: string, home: Homes) =>
  withJournal(
    root,
    false,
    () => {},
    (db) => copiesOf(db, home),
  );

const named = (changes: Change[]) =>
  changes
    .slice(0, 200)
    .map(({ path, change }) => ({ path: escaped(path), change }));
// Names chosen by the agent, at most 200. None is shown when the login of that
// agent is in one of them, or cannot be read to find out.
function shownFiles(changes: Change[], agent: string | null) {
  const program = agent !== null && Object.hasOwn(programs, agent);
  const secrets = program
    ? loginSecrets(programs[agent as AgentProgram["id"]])
    : null;
  if (!secrets) return { files: null, withheld: "LOGIN_NOT_READABLE" };
  if (changes.some(({ path }) => secrets.some((s) => path.includes(s))))
    return { files: null, withheld: "LOGIN_IN_FILE_NAME" };
  return { files: named(changes) };
}

// Ends the hand-over of a task to a chat and keeps its copy. It asks only the
// journal, so it works without the opt-in, the consent or an open mission.
export async function releaseRun(root: string, options: Data, home: Homes) {
  const run = id(String(options.id ?? ""));
  const execute = options.execute === true;
  return withJournal(root, execute, caughtUp, async (db) => {
    const ledger = new RunLedger(db, root, new Consent(home.config, root));
    const refusal = () => {
      const spec = ledger.find(run);
      if (!spec) return "UNKNOWN_RUN";
      if (!isGuided(spec)) return "NOT_A_CHAT_RUN";
      return spec.status === "RESERVED" ? null : "RUN_NOT_OPEN";
    };
    const reason = refusal();
    if (reason) return blocked(reason, { run });
    const view = {
      ...{ run, resultStatus: "INCONCLUSIVE", reason: "RELEASED" },
      ...(Worktree.leftover(runDirectory(home.data, root, run))
        ? {
            warning: "The chat can no longer return its work. The copy stays",
            next: "agents clean --id " + run,
          }
        : {
            warning:
              "The chat can no longer return its work. Its copy no longer exists",
          }),
    };
    if (!execute) return { version: 1, status: "PREVIEW", ...view };
    // The chat can return its work while this waits for the journal.
    let late: string | null = null;
    try {
      await ledger.update(run, "AGENT_RUN_RELEASED", () => {
        late = refusal();
        check(!late, "Agent run changed. Review again");
        return { status: "INCONCLUSIVE", reason: "RELEASED", keyDigest: null };
      });
    } catch (error) {
      if (late) return blocked(late, { run });
      throw error;
    }
    return { version: 1, status: "RECORDED", ...view };
  });
}

// Removes a leftover worktree, and changed files only after they were shown. It
// never changes the recorded cost. It reads the journal only, so an interrupted
// YAML projection does not prevent the cleanup.
export async function cleanRun(root: string, options: Data, home: Homes) {
  const run = id(String(options.id ?? ""));
  return withJournal(
    root,
    false,
    () => {},
    async (db) => {
      const ledger = new RunLedger(db, root, new Consent(home.config, root));
      const found = ledger.matching(run);
      if (!found.length) return blocked("UNKNOWN_RUN");
      const place = (name: string) => runDirectory(home.data, root, name);
      const directory = place(run);
      const entries = found.map(({ entry }) => entry);
      const spec = ledger.find(run);
      const state = holder(entries, directory, null, spec);
      if (state === "UNKNOWN") return blocked("RUN_STATE_UNKNOWN");
      if (state !== "LEFT_BEHIND")
        return blocked("RUN_STILL_ACTIVE", {
          ...(spec && isGuided(spec)
            ? { next: `agents release --id ${run} --execute` }
            : {}),
        });
      privateDirectory(directory);
      if (Worktree.foreign(directory))
        return blocked("WORKTREE_NOT_REMOVED", { run });
      const leftover = Worktree.leftover(directory);
      const { authorize } = gitReadGrant(db, spec?.mission);
      const compare = () => {
        if (!leftover) return { changes: [], digest: null };
        authorize();
        const changes = uncommitted(root, home.data, place, spec, authorize);
        authorize();
        return changes;
      };
      const held = compare();
      const view = {
        run,
        leftover,
        ...(leftover ? { directory: join(directory, "workspace") } : {}),
        // Nothing searched the content of these files for a login.
        uncommitted: held && {
          count: held.changes.length,
          ...(spec && isGuided(spec)
            ? { files: named(held.changes) }
            : shownFiles(held.changes, entries[0]!.agent)),
          digest: held.changes.length ? held.digest : null,
        },
      };
      const reason = !held
        ? options.confirm !== run && "CONFIRM_UNREADABLE_COPY"
        : held.changes.length &&
          options.digest !== held.digest &&
          "CONFIRM_UNCOMMITTED_WORK";
      if (options.execute !== true)
        return {
          version: 1,
          status: "PREVIEW",
          ...view,
          ...(reason ? { next: nextStep[reason] } : {}),
        };
      if (reason) return blocked(reason, view);
      // Read again as the last step, for what was written since the first time.
      if (compare()?.digest !== held?.digest)
        return blocked("COPY_CHANGED", { run });
      authorize();
      return Worktree.discard(root, directory, authorize)
        ? { version: 1, status: "REMOVED", ...view }
        : blocked("WORKTREE_NOT_REMOVED", { run });
    },
  );
}
