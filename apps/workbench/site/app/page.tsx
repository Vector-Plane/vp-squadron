"use client";

import { useState } from "react";
import { Icon, Mark } from "../../app/controls";

const repo = "https://github.com/Vector-Plane/vp-squadron";
const docs = repo + "/blob/main/README.md";
const media = "/vp-squadron/media/";
const tools = [
  ["Claude Code", "claude-code", 133],
  ["Codex", "codex", 93],
  ["Cursor", "cursor", 96],
  ["Gemini CLI", "gemini-cli", 119],
  ["GitHub Copilot", "github-copilot", 146],
  ["Grok", "grok", 84],
] as const;
const setup = [
  `git clone ${repo}.git
cd vp-squadron
npm ci --ignore-scripts --no-audit --no-fund
npm run build
SQUADRON_ROOT="$PWD"
CLI="$SQUADRON_ROOT/dist/cli/index.js"
node "$CLI" --version`,
  `workspace=$(mktemp -d)
mkdir "$workspace/app"
cd "$workspace"
node "$CLI" init --target app --dry-run`,
  `node "$CLI" init --target app
cd app
node "$CLI" discover --incremental
node "$CLI" mission plan --mission demo
node "$CLI" mission run --mission demo
node "$CLI" mission status --mission demo`,
];
const en = {
  skip: "Skip to content",
  nav: "Navigation",
  work: "Workflow",
  start: "Quick start",
  releases: "Releases",
  preview: "Development preview",
  hero: ["Keep your IDE.", "Keep your AI."],
  intro:
    "Plan tasks, follow parallel work in the 3D room and pick up from a checkpoint. Squadron keeps your engineering history on your machine.",
  try: "Build from source",
  room: "Explore the 3D room",
  tools: "Use alongside your existing tools",
  limits: "Check host support",
  title: "From a Kanban card to a checkpoint",
  steps: [
    [
      "Plan the work",
      "Organize the backlog and sprints in one place. Moving a card updates the plan. You decide when to involve an assistant.",
      "Planning guide",
    ],
    [
      "Follow the mission",
      "Maestro checks dependencies and conflicting writes before grouping tasks. Each station in the 3D room represents a task. Switch to a keyboard-friendly list at any time.",
      "Try the timed example",
    ],
    [
      "Review and resume",
      "Compare evidence, outstanding approvals and source changes before resuming. A completed task can still require independent review.",
      "Recovery guide",
    ],
  ],
  install: "Run your first local mission",
  requires: "Linux x64 · Node.js 24.14–24.x · npm 11 · Git",
  guide: "Full setup guide",
  labels: ["Build", "Preview", "Run"],
  instructions: [
    "Run these commands in a POSIX shell. Keep the same terminal open for all three steps.",
    "Create a disposable workspace and review the initialization plan. The preview leaves the new app directory empty.",
    "After reviewing the plan, initialize the project and run the demo. Look for three completed tasks. Engineering approval remains separate.",
  ],
  copy: "Copy commands",
  copied: "Copied",
  failed: "Select the commands and copy manually.",
  more: "Project resources",
  resources: [
    "Runbook and recovery",
    "Release status",
    "Community license",
    "Contribute",
  ],
  status:
    "Source preview. Linux packages are unsigned development builds. No stable release is available.",
  trademark: "VectorPlane reserves its trademark rights.",
  notices: "Licenses and marks",
};
const br: typeof en = {
  skip: "Pular para o conteúdo",
  nav: "Navegação",
  work: "Fluxo de trabalho",
  start: "Guia rápido",
  releases: "Versões",
  preview: "Em desenvolvimento",
  hero: ["Mantenha sua IDE.", "Continue com sua IA."],
  intro:
    "Planeje tarefas, acompanhe o trabalho em paralelo na sala 3D e retome a partir de um checkpoint. O Squadron mantém o histórico de engenharia na sua máquina.",
  try: "Compilar o projeto",
  room: "Explorar a sala 3D",
  tools: "Continue usando suas ferramentas",
  limits: "Consultar compatibilidade",
  title: "Do cartão no Kanban ao checkpoint",
  steps: [
    [
      "Planeje o trabalho",
      "Organize o backlog e as sprints no mesmo lugar. Mover um cartão atualiza o plano. Você decide quando envolver um assistente.",
      "Guia de planejamento",
    ],
    [
      "Acompanhe a missão",
      "O Maestro verifica dependências e conflitos de escrita antes de agrupar tarefas. Cada estação na sala 3D representa uma tarefa. Você também pode navegar pela lista com o teclado.",
      "Ver exemplo cronometrado",
    ],
    [
      "Revise e retome",
      "Confira evidências, aprovações pendentes e mudanças no código antes de retomar. Uma tarefa concluída ainda pode exigir revisão independente.",
      "Guia de recuperação",
    ],
  ],
  install: "Execute sua primeira missão local",
  requires: en.requires,
  guide: "Guia completo",
  labels: ["Compilar", "Prévia", "Executar"],
  instructions: [
    "Execute estes comandos em um terminal POSIX. Mantenha o mesmo terminal aberto nas três etapas.",
    "Crie um espaço de trabalho descartável e revise o plano de inicialização. A prévia mantém a nova pasta do aplicativo vazia.",
    "Após revisar o plano, inicialize o projeto e execute a demonstração. Procure três tarefas concluídas. A aprovação de engenharia é uma etapa separada.",
  ],
  copy: "Copiar comandos",
  copied: "Copiado",
  failed: "Selecione os comandos e copie manualmente.",
  more: "Recursos do projeto",
  resources: [
    "Runbook e recuperação",
    "Estado das versões",
    "Licença comunitária",
    "Como contribuir",
  ],
  status:
    "Prévia em código-fonte. Os pacotes Linux são experimentais e não têm assinatura. Ainda não há versão estável.",
  trademark: "Direitos de marca reservados à VectorPlane.",
  notices: "Licenças e marcas",
};
const features = [
  repo + "/tree/main/docs/planning",
  docs + "#watch-the-3d-room",
  docs + "#recovery-decisions",
];
const references = [
  docs + "#runbook",
  docs + "#releases",
  repo + "/blob/main/LICENSE.md",
  repo + "/blob/main/CONTRIBUTING.md",
];

export default function Page() {
  const [pt, language] = useState(false),
    [light, theme] = useState(false),
    [step, choose] = useState(0);
  const [feedback, notify] = useState<{
    id: number;
    result: "copied" | "failed";
  }>();
  const t = pt ? br : en;
  const toggleTheme = () => {
    document.documentElement.dataset.theme = light ? "dark" : "light";
    theme(!light);
  };
  const toggleLang = () => {
    document.documentElement.lang = pt ? "en" : "pt-BR";
    language(!pt);
  };
  const mode = light
    ? pt
      ? "Tema escuro"
      : "Dark theme"
    : pt
      ? "Tema claro"
      : "Light theme";
  const lang = pt ? "English" : "Português do Brasil";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(setup[step]);
      notify({ id: step, result: "copied" });
    } catch {
      notify({ id: step, result: "failed" });
    }
  };
  return (
    <>
      <a className="skip" href="#main">
        {t.skip}
      </a>
      <header>
        <div className="wrap bar">
          <a href="#main">
            <Mark />
          </a>
          <nav aria-label={t.nav}>
            <a href="#workflow">{t.work}</a>
            <a href="#start">{t.start}</a>
            <a href={docs + "#runbook"}>Runbook</a>
            <a href={docs + "#releases"}>{t.releases}</a>
          </nav>
          <div className="settings">
            <button
              id="language"
              onClick={toggleLang}
              aria-label={lang}
              title={lang}
            >
              <Icon id="globe" />
            </button>
            <button
              id="theme"
              onClick={toggleTheme}
              aria-label={mode}
              title={mode}
            >
              <Icon id={light ? "dark" : "light"} />
            </button>
            <a href={repo}>
              GitHub <Icon id="arrow" />
            </a>
          </div>
        </div>
      </header>
      <main id="main">
        <section className="hero">
          <div className="wrap heroIn">
            <div className="lead">
              <span className="version">
                Squadron 3.0.0 &nbsp; / &nbsp; {t.preview}
              </span>
              <h1>
                {t.hero[0]}
                <br />
                <em>{t.hero[1]}</em>
              </h1>
              <p>{t.intro}</p>
              <div className="actions">
                <a className="primary" href="#start">
                  {t.try} <Icon id="arrow" />
                </a>
                <a href={features[1]}>
                  <Icon id="squad-room" />
                  {t.room}
                </a>
              </div>
            </div>
            <div className="art" aria-hidden="true">
              <img
                src={media + "squadron-banner.webp"}
                alt=""
                fetchPriority="high"
              />
            </div>
          </div>
        </section>
        <section className="wrap tools">
          <div>
            <h2>{t.tools}</h2>
            <a href={docs + "#extensions-and-hosts"}>
              {t.limits} <Icon id="arrow" />
            </a>
          </div>
          <div className="marks">
            {tools.map(([name, file, width]) => (
              <img
                key={file}
                data-tool=""
                src={media + file + ".svg"}
                width={width}
                height="32"
                alt={name}
              />
            ))}
          </div>
        </section>
        <section className="wrap chapter" id="workflow">
          <h2>{t.title}</h2>
          <ol>
            {t.steps.map(([title, desc, label], i) => (
              <li key={i}>
                <span>0{i + 1}</span>
                <div>
                  <h3>{title}</h3>
                  <p>{desc}</p>
                </div>
                <a href={features[i]}>
                  {label}
                  <Icon id="arrow" />
                </a>
              </li>
            ))}
          </ol>
        </section>
        <section className="wrap chapter" id="start">
          <div>
            <h2>{t.install}</h2>
            <p>{t.requires}</p>
            <a href={docs + "#quick-start"}>
              {t.guide}
              <Icon id="arrow" />
            </a>
          </div>
          <div className="terminal">
            <div className="tabs">
              {t.labels.map((label, i) => (
                <button
                  key={i}
                  aria-pressed={step === i}
                  onClick={() => {
                    choose(i);
                    notify(undefined);
                  }}
                >
                  {i + 1}. {label}
                </button>
              ))}
            </div>
            <p>{t.instructions[step]}</p>
            <pre tabIndex={0}>
              <code>{setup[step]}</code>
            </pre>
            <div className="copyline">
              <span role="status">
                {feedback?.id === step ? t[feedback.result] : ""}
              </span>
              <button id="copy" onClick={copy}>
                {t.copy}
              </button>
            </div>
          </div>
        </section>
        <section className="wrap chapter resources">
          <div>
            <h2>{t.more}</h2>
            <p>{t.status}</p>
          </div>
          <div>
            {t.resources.map((name, i) => (
              <a key={i} href={references[i]}>
                {name}
                <Icon id="arrow" />
              </a>
            ))}
          </div>
        </section>
      </main>
      <footer>
        <div className="wrap">
          <a href="https://vectorplane.ai">
            <img src={media + "mark.png"} alt="" width="28" height="28" />
            VectorPlane
          </a>
          <span>{t.trademark}</span>
          <a href="/vp-squadron/notices.txt">{t.notices}</a>
        </div>
      </footer>
    </>
  );
}
