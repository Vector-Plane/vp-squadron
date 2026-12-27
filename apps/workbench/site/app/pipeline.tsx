"use client";

import { useState } from "react";
import { conversation } from "./scene";

const en = [
  [
    "ASK",
    "Why is the first page missing?",
    "Start with the question and inspect the prompt, its byte budget and its read-only scope. ASK is a local preview in this development build. Sending it to an agent is disabled.",
    "Question",
    "Context",
    "Preview",
  ],
  [
    "Maestro",
    "Who can work in parallel?",
    "Maestro groups independent tasks into waves and checks for competing writes. In this example, one agent traces the filter while another prepares boundary cases. Review waits for both.",
    "Inspect filter",
    "Prepare cases",
    "Review together",
  ],
  [
    "Kanban & Sprint",
    "What is blocking this card?",
    "Break a feature into work items, set prerequisites and compare estimates against sprint capacity. Moving the page fix to review updates the plan. Starting a mission takes a separate action.",
    "Backlog",
    "In progress",
    "Review",
  ],
  [
    "Squad Room",
    "What is happening now?",
    "Follow recorded tasks and dependencies in the 3D room or use the keyboard-friendly list. In the local Workbench, a station represents a task. The agents in the illustration above tell a scripted story.",
    "Task",
    "Event",
    "Evidence",
  ],
  [
    "Verification",
    "Can the change ship?",
    "Compare the diff with independent observations from the external harness. Save a checkpoint with pending approvals and reconcile changes before resuming. Release still needs owner approval.",
    "Patch",
    "Verification",
    "Checkpoint",
  ],
];
const br: typeof en = [
  [
    "ASK",
    "Por que a primeira página sumiu?",
    "Comece pela pergunta. Confira o texto, o limite em bytes e o escopo de leitura. Nesta versão em desenvolvimento, o ASK gera uma prévia local. O envio ao agente está desativado.",
    "Pergunta",
    "Contexto",
    "Prévia",
  ],
  [
    "Maestro",
    "Quem pode trabalhar em paralelo?",
    "O Maestro organiza tarefas independentes em ondas e identifica conflitos de escrita. Neste exemplo, um agente investiga o filtro enquanto outro prepara casos de teste. A revisão espera pelos dois.",
    "Analisar filtro",
    "Preparar casos",
    "Revisar",
  ],
  [
    "Kanban e Sprint",
    "O que bloqueia este cartão?",
    "Divida a funcionalidade em tarefas, marque dependências e compare as estimativas com a capacidade da sprint. Mover a correção para revisão atualiza o plano. A missão começa por uma ação separada.",
    "Backlog",
    "Em andamento",
    "Revisão",
  ],
  [
    "Squad Room",
    "O que está acontecendo agora?",
    "Acompanhe tarefas e dependências na sala 3D ou na lista acessível por teclado. No Workbench local, cada estação representa uma tarefa. Os agentes na ilustração acima seguem um roteiro de exemplo.",
    "Tarefa",
    "Evento",
    "Evidência",
  ],
  [
    "Verificação",
    "Podemos entregar a mudança?",
    "Compare o diff com as observações independentes do ambiente de testes externo. Salve um checkpoint com as aprovações pendentes e confira mudanças antes de retomar. A publicação exige autorização do responsável.",
    "Alteração",
    "Verificação",
    "Checkpoint",
  ],
];
const ecosystem = [
  [
    "Foundry",
    "Inspect an existing codebase or preview a project blueprint. Check the source and version of technical references before using them.",
    "Reconheça um projeto existente ou examine a estrutura de um novo. Confira a fonte e a versão das referências técnicas antes de usá-las.",
    "foundry.md",
  ],
  [
    "Control Center",
    "See detected tools and local permissions. Native IDE extensions and cross-editor handoff still need qualification.",
    "Consulte as ferramentas detectadas e permissões locais. Extensões nativas e retomada entre IDEs ainda precisam de validação.",
    "interoperability",
  ],
  [
    "Skills, plugins & Exchange",
    "Review package identity, capabilities and trust separately from activation. Marketplace publishing remains disabled.",
    "Confira identidade, permissões e confiança de cada pacote antes de ativá-lo. A publicação em marketplaces segue desativada.",
    "exchange",
  ],
  [
    "Runbook & Live Relay",
    "Keep evidence and checkpoints local. Optional sharing uses a temporary, owner-authorized view and a separate code in the local lab.",
    "Mantenha evidências e checkpoints na sua máquina. No laboratório local, o compartilhamento opcional usa uma visão temporária autorizada pelo dono e um código separado.",
    "workbench",
  ],
];
export function Pipeline({ pt, repo }: { pt: boolean; repo: string }) {
  const [step, select] = useState(1);
  const items = pt ? br : en;
  const [, heading, body, ...stages] = items[step];
  return (
    <>
      <section className="wrap chapter" id="workflow">
        <div>
          <h2>{pt ? "Da pergunta à entrega" : "From question to release"}</h2>
          <p>
            {pt
              ? "Explore as pipelines do Squadron acompanhando um único bug de paginação."
              : "Explore Squadron’s pipelines through a single pagination bug."}
          </p>
          <details>
            <summary>
              {pt ? "Ler conversa de exemplo" : "Read the example conversation"}
            </summary>
            <ol data-transcript="">
              {conversation.map(({ id, en, pt: br }) => {
                const [role, line] = pt ? br : en;
                return (
                  <li key={id}>
                    <b>{role}</b> {line}
                  </li>
                );
              })}
            </ol>
          </details>
        </div>
        <div id="pipelines">
          <div
            role="group"
            aria-label={pt ? "Pipelines da missão" : "Mission pipelines"}
          >
            {items.map(([label], i) => (
              <button
                type="button"
                data-pipeline={i}
                key={i}
                aria-pressed={step === i}
                aria-controls="pipeline-detail"
                onClick={() => select(i)}
              >
                {label}
              </button>
            ))}
          </div>
          <div id="pipeline-detail" aria-live="polite" aria-atomic="true">
            <h3>{heading}</h3>
            <p>{body}</p>
            <div className="pathway">
              <div className={step === 1 ? "parallel" : ""}>
                <span>{stages[0]}</span>
                {step !== 1 && <i aria-hidden="true">→</i>}
                <span>{stages[1]}</span>
              </div>
              <i aria-hidden="true">→</i>
              <span>{stages[2]}</span>
            </div>
          </div>
        </div>
      </section>
      <section className="wrap chapter" id="ecosystem">
        <div>
          <h2>
            {pt ? "As ferramentas do seu projeto" : "Inside your workspace"}
          </h2>
          <p>
            {pt
              ? "O histórico fica no seu ambiente. Você escolhe quais ferramentas usar e o que pode sair da máquina."
              : "Your history stays in your environment. You choose which tools to use and what may leave your machine."}
          </p>
        </div>
        <ol>
          {ecosystem.map(([name, english, portuguese, link], i) => (
            <li key={name}>
              <span>0{i + 1}</span>
              <div>
                <h3>{pt ? name.replace(" & ", " e ") : name}</h3>
                <p>{pt ? portuguese : english}</p>
              </div>
              <a
                href={
                  repo +
                  (link.endsWith(".md")
                    ? "/blob/main/docs/"
                    : "/tree/main/docs/") +
                  link
                }
                aria-label={(pt ? "Ver guia de " : "Read guide to ") + name}
              >
                {pt ? "Ver guia" : "Read guide"} ↗
              </a>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
