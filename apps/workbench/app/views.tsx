import { human } from "./labels";
import { Drawer } from "./drawer";
import { Icon } from "./controls";
import { Pagination, usePagination } from "./pagination";
import { useEffect, useState, type ReactNode } from "react";
import type { PageProps, Row } from "./types";
import { when } from "./types";
const words: Record<string, string> = {
  id: "ID",
  current: "Atual",
  authentication: "Autenticação",
  observedVersion: "Versão",
  project: "Projeto",
  classification: "Classificação",
  risk: "Risco",
  grade: "Nível",
  label: "Rótulo",
  scope: "Escopo",
  name: "Nome",
  status: "Estado",
  state: "Estado",
  at: "Data",
  kind: "Tipo",
  action: "Ação",
  sequence: "Sequência",
  mission: "Missão",
  task: "Tarefa",
  owner: "Responsável",
  depends: "Dependências",
  attempt: "Tentativa",
  role: "Função",
  version: "Versão",
  source: "Origem",
  permission: "Permissão",
  decision: "Decisão",
  value: "Valor",
  installation: "Instalação",
  health: "Saúde",
  method: "Método",
  domain: "Domínio",
  tools: "Ferramentas",
  completed: "Concluídas",
  pending: "Pendentes",
  observations: "Observações",
};
const print = (v: unknown, pt: boolean): string =>
  v == null || v === ""
    ? "—"
    : Array.isArray(v)
      ? v.join(", ") || "—"
      : typeof v === "boolean"
        ? v
          ? pt
            ? "Sim"
            : "Yes"
          : pt
            ? "Não"
            : "No"
        : typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v)
          ? when(v, pt)
          : String(v);
export function Table({
  rows,
  pt,
  query = "",
  cols,
  action,
  size = 12,
}: {
  rows: Row[];
  pt: boolean;
  query?: string;
  cols?: string[];
  size?: number;
  action?: (row: Row) => ReactNode;
}) {
  const visible = rows.filter((r) =>
    Object.values(r)
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const paging = usePagination(visible, size, query);
  if (!visible.length)
    return <p>{pt ? "Sem registros para exibir." : "No matching records."}</p>;
  const fields = cols ?? Object.keys(visible[0]).slice(0, 6);
  return (
    <>
      <div className="table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {fields.map((k) => (
                <th key={k}>{pt ? (words[k] ?? k) : k}</th>
              ))}
              {action && <th>{pt ? "Ação" : "Action"}</th>}
            </tr>
          </thead>
          <tbody>
            {paging.rows.map((r, i) => (
              <tr key={i}>
                {fields.map((k) => (
                  <td key={k}>
                    {["state", "status"].includes(k) ? (
                      <span
                        className="state"
                        data-value={String(r[k])}
                        title={String(r[k])}
                      >
                        {human(print(r[k], pt), pt)}
                      </span>
                    ) : ["action", "kind", "role"].includes(k) ? (
                      <span title={String(r[k])}>
                        {human(print(r[k], pt), pt)}
                      </span>
                    ) : (
                      print(r[k], pt)
                    )}
                  </td>
                ))}
                {action && <td>{action(r)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination {...paging.controls} pt={pt} />
    </>
  );
}
export function Overview({
  pt,
  state: s,
  request,
  readOnly,
  refresh,
}: PageProps) {
  const t = (en: string, br: string) => (pt ? br : en);
  const [order, arrange] = useState([
      "missions",
      "events",
      "checkpoints",
      "gates",
    ]),
    [editing, edit] = useState(false),
    [hidden, hide] = useState<string[]>([]),
    [wide, resize] = useState<string[]>([]),
    [outcome, report] = useState("");
  const tasks = s.missions.flatMap((m) => m.tasks);
  const done = tasks.filter((r) => r.state === "COMPLETED").length;
  const blocked = tasks.filter((t) => t.state === "BLOCKED").length;
  const panels: Record<string, [string, Row[], string[]]> = {
    missions: [
      t("Missions", "Missões"),
      s.missions.map((m) => ({
        ...m,
        completed:
          m.tasks.filter((x) => x.state === "COMPLETED").length +
          "/" +
          m.tasks.length,
      })),
      ["id", "state", "completed"],
    ],
    events: [
      t("Recent events", "Eventos recentes"),
      s.events.slice().reverse(),
      ["sequence", "action", "kind", "at"],
    ],
    checkpoints: [
      t("Recovery points", "Recuperação"),
      s.checkpoints,
      ["mission", "completed", "pending", "at"],
    ],
    gates: [
      t("Quality gates", "Critérios de qualidade"),
      s.quality,
      ["name", "status"],
    ],
  };
  const [pending, review] = useState<{
    action: string;
    mission?: string;
    sequence: number;
    id: string;
  }>();
  const [busy, wait] = useState(false);
  function send(action: string, mission?: string) {
    if (readOnly || busy || pending) return;
    review({ action, mission, sequence: s.sequence, id: crypto.randomUUID() });
  }
  async function apply() {
    if (!pending || busy || readOnly || pending.sequence !== s.sequence) return;
    wait(true);
    try {
      const res = await request("/api/action", pending);
      report(res.status);
      refresh();
    } catch {
      report(
        t(
          "Check the journal before retrying.",
          "Consulte o diário antes de tentar novamente.",
        ),
      );
    } finally {
      wait(false);
      review(undefined);
    }
  }
  const toggle = (values: string[], k: string) =>
    values.includes(k) ? values.filter((v) => v !== k) : [...values, k];
  return (
    <>
      <div className="summary">
        <span>
          <strong>{s.missions.length}</strong>{" "}
          {s.missions.length === 1
            ? t("mission", "missão")
            : t("missions", "missões")}
        </span>
        <span>
          <strong>
            {done}/{tasks.length}
          </strong>{" "}
          {tasks.length === 1
            ? t("task completed", "tarefa concluída")
            : t("tasks completed", "tarefas concluídas")}
        </span>
        <span>
          <strong>{blocked}</strong>{" "}
          {t("blocked", blocked === 1 ? "bloqueada" : "bloqueadas")}
        </span>
        <span>
          <strong>{s.checkpoints.length}</strong>{" "}
          {s.checkpoints.length === 1
            ? t("recovery point", "ponto de recuperação")
            : t("recovery points", "pontos de recuperação")}
        </span>
      </div>
      <div className="row tools">
        <button onClick={refresh}>
          <Icon id="refresh" />
          {t("Refresh", "Atualizar")}
        </button>
        <button onClick={() => edit(!editing)} aria-pressed={editing}>
          {t("Layout", "Organizar")}
        </button>
        {!readOnly && s.permissions.handoff && (
          <button onClick={() => send("handoff")}>
            {t("Export handoff", "Exportar transição")}
          </button>
        )}
      </div>
      <span role="status">{outcome}</span>
      {pending && (
        <Drawer
          pt={pt}
          title={t("Review local action", "Revisar ação local")}
          close={() => review(undefined)}
        >
          <p>
            {pending.action === "handoff"
              ? t(
                  "Export a private copy of the local journal.",
                  "Exportar uma cópia privada do histórico local.",
                )
              : pending.action === "resume"
                ? t(
                    "Resume this mission from its last checkpoint.",
                    "Retomar esta missão a partir do último ponto de recuperação.",
                  )
                : t(
                    "Run the planned tasks in this mission.",
                    "Executar as tarefas planejadas nesta missão.",
                  )}
          </p>
          <p>
            <strong>{pending.mission ?? s.project.id}</strong> · #
            {pending.sequence}
          </p>
          {pending.sequence !== s.sequence && (
            <p role="alert">
              {t(
                "The journal has changed. Close and review again.",
                "O histórico mudou. Feche o painel e revise a ação.",
              )}
            </p>
          )}
          <button
            className="primary"
            disabled={readOnly || busy || pending.sequence !== s.sequence}
            onClick={apply}
          >
            {t("Confirm", "Confirmar")}
          </button>
        </Drawer>
      )}
      {editing && (
        <button
          onClick={() => {
            hide([]);
            resize([]);
            arrange(Object.keys(panels));
          }}
        >
          {t("Reset layout", "Restaurar layout")}
        </button>
      )}
      <div className="grid">
        {order.map((id, i) => {
          const [name, rows, cols] = panels[id];
          if (hidden.includes(id) && !editing) return null;
          return (
            <section
              className={"sheet " + (wide.includes(id) ? "wide" : "")}
              key={id}
            >
              <h2>{name}</h2>
              {editing && (
                <div className="row tools">
                  <button
                    disabled={i === 0}
                    aria-label={
                      t("Move earlier", "Mover para cima") + " " + name
                    }
                    onClick={() => {
                      const next = [...order];
                      next.splice(i, 1);
                      next.splice(i - 1, 0, id);
                      arrange(next);
                    }}
                  >
                    ↑
                  </button>
                  <button onClick={() => resize(toggle(wide, id))}>
                    {t("Resize", "Redimensionar")}
                  </button>
                  <button onClick={() => hide(toggle(hidden, id))}>
                    {hidden.includes(id)
                      ? t("Show", "Mostrar")
                      : t("Hide", "Ocultar")}
                  </button>
                </div>
              )}
              {!hidden.includes(id) && (
                <>
                  <Table
                    {...{ pt, rows, cols }}
                    size={6}
                    action={
                      id === "missions" &&
                      !readOnly &&
                      s.missions.some(
                        (m) =>
                          m.state === "SUSPENDED" || m.state === "PLANNING",
                      )
                        ? (m) => {
                            const action =
                              m.state === "SUSPENDED"
                                ? "resume"
                                : m.state === "PLANNING"
                                  ? "run"
                                  : "";
                            return action && s.permissions[action] ? (
                              <button
                                disabled={busy || !!pending}
                                onClick={() => send(action, String(m.id))}
                              >
                                {action === "resume"
                                  ? t("Resume", "Retomar")
                                  : t("Run", "Executar")}
                              </button>
                            ) : null;
                          }
                        : undefined
                    }
                  />
                </>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
export function Records({
  pt,
  state: s,
  query,
  route,
  request,
}: PageProps & { route: string }) {
  const t = (en: string, br: string) => (pt ? br : en);
  const [git, set] = useState<Row>({ status: "…" });
  useEffect(() => {
    if (route === "git")
      request("/api/git")
        .then(set)
        .catch(() => set({ status: "UNAVAILABLE" }));
  }, [route, request, s.sequence]);
  const values = (r: Row) =>
    Object.entries(r).map(([name, value]) => ({ name, value }));
  const pages: Record<string, [string, Row[], string[]?][]> = {
    architecture: [
      [
        t("Execution dependencies", "Dependências de execução"),
        s.missions.flatMap((m) =>
          m.tasks.map((r) => ({
            mission: m.id,
            task: r.id,
            depends: r.depends,
            state: r.state,
            owner: r.owner,
          })),
        ),
      ],
      ["ADR", s.adrs],
    ],
    knowledge: [
      [t("Version coverage", "Cobertura de versões"), values(s.knowledge)],
      [t("Documentation sources", "Fontes de documentação"), s.sources],
    ],
    observatory: [
      [
        t("Runtime discovery", "Ambientes detectados"),
        s.runtimes,
        [
          "id",
          "installation",
          "observedVersion",
          "authentication",
          "permission",
          "health",
        ],
      ],
      [t("Sessions", "Sessões"), s.sessions],
      [
        t("Handoffs and checkpoints", "Transições e checkpoints"),
        s.checkpoints,
      ],
    ],
    "engineering-lab": [
      ["Harness", s.harnesses],
      [t("Evidence", "Evidências"), s.evidence],
    ],
    sentinel: [
      [t("Policy decisions", "Decisões de política"), s.decisions],
      [t("Approvals", "Aprovações"), s.approvals],
      [t("Quality gates", "Critérios de qualidade"), s.quality],
    ],
    git: [
      [
        t("Working tree · read only", "Árvore de trabalho · somente leitura"),
        values(git),
      ],
    ],
    academy: [
      [t("Specialist requirements", "Requisitos de especialistas"), s.agents],
      [t("Skills and plugins", "Skills e plugins"), s.extensions],
    ],
    infrastructure: [
      [t("Local platform", "Plataforma local"), values(s.platform)],
      [t("Workspace", "Projetos"), s.federation.members],
    ],
    finops: [[t("Resource limits", "Limites de recursos"), values(s.budgets)]],
    docs: [
      ["SPEC", s.specs],
      ["ADR", s.adrs],
      [t("Builds", "Compilações"), s.builds],
      [t("Releases", "Versões lançadas"), s.releases],
    ],
    settings: [
      [t("Device and recovery", "Dispositivo e recuperação"), values(s.setup)],
      [t("Local actions", "Ações locais"), values(s.permissions)],
    ],
  };
  return (
    <>
      {route === "finops" && (
        <p>
          {t(
            "Provider costs and token counts unavailable.",
            "Custos e contagem de tokens indisponíveis.",
          )}
        </p>
      )}
      {pages[route].map(([name, rows, cols]) => (
        <section className="sheet" key={name}>
          <h2>{name}</h2>
          <Table {...{ pt, rows, cols, query }} />
        </section>
      ))}
    </>
  );
}
