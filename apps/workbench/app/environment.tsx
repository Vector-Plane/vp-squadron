import { useEffect, useState, type ReactNode } from "react";
import { SignOutAll, Televisions } from "./access";
import { title as actionTitle } from "./actions";
import { SquadForm } from "./squad-form";
import { useTyped } from "./typed";
import type { PageProps, Row } from "./types";
import { Table, values } from "./views";

// Closed parts draw and ask nothing. A filter looks into all of them.
function Part({
  title,
  start,
  filtered,
  children,
}: {
  title: string;
  start: boolean;
  filtered: boolean;
  children: ReactNode;
}) {
  const kept = useTyped("part/" + title, (): boolean | undefined =>
    open === start ? undefined : open,
  );
  const [open, turn] = useState(kept ?? start);
  const shown = open || filtered;
  return (
    <details
      className="sheet part"
      open={shown}
      onToggle={(e) => {
        if (!filtered) turn(e.currentTarget.open);
      }}
    >
      <summary>
        <h2>{title}</h2>
      </summary>
      {shown && children}
    </details>
  );
}
type Tables = (...list: [string, Row[], string[]?][]) => ReactNode;
function Catalog({
  pt,
  state: s,
  request,
  tables,
}: Pick<PageProps, "pt" | "state" | "request"> & { tables: Tables }) {
  const [list, set] = useState<{
    skills: Row[] | null;
    plugins: Row[] | null;
  }>();
  useEffect(() => {
    let current = true;
    request("/api/extensions")
      .catch(() => ({ skills: null, plugins: null }))
      .then((r) => {
        if (current) set(r);
      });
    return () => {
      current = false;
    };
  }, [request, s.sequence]);
  if (!list)
    return (
      <p role="status">{pt ? "Lendo o catálogo…" : "Reading the catalog…"}</p>
    );
  const catalog: [string, Row[] | null, string[]][] = [
    [
      "Plugins",
      list.plugins,
      ["id", "version", "status", "trust", "claims", "digest"],
    ],
    [
      "Skills",
      list.skills,
      ["id", "version", "grade", "mode", "status", "digest"],
    ],
  ];
  return (
    <>
      {!(list.skills && list.plugins) && (
        <p role="alert">
          {pt
            ? "Parte do catálogo local não pôde ser lida. Confira a política local."
            : "Part of the local catalog could not be read. Check the local policy."}
        </p>
      )}
      {catalog.map(([name, rows, cols]) =>
        rows ? (
          tables([name, rows, cols])
        ) : (
          <div key={name}>
            <h3>{name}</h3>
            <p>{pt ? "Não foi possível ler." : "Could not be read."}</p>
          </div>
        ),
      )}
    </>
  );
}

// This computer and this project. Only the installed tools start open. An
// address that names another section opens it.
export default function Environment({
  pt,
  state: s,
  query,
  request,
  refresh,
  actions,
  readOnly,
  online,
  route,
  visit,
  allowed,
  display,
  logoutAll,
}: PageProps & {
  route: string;
  // Grows when search leads to the address that is already open.
  visit: number;
  allowed: (surface: string) => boolean;
  display: ReactNode;
  logoutAll: () => Promise<boolean>;
}) {
  const t = (en: string, br: string) => (pt ? br : en);
  const missing = s.runtimes.filter((r) => r.installation === "NOT_FOUND");
  const tables: Tables = (...list) =>
    list.map(([name, rows, cols]) => (
      <div key={name}>
        <h3>{name}</h3>
        <Table {...{ pt, rows, cols, query, name }} />
      </div>
    ));
  const sections: [string, string[], string, () => ReactNode][] = [
    [
      "observatory",
      ["environment", "runtimes"],
      t("Installed tools", "Ferramentas instaladas"),
      () => (
        <>
          <Table
            pt={pt}
            query={query}
            stack
            name={t("Installed tools", "Ferramentas instaladas")}
            // A version read from package metadata is a hint, not an identity.
            rows={s.runtimes
              .filter((r) => !missing.includes(r))
              .map((r) => ({
                ...r,
                observedVersion:
                  r.observedVersion && r.identity !== "VERIFIED"
                    ? r.observedVersion +
                      " · " +
                      t("Unverified", "Não verificada")
                    : r.observedVersion,
              }))}
            cols={[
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
            ]}
          />
          {missing.length > 0 && (
            <p>
              {t("Not found", "Não encontradas")} ·{" "}
              {missing.map((r) => r.id).join(", ")}
            </p>
          )}
          <div className="row tools">{actions.offer("refresh")}</div>
        </>
      ),
    ],
    [
      "infrastructure",
      ["projects", "infrastructure"],
      t("Project", "Projeto"),
      () => (
        <>
          {tables(
            [t("Facts", "Dados"), values(s.project)],
            [t("Workspace", "Grupo de projetos"), s.federation.members],
          )}
          <p>
            {t(
              "For a different project, run squadron ui in that project on another port.",
              "Para trocar de projeto, execute squadron ui no outro projeto em outra porta.",
            )}
          </p>
        </>
      ),
    ],
    ...(s.squad
      ? ([
          [
            "squad-room",
            ["squad"],
            "Squad",
            () => (
              <SquadForm
                {...{ pt, request, refresh, squad: s.squad! }}
                parallel={Number(s.budgets.maxParallel)}
                canSave={online && !readOnly}
              />
            ),
          ],
        ] as [string, string[], string, () => ReactNode][])
      : []),
    [
      "settings",
      ["settings"],
      t("Display and device", "Tela e dispositivo"),
      () => (
        <>
          {display}
          {tables(
            [
              t("Setup and recovery", "Configuração e recuperação"),
              values(s.setup),
            ],
            ...(allowed("infrastructure")
              ? ([[t("Platform", "Plataforma"), values(s.platform)]] as [
                  string,
                  Row[],
                ][])
              : []),
          )}
          <p>
            {t("Preview an update with", "Veja uma atualização antes com")}{" "}
            <code>squadron update --dry-run</code>
          </p>
        </>
      ),
    ],
    [
      "settings",
      ["finops"],
      t("Access and limits", "Acesso e limites"),
      () => (
        <>
          <div className="row tools">
            <SignOutAll pt={pt} end={logoutAll} tell={actions.tell} />
          </div>
          <Televisions
            {...{ pt, request, refresh, list: s.televisions ?? [] }}
          />
          {tables(
            [
              t("Local actions", "Ações locais"),
              values(s.permissions).map((r) => ({
                ...r,
                name: actionTitle(String(r.name), pt),
              })),
            ],
            ...(allowed("finops")
              ? ([[t("Limits", "Limites"), values(s.budgets)]] as [
                  string,
                  Row[],
                ][])
              : []),
          )}
          {allowed("finops") && (
            <p>
              {t(
                "Provider costs and token counts unavailable.",
                "Custos e contagem de tokens indisponíveis.",
              )}
            </p>
          )}
        </>
      ),
    ],
    [
      "academy",
      ["extensions"],
      t("Skills and plugins", "Skills e plugins"),
      () => <Catalog {...{ pt, state: s, request, tables }} />,
    ],
  ];
  const shown = sections.filter(([surface]) => allowed(surface));
  return shown.map(([, routes, title, body]) => (
    <Part
      key={title + route + visit}
      title={title}
      start={routes.includes(route) || shown.length === 1}
      filtered={!!query.trim()}
    >
      {body()}
    </Part>
  ));
}
