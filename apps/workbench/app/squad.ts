import type { Squad, SquadMember, Task } from "./types";

const names: Record<string, [string, string]> = {
  FRONT_END: ["Front-End", "Front-End"],
  BACK_END: ["Back-End", "Back-End"],
  QA: ["QA", "QA"],
  DATA: ["Data", "Dados"],
  INFRA: ["Infrastructure", "Infraestrutura"],
  DOCS: ["Documentation", "Documentação"],
  GENERALIST: ["Generalist", "Generalista"],
};
export const areas = Object.keys(names);
export const areaName = (area: string | null | undefined, pt: boolean) =>
  (names[area ?? ""] ?? names.GENERALIST)[pt ? 1 : 0];

export const personOf = (
  squad: Squad | undefined,
  task: Pick<Task, "person">,
): SquadMember | undefined =>
  task.person ? squad?.members.find((m) => m.id === task.person) : undefined;

// The plan says the area of a task. Without it, the preferred one of the person
// is only a hint, so the plate shows it discreetly.
export function plateArea(
  task: Pick<Task, "area"> | undefined,
  member: Pick<SquadMember, "area"> | undefined,
) {
  return task?.area
    ? { area: task.area, declared: true }
    : { area: member?.area ?? "GENERALIST", declared: false };
}
