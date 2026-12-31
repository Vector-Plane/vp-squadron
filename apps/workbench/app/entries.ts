// The menu, and the pages that only search reaches. A page is a reviewed
// surface or one of the two that join several. Each part keeps the permission
// of its own surface, so moving it here shows nothing new.
type Entry = {
  page: string;
  icon: string;
  en: string;
  pt: string;
  // The entry stays while one of these surfaces is allowed.
  uses: string[];
  tabs?: [surface: string, en: string, pt: string][];
};
export const entries: Entry[] = [
  {
    page: "overview",
    icon: "overview",
    en: "Missions",
    pt: "Missões",
    uses: ["overview"],
  },
  {
    page: "pipeline",
    icon: "pipeline",
    en: "Plan",
    pt: "Plano",
    uses: ["pipeline", "agile"],
    tabs: [
      ["pipeline", "Items", "Itens"],
      ["tasks", "Tasks", "Tarefas"],
      ["agile", "Sprints", "Sprints"],
    ],
  },
  {
    page: "squad-room",
    icon: "squad-room",
    en: "Room",
    pt: "Sala",
    uses: ["squad-room"],
  },
  {
    page: "activity",
    icon: "observatory",
    en: "Activity",
    pt: "Atividade",
    uses: ["replay"],
    tabs: [
      ["activity", "Latest", "Recentes"],
      ["replay", "Replay", "Reprodução"],
    ],
  },
  {
    page: "environment",
    icon: "infrastructure",
    en: "Environment",
    pt: "Ambiente",
    uses: ["observatory", "infrastructure", "settings", "finops", "academy"],
  },
];
// Addresses of joined pages and of the earlier Control Center.
const moved: Record<string, string> = {
  "": "overview",
  missions: "overview",
  architecture: "overview",
  projects: "environment",
  runtimes: "environment",
  extensions: "environment",
  infrastructure: "environment",
  finops: "environment",
  settings: "environment",
  squad: "environment",
  sessions: "observatory",
  agents: "academy",
  harnesses: "engineering-lab",
  evidence: "engineering-lab",
  governance: "sentinel",
  runbook: "docs",
};
export const pageOf = (route: string) =>
  Object.hasOwn(moved, route) ? moved[route] : route;
// The board of tasks shows what the mission list shows.
export const surfaceOf = (page: string) =>
  page === "tasks" ? "overview" : page;
export const entryOf = (page: string) =>
  entries.find((e) => e.page === page || e.tabs?.some(([id]) => id === page));

// What search finds: address, the surface that allows it, and its name.
export const topics: [
  route: string,
  surface: string,
  en: string,
  pt: string,
  // Earlier names that search still finds.
  also?: string,
][] = [
  [
    "overview",
    "overview",
    "Mute alert",
    "Silenciar alerta",
    "Mark as seen Marcar como vista",
  ],
  ["agile", "agile", "Sprints", "Sprints"],
  [
    "tasks",
    "overview",
    "Mission tasks",
    "Tarefas das missões",
    "Board Quadro Kanban",
  ],
  ["replay", "replay", "Replay", "Reprodução do histórico"],
  ["runtimes", "observatory", "Installed tools", "Ferramentas instaladas"],
  ["projects", "infrastructure", "Project", "Projeto"],
  ["squad", "squad-room", "Squad", "Squad"],
  ["settings", "settings", "Display and device", "Tela e dispositivo"],
  ["finops", "settings", "Access and limits", "Acesso e limites"],
  ["extensions", "academy", "Skills and plugins", "Skills e plugins"],
  ["activity", "sentinel", "Release gates", "Critérios da versão"],
  ["observatory", "observatory", "Sessions", "Sessões"],
  ["observatory", "observatory", "Recovery points", "Pontos de recuperação"],
  ["engineering-lab", "engineering-lab", "Harness", "Harness"],
  ["engineering-lab", "engineering-lab", "Evidence", "Evidências"],
  ["sentinel", "sentinel", "Policy decisions", "Decisões de política"],
  ["sentinel", "sentinel", "Approvals", "Aprovações"],
  ["academy", "academy", "Specialists", "Especialistas"],
  ["academy", "academy", "Extension history", "Histórico de extensões"],
  ["knowledge", "knowledge", "Documentation sources", "Fontes de documentação"],
  ["docs", "docs", "Specifications", "Especificações"],
  ["docs", "docs", "Builds and releases", "Compilações e versões"],
  ["git", "git", "Working tree", "Árvore de trabalho"],
  ["exchange", "exchange", "Package catalog", "Catálogo de pacotes"],
  ["sharing", "sharing", "Share a reading", "Compartilhar leitura"],
];
