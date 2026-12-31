import { isAgentTask } from "../domain/execution.js";
import type { Data } from "../domain/record.js";
import type { Graph, Task } from "../graph/index.js";
import type { Journal } from "../storage/journal.js";
import {
  firstSquad,
  identityPath,
  recorded,
  type Area,
  type Member,
} from "./identity.js";

const folders: [Area, RegExp][] = [
  ["QA", /^(tests?|specs?|e2e|qa|__tests__)$/],
  ["DOCS", /^(docs?|documentation|readme|changelog)$/],
  ["INFRA", /^(infra|infrastructure|deploy|docker|k8s|terraform|ci|\.github)$/],
  ["DATA", /^(db|database|migrations?|sql|data)$/],
  ["FRONT_END", /^(web|ui|frontend|front-end|components|pages|styles)$/],
  ["BACK_END", /^(api|server|backend|back-end|services)$/],
];
const files: [Area, RegExp][] = [
  ["QA", /\.(test|spec)\.\w+$/],
  ["DOCS", /\.(md|mdx|rst|adoc)$/],
  ["INFRA", /(\.tf|(^|\/)dockerfile)$/],
  ["DATA", /\.sql$/],
  ["FRONT_END", /\.(tsx|jsx|css|scss|html|vue|svelte)$/],
];
function areaOfPath(path: string): Area | undefined {
  const name = path.toLowerCase();
  const byFile = files.find(([, form]) => form.test(name));
  if (byFile) return byFile[0];
  for (const part of name.split("/").reverse()) {
    const found = folders.find(([, form]) => form.test(part));
    if (found) return found[0];
  }
}
// What the plan says that the task touches. Null when no area holds more than
// half of its paths.
export function areaOf(task: Task): Area | null {
  const paths = isAgentTask(task) ? task.agent.paths : task.writes;
  const seen = paths.map(areaOfPath);
  return (
    seen.find(
      (area) => area && seen.filter((a) => a === area).length * 2 > seen.length,
    ) ?? null
  );
}

// States between the choice of an executor and the end of the attempt.
const underWay = new Set([
  ...["ASSIGNED", "IN_PROGRESS", "RETRYING", "IMPLEMENTED"],
  ...["REVIEWING", "REMEDIATING", "VERIFYING", "VERIFIED"],
]);
// A held task waits for the operator and leaves its person free.
export const isUnderWay = ({ state, hold }: Data) =>
  underWay.has(state) && !hold;

interface Desk {
  active: Set<string>;
  // Blocked or waiting for the operator.
  open: Set<string>;
}
// Who has each task, read from the order in which the tasks started. A task
// gets a person at its start and keeps it. It changes only if it stopped and
// that person has another task when it goes on. Later changes of the squad
// move nobody.
export function crew({ events }: Pick<Journal, "events">) {
  let now = firstSquad({ events }).members;
  const people = new Map(now.map((m) => [m.id, m]));
  const given = new Map<string, string>();
  const graphs = new Map<string, Graph>();
  const loads = new Map<string, Map<string, number>>();
  const desks = new Map<string, Desk>();
  const desk = (id: string) => {
    const found = desks.get(id) ?? { active: new Set(), open: new Set() };
    desks.set(id, found);
    return found;
  };
  const choose = (mission: string, { task: id, role }: Data) => {
    const graph = graphs.get(mission);
    const task = graph?.tasks.find((t) => t.id === id);
    if (!graph || !task) return;
    const prior =
      role === "reviewer" || role === "verifier" ? earlier(graph, task) : [];
    const barred = new Set(prior.map((t) => given.get(mission + "/" + t)));
    const load = loads.get(mission) ?? new Map<string, number>();
    loads.set(mission, load);
    const area = areaOf(task);
    // Lower is better, in this order. A mission that was cut off can still
    // hold somebody, which only matters when nobody else is free.
    const cost = (m: Member) => [
      desk(m.id).active.size,
      desk(m.id).open.size,
      load.get(m.id) ?? 0,
      area && m.area === area ? 0 : 1,
    ];
    const [first] = now
      .filter(
        (m) =>
          !barred.has(m.id) &&
          ![...desk(m.id).active].some((t) => t.startsWith(mission + "/")),
      )
      .map((m) => ({ id: m.id, cost: cost(m) }))
      .sort((a, b) => {
        const i = a.cost.findIndex((n, k) => n !== b.cost[k]);
        return i < 0 ? 0 : a.cost[i] - b.cost[i];
      });
    if (first) load.set(first.id, (load.get(first.id) ?? 0) + 1);
    return first?.id;
  };
  for (const { spec } of events) {
    const { path, record } = spec;
    if (path === identityPath) {
      now = recorded(record.spec)?.members ?? now;
      for (const m of now) people.set(m.id, m);
      continue;
    }
    if (!path.startsWith("missions/")) continue;
    const [, mission, kind] = path.split("/");
    if (record.kind === "DAG") graphs.set(mission, record.spec as Graph);
    if (kind !== "tasks") continue;
    const key = mission + "/" + record.spec.task;
    const before = given.get(key);
    if (before) {
      desk(before).active.delete(key);
      desk(before).open.delete(key);
    }
    const active = isUnderWay(record.spec);
    const person =
      active && (!before || desk(before).active.size)
        ? choose(mission, record.spec)
        : before;
    if (person) given.set(key, person);
    else given.delete(key);
    if (person && active) desk(person).active.add(key);
    else if (person && record.spec.state !== "COMPLETED")
      desk(person).open.add(key);
  }
  return { given, people };
}
// Every task that this one depends on, direct or not.
function earlier(graph: Graph, task: Task) {
  const found = new Set<string>();
  const visit = ({ depends }: Task) => {
    for (const id of depends) {
      if (found.has(id)) continue;
      found.add(id);
      const before = graph.tasks.find((t) => t.id === id);
      if (before) visit(before);
    }
  };
  visit(task);
  return [...found];
}
