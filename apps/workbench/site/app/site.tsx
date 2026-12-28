"use client";

import { useState } from "react";
import { Journey } from "./journey";
import { Pipeline } from "./pipeline";
import { Hero } from "./hero";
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
  work: "Pipelines",
  start: "Quick start",
  releases: "Releases",
  preview: "Development preview",
  hero: ["Keep your IDE.", "Keep your AI."],
  intro:
    "Squadron brings Kanban, Maestro orchestration and engineering evidence into one local workspace. Follow parallel tasks in the 3D room and resume from a checkpoint.",
  try: "Build from source",
  room: "Explore the 3D room",
  tools: "Use alongside your existing tools",
  limits: "Check host support",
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
  status: "Source preview. Linux packages are unsigned development builds.",
  trademark: "VectorPlane reserves its trademark rights.",
  notices: "Licenses and marks",
};
const br: typeof en = {
  skip: "Pular para o conteúdo",
  nav: "Navegação",
  work: "Pipelines",
  start: "Guia rápido",
  releases: "Versões",
  preview: "Em desenvolvimento",
  hero: ["Mantenha sua IDE.", "Continue com sua IA."],
  intro:
    "O Squadron reúne Kanban, orquestração do Maestro e evidências de engenharia na sua máquina. Acompanhe tarefas em paralelo na sala 3D e retome de um checkpoint.",
  try: "Compilar o projeto",
  room: "Explorar a sala 3D",
  tools: "Continue usando suas ferramentas",
  limits: "Consultar compatibilidade",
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
    "Prévia em código-fonte. Os pacotes Linux são experimentais e não têm assinatura.",
  trademark: "Direitos de marca reservados à VectorPlane.",
  notices: "Licenças e marcas",
};
const references = [
  docs + "#runbook",
  docs + "#releases",
  repo + "/blob/main/LICENSE.md",
  repo + "/blob/main/CONTRIBUTING.md",
];

export default function Site({
  release,
  builtAt,
}: {
  release: {
    state: "stable" | "empty" | "unavailable" | "unchecked";
    href: string;
    tag: string;
  };
  builtAt: string;
}) {
  const [open, menu] = useState(false);
  const [pt, language] = useState(false),
    [light, theme] = useState(false),
    [step, choose] = useState(0);
  const [feedback, notify] = useState<{
    id: number;
    result: "copied" | "failed";
  }>();
  const t = pt ? br : en;
  const version =
    release.state === "stable"
      ? "Squadron " + release.tag
      : release.state === "empty"
        ? pt
          ? "Ainda sem versão estável"
          : "No stable release yet"
        : release.state === "unchecked"
          ? pt
            ? "Consultar versões no GitHub"
            : "Check GitHub Releases"
          : pt
            ? "Versão indisponível"
            : "Release unavailable";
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
            <Mark src={media + "mark.png"} />
          </a>
          <button
            id="menu-toggle"
            aria-controls="site-menu"
            aria-expanded={open}
            onClick={() => menu(!open)}
            onKeyDown={(e) => {
              if (e.key === "Escape") menu(false);
            }}
          >
            Menu
          </button>
          <nav
            aria-label={t.nav}
            id="site-menu"
            data-open={open}
            onClick={() => menu(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                menu(false);
                document.getElementById("menu-toggle")?.focus();
              }
            }}
          >
            <a href="#orchestration">{pt ? "Orquestração" : "Orchestration"}</a>
            <a href="#maestro">Maestro</a>
            <a href="#delivery">Sprint</a>
            <a href="#assurance">{pt ? "Qualidade" : "Assurance"}</a>
            <a
              href="#sdk"
              onClick={() =>
                document.getElementById("sdk")?.setAttribute("open", "")
              }
            >
              SDK
            </a>
            <a href="#start">{t.start}</a>
            <a href={release.href}>{t.releases}</a>
            <a className="small-repo" href={repo}>
              GitHub
            </a>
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
              <a
                className="version"
                href={release.href}
                title={(pt ? "Compilação de " : "Site built ") + builtAt}
              >
                {version} <Icon id="arrow" />
              </a>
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
                <a href={docs + "#watch-the-3d-room"}>
                  <Icon id="squad-room" />
                  {t.room}
                </a>
              </div>
            </div>
            <Hero pt={pt} src={media + "squadron-banner.webp"} />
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
        <Journey pt={pt} repo={repo} />
        <Pipeline pt={pt} repo={repo} />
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
              <a key={i} href={i === 1 ? release.href : references[i]}>
                {i === 1 ? version : name}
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
