import { human } from "./labels";
import { areaName, personOf, plateArea } from "./squad";
import type { Mission, Task, View } from "./types";

// What the record says about the tasks of a mission, in words. The board of the
// Plan page and the room read it from here, so both always agree. Nothing is
// guessed: an unknown state stays unknown.
export type Mood =
  | "active"
  | "waiting"
  | "unconfirmed"
  | "blocked"
  | "failed"
  | "done"
  | "empty"
  | "unknown";
export type Kind =
  "inventory" | "digest" | "wait" | "agent" | "manual" | "other";
export type Column = "todo" | "doing" | "waiting" | "stuck" | "done" | "off";
export interface Station {
  id: string;
  name: string;
  action: string;
  state: string;
  mood: Mood;
  kind: Kind;
  column: Column;
  // One sentence about the work, then what the service recorded about it.
  headline: string;
  // More about why it waits: the recorded reason, or the tasks that come first.
  reason?: string;
  owner: string;
  who: string;
  // The member of the squad who has this task, and the area. Both are empty
  // when nobody told them. `hint`: it is only the area that the member prefers.
  person: string;
  area: string;
  hint: boolean;
  spent: string;
  facts: [label: string, value: string][];
  // Position in the named steps. Null when the state does not tell it.
  step: number | null;
  // The state as the service writes it.
  code: string;
  // What this task waits for, and the tasks that have to end first.
  needs: string;
  by: string[];
  // When this state began. Zero when nobody told this screen.
  began: number;
}
// One colour for each mood, bright enough for dark text.
export const colors: Record<Mood, string> = {
  active: "#22c5dc",
  waiting: "#8fb9f2",
  unconfirmed: "#a9adb3",
  blocked: "#f0b44c",
  failed: "#f2707a",
  done: "#7bc7a6",
  empty: "#80868d",
  unknown: "#a9adb3",
};

// The words on the screens. Each one comes from a value of the service. A
// missing value leaves its line out, and an unknown code says only that.
type Words = [en: string, pt: string];
export const columns: [Column, en: string, pt: string][] = [
  ["todo", "To do", "A fazer"],
  ["doing", "In progress", "Em andamento"],
  ["waiting", "Waiting or review", "Espera ou revisão"],
  ["stuck", "Blocked", "Bloqueada"],
  ["done", "Completed", "Concluída"],
];
// One rule for the board on the wall and for the numbers under the picture.
export function columnOf(task: Pick<Task, "state" | "waits">): Column {
  switch (task.state) {
    case "PENDING":
    case "READY":
    case "ASSIGNED":
      return ["OWNER", "REVIEWER"].includes(task.waits?.for ?? "")
        ? "waiting"
        : "todo";
    case "IN_PROGRESS":
    case "REMEDIATING":
      return "doing";
    case "RETRYING":
    case "IMPLEMENTED":
    case "REVIEWING":
    case "VERIFYING":
      return "waiting";
    case "BLOCKED":
    case "ESCALATED":
    case "FAILED":
    case "REJECTED":
      return "stuck";
    case "VERIFIED":
    case "COMPLETED":
      return "done";
    default:
      return "off";
  }
}
export const steps: Words[] = [
  ["Assigned", "Atribuída"],
  ["In progress", "Em andamento"],
  ["Review", "Revisão"],
  ["Verification", "Verificação"],
  ["Completed", "Concluída"],
];
export const stepOf: Record<string, number> = {
  ASSIGNED: 0,
  IN_PROGRESS: 1,
  REMEDIATING: 1,
  RETRYING: 1,
  IMPLEMENTED: 2,
  REVIEWING: 2,
  VERIFYING: 3,
  VERIFIED: 3,
  COMPLETED: 4,
};
// The plan gives an agent task the implementer role. Without it, a handoff is
// work that a person does.
export const kindOf = (task: Task): Kind =>
  task.action === "handoff"
    ? task.role === "implementer"
      ? "agent"
      : "manual"
    : ["inventory", "digest", "wait"].includes(task.action)
      ? (task.action as Kind)
      : "other";
const doing: Record<Kind, Words> = {
  inventory: ["Counting the project files", "Contando os arquivos do projeto"],
  digest: [
    "Checking whether the content changed",
    "Conferindo se o conteúdo mudou",
  ],
  wait: ["Waiting for the planned time", "Esperando o tempo programado"],
  agent: ["Agent working on the task", "Agente trabalhando na tarefa"],
  manual: ["Work for a person", "Trabalho para uma pessoa"],
  other: ["Task in progress", "Tarefa em andamento"],
};
// A built-in check completes only when its result matches the record.
const finished: Record<Kind, Words> = {
  inventory: ["The count matches the record", "A contagem confere"],
  digest: ["The content matches the record", "O conteúdo confere"],
  wait: ["The planned time passed", "O tempo programado passou"],
  agent: ["Agent task completed", "Tarefa do agente concluída"],
  manual: ["Task completed", "Tarefa concluída"],
  other: ["Task completed", "Tarefa concluída"],
};
const states: Record<string, Words> = {
  PENDING: ["Not started", "Ainda não começou"],
  READY: ["Ready to start", "Pronta para começar"],
  ASSIGNED: ["About to start", "Prestes a começar"],
  RETRYING: ["Preparing another attempt", "Preparando nova tentativa"],
  IMPLEMENTED: ["Work done, not reviewed yet", "Feita, ainda sem revisão"],
  REVIEWING: ["In review", "Em revisão"],
  VERIFYING: ["Checking the result", "Conferindo o resultado"],
  BLOCKED: ["Stopped", "Parada"],
  ESCALATED: ["Sent to somebody with authority", "Enviada a quem decide"],
  FAILED: ["Ended with a failure", "Terminou com falha"],
  REJECTED: ["The result was refused", "O resultado foi recusado"],
  CANCELLED: ["Cancelled", "Cancelada"],
};
// The same states in one or two words.
const brief: Record<string, Words> = {
  READY: ["Ready", "Pronta"],
  ASSIGNED: ["Assigned", "Atribuída"],
  RETRYING: ["Trying again", "Nova tentativa"],
  IMPLEMENTED: ["Not reviewed yet", "Ainda sem revisão"],
  REVIEWING: ["In review", "Em revisão"],
  REMEDIATING: ["Being corrected", "Em correção"],
  VERIFYING: ["Being checked", "Em conferência"],
  VERIFIED: ["Verified", "Verificada"],
  REJECTED: ["Refused", "Recusada"],
  ESCALATED: ["Escalated", "Escalada"],
  CANCELLED: ["Cancelled", "Cancelada"],
  implementer: ["Implementer", "Implementador"],
  handoff: ["Handoff", "Repasse"],
};
// A code that has no words here never reaches the page.
export function worded(code: string, pt: boolean) {
  const words = Object.hasOwn(brief, code) ? brief[code][pt ? 1 : 0] : null;
  const known = words ?? human(code, pt);
  return known === code ? (pt ? "Desconhecido" : "Unknown") : known;
}
const why: Record<string, Words> = {
  QUESTION: ["A question has no answer yet", "Falta responder uma pergunta"],
  REJECTED: ["The operator refused it", "O operador recusou"],
  COST_NOT_SETTLED: ["A cost is not settled", "Falta acertar um custo"],
  COST_CEILING: ["The cost limit was reached", "Chegou ao limite de custo"],
  BUDGET_USED: ["The budget was used up", "O orçamento acabou"],
  DEADLINE: ["The time limit was reached", "O prazo acabou"],
  ATTEMPTS_USED: ["No attempts are left", "As tentativas acabaram"],
  POLICY_DENIED: ["The policy does not allow it", "A política não permite"],
  LOGIN_LEAKED: ["A login was exposed", "Um acesso ficou exposto"],
  CONSENT_MISSING: ["Consent is missing", "Falta o consentimento"],
  REQUEST_NOT_APPROVED: ["The request is not approved", "Pedido sem aprovação"],
  AGENT_UNAVAILABLE: ["No agent is available", "Nenhum agente disponível"],
  AGENT_LIMIT: [
    "The agent is at its call limit",
    "Agente no limite de chamadas",
  ],
  AGENT_FAILED: ["The agent failed", "O agente falhou"],
  OUT_OF_SCOPE: ["It left its scope", "Saiu do escopo"],
  INPUT_NOT_USABLE: ["An input cannot be used", "Uma entrada não serve"],
  RESULT_DIFFERS: ["The result differs", "O resultado não confere"],
  DOCS_MISSING: ["Documentation is missing", "Falta documentação"],
  MANUAL_STEP: ["A person has to act", "Depende de uma pessoa"],
  INTERRUPTED: ["The work was interrupted", "O trabalho foi interrompido"],
  LOW_DISK: ["The disk is almost full", "Pouco espaço em disco"],
  PAUSING: ["The mission is pausing", "A missão está pausando"],
  CHAT_OFFERED: [
    "Not handed to the editor chat yet",
    "Falta entregar ao chat do editor",
  ],
  IN_EDITOR: [
    "The work is in the editor chat",
    "O trabalho está no chat do editor",
  ],
  OTHER: ["Another reason", "Outro motivo"],
};
function reasonOf(code: string, pt: boolean, mission: Mission) {
  // A pending handover remains in the record after a mission-wide stop.
  const continuity = mission.continuity;
  if (
    pt &&
    code === "CHAT_OFFERED" &&
    (mission.state === "BLOCKED" ||
      continuity?.resumeRefusal === "TASK_BLOCKED" ||
      continuity?.resumeRefusal === "CHECKPOINT" ||
      continuity?.nextAction === "REVIEW_BLOCKER")
  )
    return "Ainda não entregue ao chat do editor";
  return (Object.hasOwn(why, code) ? why[code] : why.OTHER)[pt ? 1 : 0];
}
const waitsFor: Record<string, Words> = {
  OWNER: ["Waits for the owner", "Espera o dono decidir"],
  REVIEWER: ["Waits for someone to read the diff", "Aguarda leitura do diff"],
  DEPENDENCY: ["Waits for another task", "Espera outra tarefa"],
  LOCK: ["Waits for a shared resource", "Espera um recurso em uso"],
  AGENT: ["Waits for the agent to answer", "Espera a resposta do agente"],
  SLOT: ["Waits for a free slot", "Espera uma vaga"],
  MISSION: ["The mission is not running", "A missão não está rodando"],
};
const inEditor: Words = [
  "Waits for the owner in the editor",
  "Espera o dono no editor",
];
const settled = (task: Task) => ["done", "stuck"].includes(columnOf(task));
// The mission stopped, but this task has something of its own to tell.
const begun = (task: Task) =>
  task.waits?.for === "MISSION" &&
  ["RETRYING", "IMPLEMENTED", "REVIEWING", "VERIFYING"].includes(task.state);

export function headline(
  task: Task,
  kind: Kind,
  confirmed: boolean,
  pt: boolean,
) {
  const say = (words: Words) => words[pt ? 1 : 0];
  if (columnOf(task) === "done") return say(finished[kind]);
  if (["IN_PROGRESS", "REMEDIATING"].includes(task.state))
    return confirmed
      ? say(doing[kind])
      : say(["No session confirms it now", "Nenhuma sessão confirma agora"]);
  if (task.blocked && columnOf(task) === "stuck")
    return task.blocked !== "OTHER" && Object.hasOwn(why, task.blocked)
      ? say(why[task.blocked])
      : say(["Stopped for another reason", "Parada por outro motivo"]);
  if (task.waits && !settled(task) && !begun(task))
    return task.waits.for === "OWNER" && task.waits.why === "IN_EDITOR"
      ? say(inEditor)
      : Object.hasOwn(waitsFor, task.waits.for)
        ? say(waitsFor[task.waits.for])
        : say(["Waiting", "Em espera"]);
  return say(states[task.state] ?? ["Unknown state", "Estado desconhecido"]);
}
// The tasks that come first. One is named, and more are counted.
const listed = (by: string[], pt: boolean, names: boolean) =>
  names && by.length === 1
    ? by[0]
    : by.length +
      (pt
        ? by.length > 1
          ? " tarefas"
          : " tarefa"
        : by.length > 1
          ? " tasks"
          : " task");
function moreAbout(task: Task, pt: boolean, names: boolean, mission: Mission) {
  const { waits } = task;
  // The headline of a task in progress is about its work, not about a wait.
  if (!waits || settled(task)) return "";
  if (["IN_PROGRESS", "REMEDIATING"].includes(task.state)) return "";
  return [
    begun(task) && waitsFor.MISSION[pt ? 1 : 0],
    waits.why && reasonOf(waits.why, pt, mission),
    waits.by?.length &&
      (pt ? "Depois de " : "After ") + listed(waits.by, pt, names),
  ]
    .filter(Boolean)
    .join(" · ");
}
const clock = (at: number | string, pt: boolean, seconds = false) =>
  new Date(at).toLocaleTimeString(pt ? "pt-BR" : "en", {
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });

// What the service recorded about one task, the most useful first. Paths,
// commands and texts of the project never reach the television.
export function factsOf(
  view: View,
  mission: Mission,
  task: Task,
  mood: Mood,
  kind: Kind,
  pt: boolean,
  names: boolean,
): [label: string, value: string][] {
  const t = (en: string, br: string) => (pt ? br : en);
  const facts: [string, string][] = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value) facts.push([label, value]);
  };
  const cause = task.waits?.why;
  if (cause && !settled(task))
    add(t("Reason", "Motivo"), reasonOf(cause, pt, mission));
  if (begun(task)) add(t("Reason", "Motivo"), waitsFor.MISSION[pt ? 1 : 0]);
  const own = mission.tasks.filter((x) => task.depends.includes(x.id)),
    open = own.filter((x) => columnOf(x) !== "done").map((x) => x.id),
    by = task.waits?.by ?? open;
  if (by.length && !settled(task))
    add(t("Waits for", "Espera por"), listed(by, pt, names));
  if (task.checks)
    add(
      task.checks.of === "DELIVERY"
        ? t("Delivery", "Entrega")
        : t("Checks", "Verificações"),
      task.checks.passed +
        t(" passed", " ok") +
        " · " +
        task.checks.failed +
        t(" failed", " com falha"),
    );
  const continuity = mission.continuity;
  const next = continuity?.nextAction;
  const canSuggest =
    next !== "AWAIT_EXPLICIT_RESUME" ||
    (mission.resumeAllowed === true &&
      mission.state === "SUSPENDED" &&
      continuity?.schemaVersion === 1 &&
      continuity.resumeRefusal === null &&
      continuity.unresolvedCommands === 0);
  if (columnOf(task) === "stuck" && next && next !== "UNKNOWN" && canSuggest)
    add(t("Next step", "Próximo passo"), worded(next, pt));
  if (task.attempt)
    add(
      t("Attempt", "Tentativa"),
      task.attempt +
        (mission.maxAttempts ? t(" of ", " de ") + mission.maxAttempts : ""),
    );
  const files = view.project?.files;
  if (["inventory", "digest"].includes(kind) && typeof files === "number")
    add(
      t("Project files", "Arquivos do projeto"),
      files.toLocaleString(pt ? "pt-BR" : "en"),
    );
  if (kind === "wait" && mood === "active" && task.activeUntil)
    add(t("Ends by", "Termina até"), clock(task.activeUntil, pt, true));
  if (["agent", "manual"].includes(kind) && task.resources)
    add(t("Areas it may change", "Áreas que pode mudar"), "" + task.resources);
  if (["VERIFIED", "BLOCKED", "STALE"].includes(task.documentation))
    add(t("Documentation", "Documentação"), worded(task.documentation, pt));
  if (own.length && !open.length)
    add(
      t("Tasks before it", "Tarefas anteriores"),
      own.length + t(" done", " ok"),
    );
  const saved = view.checkpoints?.find((c) => c.mission === mission.id);
  if (mood === "done" && saved?.at)
    add(t("Mission saved at", "Missão salva às"), clock(saved.at, pt));
  return facts;
}
export function span(ms: number) {
  const m = Math.floor(ms / 60000);
  return m < 1
    ? "< 1 min"
    : m < 60
      ? m + " min"
      : Math.floor(m / 60) + " h " + (m % 60) + " min";
}

// An older service does not say when a state began. This screen remembers when
// it first saw each one, and whether it saw the change itself.
interface Seen {
  state: string;
  at: number;
  change: boolean;
}
export type Memory = Map<string, Seen>;
export function remember(old: Memory, view: View): Memory {
  const at = Date.parse(view.at),
    next: Memory = new Map();
  for (const m of view.missions)
    for (const { id, state } of m.tasks) {
      const key = m.id + "/" + id,
        known = old.get(key);
      next.set(
        key,
        known?.state === state ? known : { state, at, change: !!known },
      );
    }
  return next;
}
function judge(mission: Mission, task: Task, now: number, live: boolean): Mood {
  switch (task.state) {
    case "IN_PROGRESS":
    case "REMEDIATING":
      return live &&
        mission.state === "RUNNING" &&
        (task.activeUntil ?? 0) > now
        ? "active"
        : "unconfirmed";
    case "BLOCKED":
    case "ESCALATED":
      return "blocked";
    case "FAILED":
    case "REJECTED":
      return "failed";
    case "COMPLETED":
    case "VERIFIED":
      return "done";
    // The record says that the task waits. It does not say that somebody works.
    case "IMPLEMENTED":
    case "REVIEWING":
    case "VERIFYING":
    case "RETRYING":
      return "waiting";
    case "PENDING":
    case "READY":
    case "ASSIGNED":
      return columnOf(task) === "waiting" ? "waiting" : "empty";
    case "CANCELLED":
      return "empty";
    default:
      return "unknown";
  }
}
// The names that the service gives to its workers are not names for people.
const engines: Record<string, [string, string]> = {
  "native-local": ["Local engine", "Motor local"],
  claude: ["Claude", "Claude"],
  codex: ["Codex", "Codex"],
};
const named = (value: string, pt: boolean) =>
  engines[value]?.[pt ? 1 : 0] ?? human(value, pt);
const working = ["IN_PROGRESS", "REMEDIATING"];
const urgent = ["BLOCKED", "FAILED", "SUSPENDED"];
export function focus(missions: Mission[]) {
  return (
    missions.find((m) => m.state === "RUNNING") ??
    missions.find((m) => urgent.includes(m.state) && !m.failure?.seen) ??
    missions[0]
  );
}
export const missionMood = (state: string): Mood =>
  state === "RUNNING"
    ? "active"
    : state === "FAILED"
      ? "failed"
      : urgent.includes(state)
        ? "blocked"
        : ["COMPLETED", "VERIFIED", "FINISHED"].includes(state)
          ? "done"
          : "empty";

// Every task of the mission. `live`: the data is current. `names`: the names of
// tasks and owners may be shown.
export function stationsOf(
  view: View,
  mission: Mission,
  live: boolean,
  now: number,
  pt: boolean,
  names: boolean,
  memory: Memory = new Map(),
): Station[] {
  const at = Date.parse(view.at);
  return mission.tasks.map((task, i): Station => {
    const mood = judge(mission, task, now, live),
      kind = kindOf(task),
      id = mission.id + "/" + task.id,
      seen = memory.get(id),
      told = task.since ? Date.parse(task.since) : NaN;
    const began = Number.isFinite(told) ? told : seen?.change ? seen.at : 0;
    // Both times come from the service, so the clock of this screen is no part.
    const least = !began && seen ? at - seen.at : 0;
    const member = personOf(view.squad, task),
      plate = plateArea(task, member);
    return {
      id,
      name: names ? task.id : (pt ? "Estação " : "Station ") + (i + 1),
      action: worded(task.action, pt),
      state:
        mood === "unconfirmed" && working.includes(task.state)
          ? pt
            ? "Sem confirmação"
            : "Unconfirmed"
          : mood === "waiting" &&
              ["IN_PROGRESS", "READY", "PENDING", "ASSIGNED"].includes(
                task.state,
              )
            ? pt
              ? "Em espera"
              : "Waiting"
            : worded(task.state, pt),
      mood,
      kind,
      column: columnOf(task),
      headline: headline(task, kind, mood !== "unconfirmed", pt),
      reason: moreAbout(task, pt, names, mission),
      owner: names && task.owner !== "UNKNOWN" ? task.owner : "",
      who: [
        task.role && task.role !== "UNKNOWN" ? worded(task.role, pt) : "",
        names && task.owner !== "UNKNOWN" ? named(task.owner, pt) : "",
      ]
        .filter(Boolean)
        .join(" · "),
      person: names ? (member?.name ?? "") : "",
      // Without a member and an area of the task, there is nothing to say.
      area: member || plate.declared ? areaName(plate.area, pt) : "",
      hint: !!member && !plate.declared,
      spent: began
        ? span(Math.max(0, at - began))
        : least >= 60000
          ? (pt ? "mais de " : "more than ") + span(least)
          : "",
      facts: factsOf(view, mission, task, mood, kind, pt, names),
      step: stepOf[task.state] ?? null,
      code: task.state,
      needs: ["done", "stuck"].includes(columnOf(task))
        ? ""
        : (task.waits?.for ?? ""),
      by: (task.waits?.by ?? []).map((other) => mission.id + "/" + other),
      began,
    };
  });
}
// The tasks of one column. Completed work only grows, so its newest come first.
export function inColumn(tasks: readonly Station[], column: Column) {
  const list = tasks.filter((s) => s.column === column);
  return column === "done" ? list.sort((a, b) => b.began - a.began) : list;
}
