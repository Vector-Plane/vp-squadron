import { schedule } from "../graph/index.js";
import type { Data } from "../domain/record.js";

import type { State, Item, Sprint } from "./contracts.js";
export function requirePlan(
  ok: unknown,
  message: string,
  statusCode = 409,
): asserts ok {
  if (!ok) throw Object.assign(new Error(message), { statusCode });
}
// Entry to verification requires a qualified reviewer. The current project has
// no issuer of such approvals. Do not accept a claimed grade from the UI.
const transitions: Record<State, State[]> = {
  backlog: ["specification", "blocked", "canceled"],
  specification: ["planning", "blocked", "canceled"],
  planning: ["ready", "specification", "blocked", "canceled"],
  ready: ["in_progress", "planning", "blocked", "canceled"],
  in_progress: ["review", "failed", "blocked"],
  review: ["in_progress", "blocked", "failed"],
  verification: ["blocked", "failed"],
  harness_e2e: ["blocked", "failed"],
  done: ["reopened"],
  failed: ["reopened", "canceled"],
  blocked: ["reopened", "canceled"],
  canceled: ["reopened"],
  reopened: ["specification", "blocked", "canceled"],
};
const editable = new Set<State>([
  "backlog",
  "specification",
  "planning",
  "reopened",
]);
const fields = [
  "title",
  "points",
  "sprint",
  "parent",
  "depends",
  "evidence",
  "acceptance",
] as const;
export function createItem(
  input: Data,
  now: string,
  source: Item["source"],
): Item {
  return {
    key: input.key,
    title: input.title.trim(),
    type: input.type,
    state: "backlog",
    owner: "local-operator",
    source,
    parent: input.parent ?? null,
    depends: input.depends ?? [],
    sprint: input.sprint ?? null,
    points: input.points ?? null,
    acceptance: input.acceptance?.trim() ?? input.title.trim(),
    evidence: input.evidence ?? null,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
  };
}
export class Backlog {
  constructor(
    readonly items: Map<string, Item>,
    readonly sprints: Map<string, Sprint>,
    readonly evidence: Set<string>,
  ) {}
  blockers(item: Item) {
    return item.depends.filter((k) => this.items.get(k)?.state !== "done");
  }
  editable(item: Item) {
    return editable.has(item.state);
  }
  moves(item: Item) {
    return transitions[item.state].filter(
      (to) => to !== "in_progress" || !this.blockers(item).length,
    );
  }
  insert(item: Item) {
    requirePlan(!this.items.has(item.key), "Item key is already in use");
    this.items.set(item.key, item);
  }
  revise(input: Data, now: string) {
    const prior = this.items.get(input.key);
    requirePlan(
      prior && prior.owner === "local-operator",
      "Unknown item or ownership conflict",
    );
    let item: Item;
    if (input.action === "edit") {
      requirePlan(
        this.editable(prior),
        "Return to planning before changing scope",
      );
      const changes = Object.fromEntries(
        fields
          .filter((k) => Object.hasOwn(input, k))
          .map((k) => [
            k,
            typeof input[k] === "string" ? input[k].trim() : input[k],
          ]),
      );
      item = { ...prior, ...changes };
      requirePlan(
        JSON.stringify(item) !== JSON.stringify(prior),
        "Provide a changed field",
        400,
      );
    } else {
      requirePlan(
        this.moves(prior).includes(input.to),
        "Transition blocked by lifecycle, dependency or independent gate",
      );
      item = { ...prior, state: input.to };
      if (item.state === "in_progress") item.startedAt ??= now;
      if (item.state === "reopened") {
        item.startedAt = null;
        item.finishedAt = null;
        item.evidence = null;
      }
    }
    this.items.set(item.key, item);
    return item;
  }
  sprint(input: Data) {
    const { key, title, start, end, capacity, method } = input;
    const prior = this.sprints.get(key);
    requirePlan(
      input.action === "retro" ? !!prior : !prior,
      "Sprint key conflict",
    );
    const result: Sprint = prior
      ? { ...prior, note: input.note.trim() }
      : { key, title: title.trim(), start, end, capacity, method, note: null };
    this.sprints.set(key, result);
    return result;
  }
  inspect(parallel: number) {
    requirePlan(
      this.items.size <= 100 && this.sprints.size <= 50,
      "Planning limit reached",
    );
    for (const s of this.sprints.values()) {
      const valid = (d: string) =>
        Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().slice(0, 10) === d;
      requirePlan(
        valid(s.start) &&
          valid(s.end) &&
          s.start <= s.end &&
          s.end >= "1970-01-01",
        "Invalid sprint date range",
        400,
      );
    }
    const tasks = Array.from(this.items.values()).map((item) => {
      requirePlan(
        !["verification", "harness_e2e", "done"].includes(item.state) &&
          item.finishedAt === null,
        "Independent verification issuer unavailable",
      );
      requirePlan(
        !item.sprint || this.sprints.has(item.sprint),
        "Unknown sprint",
      );
      requirePlan(
        !item.evidence || this.evidence.has(item.evidence),
        "Unknown evidence",
      );
      const path = new Set([item.key]);
      let key = item.parent;
      while (key) {
        const parent = this.items.get(key);
        requirePlan(
          parent && !path.has(key),
          "Invalid hierarchy or unknown parent",
        );
        path.add(key);
        key = parent.parent;
      }
      return {
        id: item.key,
        depends: item.depends,
        writes: [],
        action: "inventory" as const,
        acceptance: item.acceptance,
      };
    });
    try {
      const result = schedule({ tasks, parallel });
      return { waves: result.waves, criticalPath: result.criticalPath ?? [] };
    } catch {
      throw Object.assign(new Error("Cycle or missing dependency"), {
        statusCode: 409,
      });
    }
  }
}

export function measure(items: Item[]) {
  const work = items.filter((item) => item.state !== "canceled");
  const estimated = work.filter((item) => item.points !== null);
  const complete = work.filter((item) => item.state === "done");
  const sum = (rows: Item[]) =>
    rows.reduce((v, row) => v + (row.points ?? 0), 0);
  const mean = (values: number[]) =>
    values.length
      ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
      : null;
  const elapsed = (key: "createdAt" | "startedAt") =>
    mean(
      complete.flatMap((item) =>
        item.finishedAt && item[key]
          ? [Date.parse(item.finishedAt) - Date.parse(item[key])]
          : [],
      ),
    );
  const counts: Partial<Record<State, number>> = {};
  for (const item of work) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return {
    count: work.length,
    done: complete.length,
    points: sum(estimated),
    unestimated: work.length - estimated.length,
    burnup: sum(complete),
    remaining: sum(estimated) - sum(complete),
    leadMs: elapsed("createdAt"),
    cycleMs: elapsed("startedAt"),
    counts,
  };
}
