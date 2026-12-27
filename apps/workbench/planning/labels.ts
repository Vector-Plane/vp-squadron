import type { ItemType, State } from "../../../src/planning/contracts";

export const words: Record<ItemType | State, [string, string]> = {
  backlog: ["Backlog", "Backlog"],
  specification: ["Specification", "Especificação"],
  planning: ["Planning", "Planejamento"],
  ready: ["Ready", "Pronto"],
  in_progress: ["In progress", "Em andamento"],
  review: ["Review", "Revisão"],
  verification: ["Verification", "Verificação"],
  harness_e2e: ["E2E harness", "Harness E2E"],
  done: ["Done", "Concluído"],
  blocked: ["Blocked", "Bloqueado"],
  failed: ["Failed", "Falhou"],
  canceled: ["Canceled", "Cancelado"],
  reopened: ["Reopened", "Reaberto"],
  release: ["Release", "Versão"],
  epic: ["Epic", "Épico"],
  feature: ["Feature", "Funcionalidade"],
  story: ["Story", "História"],
  task: ["Task", "Tarefa"],
  bug: ["Bug", "Defeito"],
};
export function locale(pt: boolean) {
  const t = (en: string, br: string) => (pt ? br : en);
  const name = (state: ItemType | State) => words[state][pt ? 1 : 0];
  const date = (at: string) =>
    new Date(at).toLocaleString(pt ? "pt-BR" : "en", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  const day = (at: string) =>
    new Date(at).toLocaleDateString(pt ? "pt-BR" : "en", {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  return { t, name, date, day };
}
