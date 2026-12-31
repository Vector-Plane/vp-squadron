import { human } from "./labels";
import { MissionView } from "./mission";
import { Icon } from "./controls";
import { Pagination, usePagination } from "./pagination";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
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
  identity: "Identidade",
  integration: "Integração",
  pathTrust: "Confiança do caminho",
  operations: "Operações",
  resources: "Recursos de escrita",
  documentation: "Documentação",
  active: "Selecionado no CLI",
  correlation: "Correlação",
  trust: "Confiança",
  claims: "Permissões",
  mode: "Modo",
  match: "Correspondência",
  category: "Categoria",
  engine: "Tipo",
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
  name,
  open,
}: {
  rows: Row[];
  pt: boolean;
  query?: string;
  cols?: string[];
  size?: number;
  action?: (row: Row) => ReactNode;
  name?: string;
  // Rows with an id that open in place, one at a time.
  open?: {
    id: string;
    toggle: (id: string) => void;
    content: (id: string) => ReactNode;
  };
}) {
  const region = useId();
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
      <div className="table" tabIndex={0} role="region" aria-label={name}>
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
            {paging.rows.map((r, i) => {
              const id = String(r.id),
                expanded = open?.id === id;
              return (
                <Fragment key={open ? id : i}>
                  <tr>
                    {fields.map((k) => (
                      <td key={k}>
                        {open && k === "id" ? (
                          <button
                            className="plain opener"
                            aria-expanded={expanded}
                            aria-controls={expanded ? region : undefined}
                            onClick={() => open.toggle(id)}
                          >
                            <Icon id={expanded ? "down" : "right"} />
                            {id}
                          </button>
                        ) : ["state", "status"].includes(k) ? (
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
                        ) : ["id", "name", "mission"].includes(k) ? (
                          print(r[k], pt)
                        ) : (
                          human(print(r[k], pt), pt)
                        )}
                      </td>
                    ))}
                    {action && <td>{action(r)}</td>}
                  </tr>
                  {open && expanded && (
                    <tr className="opened">
                      <td colSpan={fields.length + (action ? 1 : 0)}>
                        <div id={region} role="region" aria-label={id}>
                          {open.content(id)}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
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
  readOnly,
  refresh,
  actions,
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
    [opened, inspect] = useState("");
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
        {actions.offer("plan")}
        {actions.offer("handoff")}
      </div>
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
                    name={name}
                    {...(id === "missions" && {
                      open: {
                        id: opened,
                        toggle: (key) => inspect(key === opened ? "" : key),
                        content: (key) => {
                          const m = s.missions.find((x) => x.id === key);
                          return m && <MissionView mission={m} pt={pt} />;
                        },
                      },
                      action: readOnly
                        ? undefined
                        : (row) =>
                            actions.forMission(
                              s.missions.find((m) => m.id === row.id)!,
                            ),
                    })}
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
type Catalog = { skills: Row[] | null; plugins: Row[] | null };
export function Records({
  pt,
  state: s,
  query,
  route,
  request,
  actions,
}: PageProps & { route: string }) {
  const t = (en: string, br: string) => (pt ? br : en);
  const [git, set] = useState<Row>({ status: "…" });
  const [catalog, list] = useState<Catalog>();
  useEffect(() => {
    if (route === "git")
      request("/api/git")
        .then(set)
        .catch(() => set({ status: "UNAVAILABLE" }));
    if (route === "academy")
      request("/api/extensions")
        .then(list)
        .catch(() => list({ skills: null, plugins: null }));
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
      [
        t("Documentation sources", "Fontes de documentação"),
        s.sources.map((r) => ({
          ...r,
          status:
            r.expires && Date.parse(String(r.expires)) <= Date.parse(s.at)
              ? "STALE"
              : r.status,
        })),
      ],
    ],
    observatory: [
      [
        t("Runtime discovery", "Ambientes detectados"),
        // A version read from package metadata is a hint, not an identity.
        s.runtimes.map((r) => ({
          ...r,
          observedVersion:
            r.observedVersion && r.identity !== "VERIFIED"
              ? r.observedVersion + " · " + t("Unverified", "Não verificada")
              : r.observedVersion,
        })),
        [
          "id",
          "installation",
          "kind",
          "observedVersion",
          "health",
          "identity",
          "authentication",
          "permission",
          "integration",
          "pathTrust",
        ],
      ],
      [t("Sessions", "Sessões"), s.sessions],
      [
        t("Handoffs and checkpoints", "Transições e checkpoints"),
        s.checkpoints,
      ],
    ],
    "engineering-lab": [
      [
        "Harness",
        s.harnesses,
        ["name", "status", "scope", "health", "operations"],
      ],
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
      [
        "Skills",
        catalog?.skills ?? [],
        ["id", "version", "grade", "mode", "status", "digest"],
      ],
      [
        "Plugins",
        catalog?.plugins ?? [],
        ["id", "version", "status", "trust", "claims", "digest"],
      ],
      [t("Extension history", "Histórico de extensões"), s.extensions],
    ],
    infrastructure: [
      [t("Local platform", "Plataforma local"), values(s.platform)],
      [t("Project", "Projeto"), values(s.project)],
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
      {["observatory", "engineering-lab"].includes(route) && (
        <div className="row tools">{actions.offer("refresh")}</div>
      )}
      {route === "engineering-lab" && (
        <p>
          {t("Release acceptance", "Aceite da versão")} ·{" "}
          {human(s.acceptance, pt)}
        </p>
      )}
      {route === "academy" &&
        catalog &&
        !(catalog.skills && catalog.plugins) && (
          <p role="alert">
            {t(
              "Part of the local catalog could not be read. Check the local policy.",
              "Parte do catálogo local não pôde ser lida. Confira a política local.",
            )}
          </p>
        )}
      {route === "settings" && (
        <p>
          {t("Preview an update with", "Veja uma atualização antes com")}{" "}
          <code>squadron update --dry-run</code>
        </p>
      )}
      {pages[route].map(([name, rows, cols]) => (
        <section className="sheet" key={name}>
          <h2>{name}</h2>
          <Table {...{ pt, rows, cols, query, name }} />
        </section>
      ))}
    </>
  );
}
