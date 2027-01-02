"use client";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import type { PlanningView, ItemView } from "../../../src/planning/contracts";
import { locale } from "./labels";
import { Editor, editorTitle, type Draft } from "./editor";
import { useTyped, type Fields } from "../app/typed";
import { validRevision } from "../app/types";
import { Agile } from "./sprints";
import css from "./planning.module.css";

import { Drawer } from "../app/drawer";
import { ItemRow, ItemHistory, Mark, Page, lanes, Activity } from "./rows";

// An open form without the project data: what it changes and what was typed.
type Open = Pick<Draft, "action" | "sequence"> & {
  item?: string;
  sprint?: string;
  typed: Fields;
};
function openOf(draft: Draft, typed: Fields): Open {
  return {
    action: draft.action,
    sequence: draft.sequence,
    item: draft.item?.key,
    sprint: draft.sprint?.key,
    typed,
  };
}

function onBoard(open: Open, board: PlanningView): Draft | undefined {
  if (!board.writable) return;
  const item = board.items.find((i) => i.key === open.item);
  const sprint = board.sprints.find((s) => s.key === open.sprint);
  if (open.action === "edit" && !item?.editable) return;
  if (open.action === "move" && !item?.allowed.length) return;
  if (open.action === "retro" && !sprint) return;
  return { ...open, item, sprint };
}

type Props = {
  agile: boolean;
  state: { accessRevision?: string };
  pt: boolean;
  query: string;
  sequence: number;
  request: (path: string, body?: unknown) => Promise<any>;
  refresh: () => void;
  readOnly: boolean;
};
const path = "/api/planning";
export default function Planning(props: Props) {
  return <PlanningPage key={props.agile ? "agile" : "pipeline"} {...props} />;
}

function PlanningPage({
  agile,
  state: { accessRevision },
  pt,
  query,
  sequence,
  request,
  refresh,
  readOnly,
}: Props) {
  const [board, setBoard] = useState<{
    view: PlanningView;
    accessRevision?: string;
    readOnly: boolean;
  }>();
  // A policy change need not advance the project journal.
  const view = board?.accessRevision === accessRevision ? board?.view : undefined;
  const [revision, update] = useState(0);
  const [lost, disconnect] = useState(false);
  const [busy, working] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const kept = useTyped(agile ? "agile" : "pipeline", (): Open | undefined =>
    waiting.current,
  );
  // Only field edits and the original target survive an unavailable board.
  const waiting = useRef(kept);
  const [draft, setDraft] = useState<Draft>();
  const [problem, report] = useState("");
  const [receipt, record] = useState<number>();
  const [list, toggle] = useState(false);
  const [stage, filter] = useState("");
  const [selected, inspect] = useState<string>();
  const { t, name } = locale(pt);
  useLayoutEffect(() => {
    // An immediate switch back must wait for a fresh board. The field edits
    // are already in waiting, independent of the mounted editor.
    if (readOnly) {
      setDraft(undefined);
      setBoard((current) =>
        current && !current.readOnly ? { ...current, readOnly: true } : current,
      );
    }
  }, [readOnly]);
  useEffect(() => {
    let active = true;
    request(path)
      .then(({ answer: value, accessRevision: observed }) => {
        if (!active) return;
        if (
          value?.version !== 1 ||
          !validRevision(accessRevision) ||
          observed !== accessRevision
        ) throw Error();
        setBoard({ view: value, accessRevision, readOnly });
        disconnect(false);
        const open = waiting.current;
        setDraft(open && !readOnly ? onBoard(open, value) : undefined);
      })
      .catch(() => {
        if (active) {
          disconnect(true);
          setBoard(undefined);
          inspect(undefined);
          setDraft(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [request, sequence, revision, readOnly, accessRevision]);
  function reload() {
    update((v) => v + 1);
  }
  if (!view)
    return (
      <section className={css.root}>
        <p role="status">
          {lost
            ? t(
                "Board unavailable. Check your local session and permissions.",
                "Quadro indisponível. Confira sua sessão local e as permissões.",
              )
            : t("Loading local journal…", "Carregando registro local…")}
        </p>
        {lost && (
          <button onClick={reload}>{t("Retry", "Tentar novamente")}</button>
        )}
      </section>
    );
  const writable = view.writable && !readOnly && board?.readOnly === false;
  const stale =
    (!!draft && draft.sequence !== view.sequence) ||
    sequence > view.sequence ||
    (receipt ?? 0) > view.sequence;
  const open = (d: Omit<Draft, "sequence">) => {
    if (!writable) return;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    inspect(undefined);
    report("");
    const next = { ...d, sequence: view.sequence };
    waiting.current = openOf(next, []);
    setDraft(next);
  };
  const dismiss = () => {
    waiting.current = undefined;
    setDraft(undefined);
  };
  const save = async (body: Record<string, unknown>) => {
    if (!writable || !draft || busy || stale) return;
    report("");
    working(true);
    try {
      if (body.action === "import") {
        try {
          body.items = JSON.parse(String(body.items));
        } catch {
          report(
            t("Enter a valid JSON array.", "Informe uma lista JSON válida."),
          );
          return;
        }
      }
      const result = await request(path, {
        ...body,
        id: crypto.randomUUID(),
        sequence: draft.sequence,
      });
      if (result?.status !== "RECORDED") throw Error();
      dismiss();
      record(result.sequence);
      reload();
      refresh();
    } catch (error) {
      report(
        error instanceof Error && error.message.length < 160
          ? error.message
          : t(
              "Unable to confirm this change. Check the journal before retrying.",
              "Não foi possível confirmar a alteração. Confira o histórico antes de tentar novamente.",
            ),
      );
      reload();
    } finally {
      working(false);
    }
  };
  const matches = (...values: unknown[]) =>
    values.join(" ").toLowerCase().includes(query.toLowerCase().trim());
  const items = view.items.filter(
    (i) =>
      (!stage || stage === i.state) &&
      matches(
        i.key,
        i.title,
        i.acceptance,
        name(i.type),
        name(i.state),
        i.parent,
        i.sprint,
        i.evidence,
        ...i.depends,
      ),
  );
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const scope = JSON.stringify([stage, query, receipt]);
  const active = view.items.find((i) => i.key === selected);
  const locked = stale || busy || !!draft;
  const row = (item: ItemView) => (
    <ItemRow
      key={item.key}
      {...{ item, pt, writable, locked }}
      inspect={() => inspect(item.key)}
      edit={(action) => open({ item, action })}
    />
  );
  const filtered = !!stage || !!query.trim();
  return (
    <>
      <section className={css.root} aria-label={agile ? "Agile" : "Pipeline"}>
        <div className={css.toolbar}>
          {!agile && (
            <>
              <div
                className={css.switcher}
                role="group"
                aria-label={t("Layout", "Visualização")}
              >
                <button
                  aria-label={t("Show board", "Exibir quadro")}
                  aria-pressed={!list}
                  onClick={() => toggle(false)}
                >
                  <Mark type="board" />
                  {t("Board", "Quadro")}
                </button>
                <button
                  aria-label={t("Show list", "Exibir lista")}
                  aria-pressed={list}
                  onClick={() => toggle(true)}
                >
                  <Mark type="list" />
                  {t("List", "Lista")}
                </button>
              </div>
              <select
                aria-label={t("Filter stage", "Filtrar etapa")}
                value={stage}
                onChange={(e) => filter(e.target.value)}
              >
                <option value="">{t("All stages", "Todas as etapas")}</option>
                {lanes.map((lane) => (
                  <optgroup key={lane.mark} label={t(lane.en, lane.pt)}>
                    {lane.states.map((state) => (
                      <option key={state} value={state}>
                        {name(state)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {filtered && (
                <span className={css.count}>
                  {items.length} / {view.items.length}
                </span>
              )}
            </>
          )}
          {!writable && (
            <span className={css.count}>
              {t("Read only", "Somente leitura")}
            </span>
          )}
          <div className={css.commands}>
            <button
              aria-label={t("Refresh", "Atualizar")}
              title={t("Refresh", "Atualizar")}
              onClick={reload}
            >
              <Mark type="refresh" />
            </button>
            {writable && !agile && (
              <button
                disabled={locked}
                onClick={() => open({ action: "import" })}
              >
                {t("Import JSON", "Importar JSON")}
              </button>
            )}
            {writable && (
              <button
                className={css.primary}
                disabled={locked}
                onClick={() => open({ action: agile ? "sprint" : "create" })}
              >
                <Mark type="plus" />
                {agile
                  ? t("New sprint", "Nova sprint")
                  : t("New item", "Novo item")}
              </button>
            )}
          </div>
        </div>
        {(stale || receipt) && (
          <p role="status" className={css.status}>
            {stale
              ? t(
                  "New changes detected. Refresh before editing.",
                  "Há alterações. Atualize antes de editar.",
                )
              : t("Saved to local journal", "Salvo no registro local") +
                " #" +
                receipt}
          </p>
        )}
        {agile ? (
          <Agile
            {...{ view, pt, matches, writable: writable && !locked, scope }}
            retro={(sprint) => open({ action: "retro", sprint })}
          />
        ) : (
          <>
            {!items.length ? (
              <div className={css.empty}>
                <h3>
                  {view.items.length
                    ? t("No matching items", "Nenhum item encontrado")
                    : t("Backlog is empty", "Backlog vazio")}
                </h3>
                {!view.items.length && writable && (
                  <p>
                    {t(
                      "Add your first task or import a list. Agents stay idle until you start them.",
                      "Adicione uma tarefa ou importe uma lista. Os agentes só iniciam quando você solicitar.",
                    )}
                  </p>
                )}
                {view.items.length > 0 && (
                  <p>
                    {t(
                      "Try another stage or adjust your search.",
                      "Experimente outra etapa ou ajuste a busca.",
                    )}
                  </p>
                )}
                {stage && (
                  <button onClick={() => filter("")}>
                    {t("Clear stage filter", "Limpar filtro de etapa")}
                  </button>
                )}
              </div>
            ) : list ? (
              <Page data={items} scope={scope} pt={pt}>
                {(rows) => <div className={css.list}>{rows.map(row)}</div>}
              </Page>
            ) : (
              <div className={css.board}>
                {lanes.map((lane) => {
                  const data = items.filter((i) =>
                    lane.states.includes(i.state),
                  );
                  return (
                    <section
                      key={lane.mark}
                      data-lane={lane.mark}
                      className={css.lane}
                    >
                      <h3>
                        <Mark type={lane.mark} />
                        {t(lane.en, lane.pt)}
                        <span className={css.count}>{data.length}</span>
                      </h3>
                      {data.length ? (
                        <Page data={data} scope={scope} pt={pt} size={6}>
                          {(rows) => rows.map(row)}
                        </Page>
                      ) : (
                        <p>{t("No items", "Sem itens")}</p>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
            {view.graph.waves.length > 0 && (
              <details className={css.group}>
                <summary>
                  {t("Dependency waves", "Ondas de dependências")} ·{" "}
                  {view.graph.waves.length}
                </summary>
                <p>
                  {t("Critical path", "Caminho crítico")} ·{" "}
                  {view.graph.criticalPath.join(" → ")}
                </p>
                <Page data={view.graph.waves} scope="waves" pt={pt}>
                  {(rows) => (
                    <ul>
                      {rows.map((wave) => (
                        <li key={wave[0]}>
                          <b>
                            {t("Wave", "Onda")}{" "}
                            {view.graph.waves.indexOf(wave) + 1}
                          </b>
                          <span>{wave.join(" · ")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Page>
              </details>
            )}
            <Activity view={view} pt={pt} />
          </>
        )}
        {view.truncated && (
          <p>
            {t(
              "History covers the last 100 item changes.",
              "O histórico inclui as últimas 100 alterações.",
            )}
          </p>
        )}
      </section>
      {active && !draft && !agile && (
        <Drawer title={active.key} close={() => inspect(undefined)} pt={pt}>
          <ItemHistory item={active} view={view} pt={pt} />
        </Drawer>
      )}
      {writable && draft && (
        <Drawer
          trigger={opener.current}
          title={editorTitle(draft, pt)}
          close={() => {
            if (!busy) dismiss();
          }}
          pt={pt}
        >
          <Editor
            {...{
              pt,
              view,
              draft,
              save,
              stale: stale || readOnly,
              pending: busy,
              problem,
              onEdit: (fields: Fields) => {
                waiting.current = openOf(draft, fields);
              },
            }}
            cancel={dismiss}
          />
        </Drawer>
      )}
    </>
  );
}
