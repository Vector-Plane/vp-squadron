import { entry, type Data } from "../domain/record.js";
import {
  type Graph,
  dispatchPlan,
  type Task,
  writesConflict,
} from "../graph/index.js";
import { check, digest } from "../policies/files.js";
import { policy, decide } from "../governance/index.js";
import type { ProjectView, ChangeBuilder } from "../domain/journal.js";
import { route } from "../agents/index.js";
import { inventory, skillPin } from "../skills/registry.js";
import { pluginPin } from "../plugins/registry.js";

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

export function simulate(db: ProjectView, g: Graph, loop: Data, name: string) {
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
  if (decisions.some((d) => d.decision !== "ALLOW"))
    blockers.push("Missing capability or denied task");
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
