import { human } from "./labels";
import { Icon } from "./controls";
import { Pagination, usePagination } from "./pagination";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import type { PageProps, Row } from "./types";
import { when } from "./types";
const titles: Record<string, string> = {
  id: "ID",
  observedVersion: "Version",
  pathTrust: "Path trust",
  resources: "Write resources",
  active: "Selected in CLI",
};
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
  person: "Integrante",
  area: "Área",
  program: "Programa",
  model: "Modelo",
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
  stack,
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
  // One block per row on a narrow screen, for tables with many columns.
  stack?: boolean;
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
  const head = (k: string) => (pt ? (words[k] ?? k) : (titles[k] ?? k));
  // CSS blocks drop the table roles, so a stacked table states them.
  const role = (r: string) => (stack ? r : undefined);
  return (
    <>
      <div
        className={stack ? "table stack" : "table"}
        tabIndex={0}
        role="region"
        aria-label={name}
      >
        <table role={role("table")}>
          <thead role={role("rowgroup")}>
            <tr role={role("row")}>
              {fields.map((k) => (
                <th key={k} role={role("columnheader")}>
                  {head(k)}
                </th>
              ))}
              {action && <th>{pt ? "Ação" : "Action"}</th>}
            </tr>
          </thead>
          <tbody role={role("rowgroup")}>
            {paging.rows.map((r, i) => {
              const id = String(r.id),
                expanded = open?.id === id;
              return (
                <Fragment key={open ? id : i}>
                  <tr role={role("row")}>
                    {fields.map((k) => (
                      <td
                        key={k}
                        role={role("cell")}
                        data-label={stack ? head(k) : undefined}
                      >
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
                        ) : [
                            "id",
                            "name",
                            "mission",
                            "person",
                            "area",
                            "program",
                            "model",
                          ].includes(k) ? (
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
export const values = (r: Row): Row[] =>
  Object.entries(r).map(([name, value]) => ({ name, value }));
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
  useEffect(() => {
    if (route === "git")
      request("/api/git")
        .then(set)
        .catch(() => set({ status: "UNAVAILABLE" }));
  }, [route, request, s.sequence]);
  const pages: Record<string, [string, Row[], string[]?][]> = {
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
      [t("Sessions", "Sessões"), s.sessions],
      [t("Recovery points", "Pontos de recuperação"), s.checkpoints],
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
    ],
    git: [
      [
        t("Working tree · read only", "Árvore de trabalho · somente leitura"),
        values(git),
      ],
    ],
    academy: [
      [t("Specialist requirements", "Requisitos de especialistas"), s.agents],
      [t("Extension history", "Histórico de extensões"), s.extensions],
    ],
    docs: [
      ["SPEC", s.specs],
      ["ADR", s.adrs],
      [t("Builds", "Compilações"), s.builds],
      [t("Releases", "Versões lançadas"), s.releases],
    ],
  };
  return (
    <>
      {route === "engineering-lab" && (
        <div className="row tools">{actions.offer("refresh")}</div>
      )}
      {route === "engineering-lab" && (
        <p>
          {t("Release acceptance", "Aceite da versão")} ·{" "}
          {human(s.acceptance, pt)}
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
