import { existsSync, readFileSync } from "node:fs";
import {
  agentMarginMs,
  agentOptIn,
  agentSources,
  isAgentTask,
  maxAgentWallMs,
  reachOf,
  tasksBefore,
  type AgentTask,
  type AgentTasks,
} from "../domain/execution.js";
import { isChatTask } from "../domain/chat.js";
import { entry, type Data } from "../domain/record.js";
import {
  type Graph,
  dispatchPlan,
  type Task,
  writesConflict,
} from "../graph/index.js";
import { contextAlerts } from "../knowledge/context.js";
import { check, digest, safe } from "../policies/files.js";
import { policy, decide } from "../governance/index.js";
import type { ProjectView, ChangeBuilder } from "../domain/journal.js";
import { route } from "../agents/index.js";
import { inventory, skillPin } from "../skills/registry.js";
import { pluginPin } from "../plugins/registry.js";

const strings = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= 32 &&
  v.every((x) => typeof x === "string" && x.length > 0) &&
  new Set(v).size === v.length;
const money = (v: unknown) =>
  typeof v === "number" && v > 0 && v <= 1000 && Number.isFinite(v);

// The record schema accepts any extra field of a task, so these are checked
// here before a plan can depend on them.
function malformed({ decide }: Task) {
  if (decide === undefined) return null;
  const text = (v: unknown, limit: number) =>
    typeof v === "string" &&
    v.trim().length > 0 &&
    v.length <= limit &&
    !/[\p{C}\u2028\u2029]/u.test(v);
  const options = Object.entries(decide?.options ?? {});
  return text(decide?.question, 280) &&
    options.length >= 2 &&
    options.length <= 4 &&
    options.every(
      ([key, label]) =>
        /^[a-z][a-z0-9-]{0,31}$/.test(key) &&
        !["accept", "reject", "retry"].includes(key) &&
        text(label, 80),
    )
    ? null
    : "INVALID_QUESTION";
}
function wellFormedWork({ agent }: AgentTask) {
  const { providers, prompt, paths } = agent;
  const { reach = "selected", files = [] } = agent;
  return (
    strings(providers) &&
    strings(paths) &&
    ["selected", "commit"].includes(reach) &&
    (!files.length || strings(files)) &&
    typeof prompt === "string"
  );
}
// Every rule that the task of an editor chat breaks. Nobody would apply a limit
// to it, and a whole revision would bring files that no agent is offered.
function malformedChat(task: AgentTask, g: Graph): string[] {
  if (!wellFormedWork(task)) return ["INVALID_AGENT_TASK"];
  const { agent } = task;
  const limits = [agent.budgetUsd, agent.totalUsd, agent.wallMs];
  return [
    agent.providers.length > 1 && "CHAT_MUST_BE_ALONE",
    g.tasks.filter(isChatTask).length > 1 && "ONE_CHAT_TASK",
    reachOf(task) === "commit" && "CHAT_NEEDS_SELECTED_FILES",
    limits.some((limit) => limit !== undefined) && "CHAT_HAS_NO_LIMITS",
  ].filter((reason) => reason !== false);
}
function malformedAgent(task: AgentTask): string[] {
  const { budgetUsd, totalUsd, wallMs } = task.agent;
  return wellFormedWork(task) &&
    money(budgetUsd) &&
    (totalUsd === undefined || money(totalUsd)) &&
    Number.isInteger(wallMs) &&
    wallMs >= 1000 &&
    wallMs <= maxAgentWallMs
    ? []
    : ["INVALID_AGENT_TASK"];
}

// What the operator reviewed for this task: its limits, its prompt and the
// project opt-in. It belongs to the entry of the task, because an earlier build
// recomputes the lock from a closed list of top fields.
function pinned(root: string, t: Task) {
  const bytes = (name: string) => {
    try {
      const file = safe(root, name);
      return existsSync(file) ? digest(readFileSync(file)) : null;
    } catch {
      return null;
    }
  };
  return digest(
    JSON.stringify([
      t.decide ?? null,
      ...(isAgentTask(t)
        ? [t.agent, bytes(String(t.agent.prompt)), bytes(agentOptIn)]
        : []),
    ]),
  );
}

function inspectAgents(
  g: Graph,
  mission: string,
  maxWallMs: number,
  agents?: Pick<AgentTasks, "plan">,
) {
  const blockers: string[] = [];
  // What the operator approves to send, for each task.
  const agentTasks: Data[] = [];
  if (g.budgetUsd !== undefined && !money(g.budgetUsd))
    blockers.push("INVALID_MISSION_BUDGET");
  for (const t of g.tasks) {
    const add = (reason: string) => blockers.push(reason + " for " + t.id);
    const question = malformed(t);
    if (question) add(question);
    if (!isAgentTask(t)) continue;
    const chat = isChatTask(t);
    const invalid = chat ? malformedChat(t, g) : malformedAgent(t);
    if (invalid.length) {
      invalid.forEach(add);
      continue;
    }
    if (!agents) add("AGENT_TASKS_UNAVAILABLE");
    // Its work happens while the mission is suspended and its clock stands still.
    if (!chat && t.agent.wallMs + agentMarginMs >= maxWallMs)
      add("Minimum workload exceeds budget");
    // A mission starts with the first provider. The others are alternatives.
    const planned = agents?.plan(t, t.agent.providers[0], {
      mission,
      follows: tasksBefore(g, t).map(({ id }) => id),
    });
    for (const reason of planned?.blockers ?? []) add(reason);
    // Their accepted code goes to the provider of this task as well. The counts
    // are of the committed revision, because that code does not exist yet.
    const startsFrom = agentSources(g, t);
    const context = contextAlerts(planned ?? {});
    agentTasks.push({
      ...{ task: t.id, reach: reachOf(t), ...planned?.offered },
      ...(planned?.lessons ? { lessons: planned.lessons } : {}),
      // As it is now. Results and answers recorded later enter by themselves.
      ...(planned?.summary ? { summary: planned.summary } : {}),
      // Each of them can receive the files, and the code of `startsFrom`.
      providers: t.agent.providers,
      ...(planned?.chat ? { chat: planned.chat } : {}),
      ...(startsFrom.length ? { startsFrom } : {}),
      ...(context.length ? { context } : {}),
    });
  }
  return { blockers, agentTasks };
}

export function lock(db: ProjectView, g: Graph, name: string) {
  const ok = (a: string) =>
    decide(db, a, name, { mission: name }).decision === "ALLOW";
  const entries = ok("skill.read") && ok("skill.lock") ? inventory(db) : [];
  const skills = g.tasks.map((t) => {
    const intent = t.action;
    const x = skillPin(
      db,
      intent,
      {
        mission: name,
        task: t.id,
        component: t.component,
      },
      entries,
    );
    return {
      intent,
      task: t.id,
      digest: x.digest,
      status: x.status,
      locks: x.locks ?? [],
      ...(t.decide || isAgentTask(t) ? { pinned: pinned(db.root, t) } : {}),
    };
  });
  const plugins = ok("plugin.read")
    ? pluginPin(db)
    : { digest: "denied", status: "BLOCKED" };
  const policyHash = decide(db, "mission.plan", name).policyHash;
  const intent = db.records.get("requirements/" + name + ".yaml")?.spec;
  const pins = {
    mission: name,
    skills,
    plugin: plugins.digest,
    policyHash,
    ...(intent ? { requirements: digest(JSON.stringify(intent)) } : {}),
  };
  return {
    ...pins,
    digest: digest(JSON.stringify(pins)),
    status:
      skills.every((s) => s.status === "RESOLVED") &&
      intent?.status !== "BLOCKED" &&
      !intent?.ambiguous?.length &&
      plugins.status === "RESOLVED"
        ? "RESOLVED"
        : "BLOCKED",
  };
}

export function simulate(
  db: ProjectView,
  g: Graph,
  loop: Data,
  name: string,
  agents?: Pick<AgentTasks, "plan">,
) {
  entry("DAG", "candidate", g);
  entry("Loop", "bounds", loop);
  const p = policy(db),
    blockers: string[] = [];
  for (const action of [
    "mission.plan",
    "inventory",
    "mission.run",
    "docs.read",
  ]) {
    const verdict = decide(db, action, name, { mission: name });
    if (verdict.decision !== "ALLOW")
      blockers.push(action + " denied by policy");
  }
  const git = decide(db, "git.read", "repository", { mission: name });
  if (git.decision !== "ALLOW") blockers.push("git.read denied by policy");
  const mayInspect = blockers.length === 0;
  const parallel = Math.min(g.parallel, p.maxParallel);
  const { waves, criticalPath, minimumWaitMs, serialMinimumWaitMs } =
    dispatchPlan({ ...g, parallel });
  const planLimit = Math.min(loop.maxAttempts, loop.costBudget);
  const intent = db.records.get("requirements/" + name + ".yaml")?.spec;
  if (intent?.status === "BLOCKED" || intent?.ambiguous.length)
    blockers.push("Unresolved high-risk intent");
  if (
    intent?.requirements.some((r: Data) =>
      r.tasks.some((t: string) => !g.tasks.some((a) => a.id === t)),
    )
  )
    blockers.push("Missing required task");
  if (
    loop.maxAttempts > 10 ||
    loop.deadlineMs > 60000 ||
    loop.costBudget > 10 ||
    loop.maxNoProgress > 5
  )
    blockers.push("Loop exceeds runtime limits");
  const decisions = g.tasks.map((t) =>
    decide(db, t.action, t.id, {
      mission: name,
      task: t.id,
      component: t.component,
    }),
  );
  const routing = route({ role: "discovery", effort: "LOW" });
  if (!routing.selected) blockers.push("No eligible inventory executor");
  // A handoff is manual by default. An agent task has its own authorization,
  // which its blockers state. An explicit denial still applies to it.
  if (
    decisions.some(
      ({ decision }, i) =>
        decision !== "ALLOW" &&
        !(decision === "BLOCKED" && isAgentTask(g.tasks[i])),
    )
  )
    blockers.push("Missing capability or denied task");
  const { agentTasks, ...found } = inspectAgents(
    g,
    name,
    p.maxWallMs - p.reserveMs,
    mayInspect ? agents : undefined,
  );
  blockers.push(...found.blockers);
  const contention: string[][] = [];
  for (const [i, t] of g.tasks.entries())
    for (const other of g.tasks.slice(i + 1)) {
      if (writesConflict(t.writes, other.writes))
        contention.push([t.id, other.id]);
    }
  if (
    g.tasks.length > p.maxAttempts ||
    minimumWaitMs + p.reserveMs >= p.maxWallMs ||
    g.tasks.some((t) => t.action === "wait" && (t.ms ?? 0) >= loop.deadlineMs)
  )
    blockers.push("Minimum workload exceeds budget");
  const locks = lock(db, g, name);
  for (const t of g.tasks)
    if (t.technology) {
      const refs =
        db.records.get("documentation/sources/catalog.yaml")?.spec.sources ??
        [];
      const eligible = refs.filter(
        (s: Data) =>
          [s.id, s.technology, s.ecosystem + ":" + s.technology].includes(
            t.technology,
          ) &&
          (!t.component || s.component === t.component) &&
          (!t.version || s.version === t.version),
      );
      if (
        !eligible.length ||
        eligible.some(
          (s: Data) =>
            s.status !== "VERIFIED" || Date.parse(s.expiresAt) <= Date.now(),
        )
      )
        blockers.push("Missing scoped version evidence for " + t.id);
    }
  if (locks.status !== "RESOLVED")
    blockers.push("Unresolved skill or plugin lock");
  return {
    status: blockers.length ? "BLOCKED" : "SIMULATED",
    mission: name,
    parallel,
    waves,
    criticalPath,
    contention,
    blockers,
    ...(agentTasks.length ? { agentTasks } : {}),
    decisions,
    routing: routing.selected,
    locks,
    attemptRange: [g.tasks.length, g.tasks.length * planLimit],
    minimumWaitMs,
    serialMinimumWaitMs,
    upperBoundMs: p.maxWallMs,
    uncertainty:
      "Scheduling and parser duration unknown. No inference or price estimate.",
    policy: p,
  };
}

// The refusal comes first. The rest only describes the plan that was refused.
export function refusedPlan(simulation: ReturnType<typeof simulate>) {
  const { status, blockers, ...refused } = simulation;
  return {
    status,
    reason: blockers[0],
    blockers,
    next: "No mission was planned. Resolve every blocker and plan again with the same mission ID",
    ...refused,
  };
}

export function budget(db: ProjectView & ChangeBuilder, name: string) {
  const path = "operations/budgets/" + name + ".yaml";
  const p = policy(db);
  const started = Date.now();
  function current(): Data {
    return (
      db.records.get(path)?.spec ?? {
        mission: name,
        attempts: {},
        started,
        wallLimitMs: p.maxWallMs,
        capacity: p.maxParallel,
        attemptLimit: p.maxAttempts,
        recoveryReserveMs: p.reserveMs,
        providerCost: null,
        modelTokens: null,
        networkRequests: 0,
        status: "PLANNED",
      }
    );
  }
  // Only a durable operator pause stops the clock. The date of its journal
  // record starts the suspension, including records from earlier builds.
  // A crash records no suspension and keeps consuming the budget.
  function pausedMs(now: number) {
    const record = db.records.get(path);
    const open =
      record?.spec.status === "SUSPENDED"
        ? Math.max(0, now - Date.parse(record.metadata.createdAt))
        : 0;
    return (record?.spec.pausedMs ?? 0) + open;
  }
  function active(now: number) {
    return Math.max(0, now - current().started - pausedMs(now));
  }
  function update(status: string, task?: Task, key?: string, session?: string) {
    const state = current(),
      attempts = { ...state.attempts },
      now = Date.now(),
      paused = pausedMs(now);
    for (const [id, a] of Object.entries<Data>(attempts)) {
      if (
        a.status === "RESERVED" &&
        ((task && a.task === task.id && id !== key) ||
          status === "RECOVERING" ||
          status === "SUSPENDED" ||
          status === "BLOCKED")
      )
        attempts[id] = { ...a, status: "INTERRUPTED", ended: now };
    }
    if (key && task) {
      const prior = attempts[key];
      if (status === "RESERVED") {
        check(
          !prior ||
            (prior.task === task.id &&
              ["RESERVED", "INTERRUPTED"].includes(prior.status)),
          "Attempt already settled",
        );
        if (!prior)
          check(
            Object.keys(attempts).length < state.attemptLimit,
            "No available attempt budget",
          );
        attempts[key] = {
          task: task.id,
          session,
          started: prior?.started ?? now,
          // A paused attempt restarts its work under the same reservation.
          ...(prior?.ended === undefined
            ? {}
            : {
                resumed: now,
                idleMs: (prior.idleMs ?? 0) + Math.max(0, now - prior.ended),
              }),
          status,
          worker: "native-local",
          units: 1,
        };
      } else {
        check(prior?.status === "RESERVED", "Missing reservation");
        attempts[key] = {
          ...prior,
          status,
          ended: now,
          elapsedMs: Math.max(0, now - prior.started - (prior.idleMs ?? 0)),
        };
      }
    }
    const reserved = Object.values<Data>(attempts).filter(
      (a) => a.status === "RESERVED",
    ).length;
    check(reserved <= p.maxParallel, "Concurrent reservation limit");
    return db.change(
      path,
      "Budget",
      "budget-" + name,
      {
        ...state,
        attempts,
        reserved,
        charged: Object.keys(attempts).length,
        elapsedMs: Math.max(0, now - state.started - paused),
        pausedMs: paused,
        status: task ? "ACTIVE" : status,
      },
      "BUDGET_" + status,
    );
  }
  function available(key: string) {
    const s = current();
    return (
      (s.attempts[key] || Object.keys(s.attempts).length < s.attemptLimit) &&
      active(Date.now()) + p.reserveMs < p.maxWallMs
    );
  }
  return {
    current,
    update,
    available,
    paused: () => pausedMs(Date.now()),
    remaining: () => {
      const s = current();
      return Math.max(
        0,
        s.wallLimitMs - s.recoveryReserveMs - active(Date.now()),
      );
    },
  };
}
