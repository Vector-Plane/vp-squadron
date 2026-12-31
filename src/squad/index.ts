import { runs } from "../domain/continuity.js";
import type { Data } from "../domain/record.js";
import type { Graph } from "../graph/index.js";
import type { Journal } from "../storage/journal.js";
import { areaOf, crew, isUnderWay } from "./crew.js";
import { identity, type Area, type Member } from "./identity.js";

export interface TaskPerson {
  // Null until the task starts, or when the squad has too few people.
  person: string | null;
  area: Area | null;
  // Only of a recorded agent run. The model is the one asked for until the run
  // reports the one it used.
  program?: string;
  model?: string;
}
interface Place {
  rank: number;
  at: { mission: string; task: string };
}
interface ShownTask {
  id: string;
  activeUntil: number | null;
}
const word = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9][\w.-]{0,63}$/.test(v) ? v : undefined;

// How strongly a task keeps its person at the desk. Lower wins, null is free.
function rank(mission: string, task: ShownTask, record: Data) {
  if (task.activeUntil) return 0;
  if (mission === "FINISHED" || record.state === "COMPLETED") return null;
  return mission === "RUNNING" && isUnderWay(record) ? 1 : 2;
}

// The squad, who has each task and where each person is, from one calculation.
export function squadView<
  M extends { id: string; state: string; tasks: ShownTask[] },
>(db: Pick<Journal, "events" | "records">, missions: M[]) {
  type Shown = M["tasks"][number] & TaskPerson;
  const { version, squad } = identity(db);
  const { given, people } = crew(db);
  const places = new Map<string, Place>();
  const seen = missions.map(
    (mission): Omit<M, "tasks"> & { tasks: Shown[] } => {
      const base = "missions/" + mission.id + "/";
      const spec = (path: string): Data => db.records.get(path)?.spec ?? {};
      const plan = (spec(base + "dag.yaml") as Partial<Graph>).tasks ?? [];
      const tasks = mission.tasks.map((task): Shown => {
        const record = spec(base + "tasks/" + task.id + ".yaml");
        const planned = plan.find((t) => t.id === task.id);
        const person = given.get(mission.id + "/" + task.id) ?? null;
        const mine = rank(mission.state, task, record);
        if (person && mine !== null) {
          const before = places.get(person);
          if (!before || mine < before.rank)
            places.set(person, {
              rank: mine,
              at: { mission: mission.id, task: task.id },
            });
        }
        const run = spec(runs + record.run + ".yaml");
        const program = word(run.agent),
          model = word(run.modelsReported?.[0] ?? run.model);
        return {
          ...task,
          ...{ person, area: planned ? areaOf(planned) : null },
          ...(program ? { program } : {}),
          ...(model ? { model } : {}),
        };
      });
      return { ...mission, tasks };
    },
  );
  const members = new Set(squad.members.map((m) => m.id));
  const named = new Set(seen.flatMap((m) => m.tasks.map((t) => t.person)));
  const shown = (former: boolean) => (m: Member) => ({
    ...m,
    ...{ at: places.get(m.id)?.at ?? null, former },
  });
  return {
    squad: {
      ...{ version, name: squad.name, operator: squad.operator },
      members: [
        ...squad.members.map(shown(false)),
        // Who left keeps the name on the tasks that they had.
        ...[...people.values()]
          .filter((m) => named.has(m.id) && !members.has(m.id))
          .map(shown(true)),
      ],
    },
    missions: seen,
  };
}
