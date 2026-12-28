"use client";
import { useEffect, useRef, useState } from "react";
import "./journey.css";

function Diagram({
  pt,
  parallel,
  nodes,
}: {
  pt: boolean;
  parallel: boolean;
  nodes: string[];
}) {
  const diagram = useRef<HTMLElement>(null);
  const [paused, pause] = useState(false);
  useEffect(() => {
    const el = diagram.current!;
    let visible = false;
    function sync() {
      el.dataset.running = String(visible && !document.hidden);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return (
    <figure ref={diagram} data-paused={paused}>
      <figcaption>
        {pt ? "Exemplo ilustrativo" : "Illustrative example"}
        <button onClick={() => pause(!paused)}>
          {paused ? (pt ? "Retomar" : "Play") : pt ? "Pausar" : "Pause"}
        </button>
      </figcaption>
      <div className={parallel ? "wave-map" : "relay-map"}>
        {nodes.map((name, i) => (
          <div key={i}>
            <i aria-hidden="true" />
            <span>{name}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function Journey({ pt, repo }: { pt: boolean; repo: string }) {
  const [step, select] = useState(0);
  const stages = pt
    ? ["Planejar", "Executar", "Verificar"]
    : ["Plan", "Run", "Verify"];
  const flow = pt
    ? [
        ["Pronto", "Pronto", "Bloqueada"],
        ["Em revisão", "Em curso", "Bloqueada"],
        ["Revisado", "Verificado", "Aprovação pendente"],
      ]
    : [
        ["Ready", "Ready", "Blocked"],
        ["In review", "In progress", "Blocked"],
        ["Reviewed", "Verified", "Awaiting approval"],
      ];
  const rows = pt
    ? ["A · Filtro", "B · Teste de limite", "C · Entrega"]
    : ["A · Filter", "B · Boundary check", "C · Delivery"];
  const notes = pt
    ? [
        [
          "Ferramentas e especialistas",
          "Uma habilidade orienta o trabalho. Uma ferramenta executa uma operação específica. O plano prevê qualificação por versão e permissão separada para cada operação sensível.",
        ],
        [
          "Conhecimento e modelos de projeto",
          "O runbook local registra decisões e checkpoints. A proposta de blueprints assinados inclui prévia das alterações e revisão de cada nova lição.",
        ],
        [
          "SDK e Exchange",
          "O Exchange local permite inspecionar pacotes e permissões. A publicação comunitária e a ativação de adaptadores de terceiros ainda precisam de validação independente.",
        ],
        [
          "Consultas a especialistas",
          "Os agentes executam as tarefas. A prévia da CLI permite associar uma dúvida a uma tarefa e uma resposta local de triagem. A resposta não autoriza execução. O encaminhamento a especialistas, o chat e os avisos por e-mail estão em planejamento.",
        ],
        [
          "Onde ficam os dados",
          "O Kernel local controla as missões. Use a CLI ou o Workbench e confira os limites de cada IDE. O compartilhamento temporário é opcional. Agentes externos podem processar dados segundo seus próprios termos.",
        ],
        [
          "Integrações futuras",
          "Lab, DeepScan e Brain são produtos separados. As integrações são opcionais, estão em planejamento e não são necessárias para usar a CLI local.",
        ],
      ]
    : [
        [
          "Tools and specialists",
          "A skill guides the work. A tool performs a specific operation. The proposed qualification process checks each tool version and requires separate permission for sensitive operations.",
        ],
        [
          "Knowledge and blueprints",
          "The local runbook records decisions and checkpoints. Plans for signed blueprints include a change preview and review before a lesson becomes project guidance.",
        ],
        [
          "SDK and Exchange",
          "Inspect packages and requested permissions in the local Exchange. Community publishing and third-party adapter activation still need independent validation.",
        ],
        [
          "Human Intelligence Network",
          "Agents carry out the work. The CLI preview records a question against a task and a local triage response. Replies grant no execution rights. Expert routing, contextual chat and email reminders are planned.",
        ],
        [
          "Where your data goes",
          "The local Kernel controls missions. Use the CLI or Workbench and check the limits of each IDE. Temporary sharing is optional. External agents may process data under their own terms.",
        ],
        [
          "Future integrations",
          "Lab, DeepScan and Brain are separate products. Their planned integrations are optional. The local CLI works without them.",
        ],
      ];
  return (
    <>
      <section id="orchestration" className="wrap chapter story">
        <div>
          <h2>{pt ? "Orquestração" : "Orchestration"}</h2>
          <p>
            {pt
              ? "Por que a primeira página sumiu? A partir dessa pergunta, o plano separa a correção do filtro e a verificação de limites. As duas tarefas podem avançar em paralelo. A revisão aguarda ambas."
              : "Why did page one disappear? The plan splits the filter fix from the boundary check. Both can run in parallel. Review waits for both."}
          </p>
          <a href="#workflow">
            {pt ? "Explorar os fluxos" : "Explore pipelines"} ↓
          </a>
        </div>
        <Diagram
          pt={pt}
          parallel
          nodes={
            pt
              ? ["Plano", "Filtro", "Limites", "Revisão", "Verificação"]
              : ["Plan", "Filter", "Boundary", "Review", "Verify"]
          }
        />
      </section>
      <section id="maestro" className="wrap chapter story">
        <div>
          <h2>Maestro</h2>
          <p>
            {pt
              ? "O Maestro coordena dependências e checkpoints. O agente executa a tarefa. Na troca planejada por limite de uso, o próximo especialista só assume após confirmar a parada anterior, o escopo e a revisão."
              : "Maestro coordinates dependencies and checkpoints. The agent does the work. In this proposed handoff after a usage limit, the next specialist checks the previous stop, scope and revision before resuming."}
          </p>
        </div>
        <Diagram
          pt={pt}
          parallel={false}
          nodes={
            pt
              ? [
                  "Selecionar por capacidade",
                  "Delegar a tarefa",
                  "Limite atingido · checkpoint",
                  "Revisar a troca",
                  "Decisão do responsável",
                ]
              : [
                  "Select by capability",
                  "Dispatch task",
                  "Usage limit · checkpoint",
                  "Review handoff",
                  "Owner decision",
                ]
          }
        />
      </section>
      <section id="delivery" className="wrap chapter story">
        <div>
          <h2>{pt ? "Sprint e Kanban" : "Sprint and Kanban"}</h2>
          <p>
            {pt
              ? "O pedido vira um épico de busca, uma história sobre paginação e tarefas com critérios de aceite. Nesta sprint aprovada cabem duas tarefas simultâneas. C depende de A e B."
              : "The request becomes a search epic, a pagination story and tasks with acceptance criteria. This approved sprint allows two tasks in progress. C depends on A and B."}
          </p>
          <p>
            {pt
              ? "A retrospectiva pode propor um novo teste de regressão para revisão."
              : "The retrospective can propose a new regression check for review."}
          </p>
        </div>
        <div className="sprint">
          <h3>
            {pt
              ? "Exemplo · Restaurar a página 1"
              : "Example · Restore page one"}
          </h3>
          <div
            role="group"
            aria-label={pt ? "Etapa ilustrativa" : "Example stage"}
          >
            {stages.map((name, i) => (
              <button
                key={i}
                aria-pressed={i === step}
                onClick={() => select(i)}
              >
                {name}
              </button>
            ))}
          </div>
          <div aria-live="polite">
            {rows.map((name, i) => (
              <div className="ticketRow" key={i}>
                <strong>{name}</strong>
                <span>{flow[step][i]}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="wrap chapter story" id="assurance">
        <div>
          <h2>{pt ? "Qualidade de engenharia" : "Engineering assurance"}</h2>
          <p>
            {pt
              ? "O inventário local mapeia dependências observadas. O plano do Digital Twin conecta o impacto previsto às regras de arquitetura e aos testes da revisão. Um passaporte completo ainda depende de evidências verificadas por outra pessoa."
              : "The local inventory maps observed dependencies. The Digital Twin design connects predicted impact to architecture rules and checks for that revision. A complete passport still needs independently verified evidence."}
          </p>
          <a href={repo + "/blob/main/SECURITY.md"}>
            {pt ? "Política de segurança" : "Security policy"} ↗
          </a>
        </div>
        <div>
          {notes.map(([name, text], i) => (
            <details key={i} id={i === 2 ? "sdk" : undefined}>
              <summary>{name}</summary>
              <p>{text}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
