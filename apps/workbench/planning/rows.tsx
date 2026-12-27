import type { ReactNode } from "react";
import { Pagination, usePagination } from "../app/pagination";
import type {
  ItemView,
  PlanningView,
  State,
} from "../../../src/planning/contracts";
import { locale } from "./labels";
import css from "./planning.module.css";

export function Page<T>({
  data,
  size = 12,
  scope,
  pt,
  children,
}: {
  data: T[];
  size?: number;
  scope: string;
  pt: boolean;
  children: (rows: T[]) => ReactNode;
}) {
  const paging = usePagination(data, size, scope);
  return (
    <>
      {children(paging.rows)}
      <Pagination {...paging.controls} pt={pt} />
    </>
  );
}

const marks = {
  board: "M3 4h18v16H3zM9 4v16M15 4v16",
  list: "M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  plus: "M12 5v14M5 12h14",
  refresh: "M19 10a7.5 7.5 0 1 0-1 7M19 4v6h-6",
  edit: "M4 20l4-1L20 7l-3-3L5 16zM14 7l3 3",
  move: "M4 12h15m-5-5 5 5-5 5",
  backlog: "M4 5h16v4H4zM4 13h16M4 18h10",
  delivery: "M12 3a9 9 0 1 1-9 9M12 3v9h9M4 8l.3-.4M7 5l.4-.3",
  review: "M6 5h12v16H6zM9 3h6v4H9zM9 14l2 2 4-5",
  hold: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M10 8v8M14 8v8",
};
export function Mark({ type }: { type: keyof typeof marks }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      <path d={marks[type]} />
    </svg>
  );
}

export const lanes: {
  mark: keyof typeof marks;
  en: string;
  pt: string;
  states: State[];
}[] = [
  {
    mark: "backlog",
    en: "Backlog",
    pt: "Backlog",
    states: ["backlog", "specification", "planning", "reopened"],
  },
  {
    mark: "delivery",
    en: "Delivery",
    pt: "Entrega",
    states: ["ready", "in_progress"],
  },
  {
    mark: "review",
    en: "Review & done",
    pt: "Revisão e conclusão",
    states: ["review", "verification", "harness_e2e", "done"],
  },
  {
    mark: "hold",
    en: "Stopped",
    pt: "Interrompidos",
    states: ["blocked", "failed", "canceled"],
  },
];

export function ItemRow({
  item: i,
  pt,
  writable,
  locked,
  inspect,
  edit,
}: {
  item: ItemView;
  pt: boolean;
  writable: boolean;
  locked: boolean;
  inspect: () => void;
  edit: (mode: "move" | "edit") => void;
}) {
  const { t, name } = locale(pt);
  const move = t("Move", "Mover"),
    change = t("Edit", "Editar");
  return (
    <article className={css.item}>
      <div className={css.ident}>
        <span>{i.key}</span>
        <span>{name(i.type)}</span>
      </div>
      <h4>
        <button
          className={css.open}
          disabled={locked}
          aria-label={i.title + " · " + t("Details", "Detalhes") + " " + i.key}
          onClick={inspect}
        >
          {i.title}
        </button>
      </h4>
      <div className={css.tags}>
        {i.sprint && <span>{i.sprint}</span>}
        {i.points !== null && <span>{i.points} pt</span>}
        {i.parent && (
          <span>
            {t("Parent", "Item superior")} {i.parent}
          </span>
        )}
      </div>
      <div className={css.stage} data-stage={i.state}>
        {name(i.state)}
      </div>
      {writable && (
        <div className={css.actions}>
          {!!i.allowed.length && (
            <button
              aria-label={move + " " + i.key}
              disabled={locked}
              onClick={() => edit("move")}
            >
              {move}
              <Mark type="move" />
            </button>
          )}
          {i.editable && (
            <button
              aria-label={change + " " + i.key}
              title={change}
              disabled={locked}
              onClick={() => edit("edit")}
            >
              <Mark type="edit" />
            </button>
          )}
        </div>
      )}
      {!!i.blockedBy.length && (
        <p className={css.hold}>
          {t("Waiting for", "Aguardando")} {i.blockedBy.join(", ")}
        </p>
      )}
      {i.state === "review" && (
        <p className={css.hold}>
          {t(
            "Verification needs an independent review.",
            "A verificação depende de revisão independente.",
          )}
        </p>
      )}
    </article>
  );
}
export function ItemHistory({
  item: i,
  view,
  pt,
}: {
  item: ItemView;
  view: PlanningView;
  pt: boolean;
}) {
  const { t, name, date } = locale(pt);
  const data = view.history.filter((h) => h.key === i.key).reverse();
  return (
    <section className={css.history}>
      <h3>{i.title}</h3>
      <dl>
        {[
          [t("Stage", "Etapa"), name(i.state)],
          [t("Owner", "Responsável"), t("Local operator", "Operador local")],
          [
            t("Source", "Origem"),
            (i.source === "import"
              ? t("Imported", "Importado")
              : t("Local", "Local")) +
              " · v" +
              i.version,
          ],
          [t("Acceptance criterion", "Critério de aceitação"), i.acceptance],
          [
            t("Prerequisites", "Pré-requisitos"),
            i.depends.join(", ") || t("None", "Nenhum"),
          ],
          [
            t("Evidence", "Evidência"),
            i.evidence ?? t("No link yet", "Sem vínculo"),
          ],
        ].map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3>{t("Recent changes", "Alterações recentes")}</h3>
      {!data.length && (
        <p>
          {t(
            "No changes in the latest 100 events.",
            "Sem alterações nos últimos 100 eventos.",
          )}
        </p>
      )}
      <Page data={data} scope={i.key} pt={pt}>
        {(rows) => (
          <ol>
            {rows.map((h) => (
              <li key={h.sequence}>
                <span>{name(h.state)}</span>
                <span>
                  #{h.sequence} · {date(h.at)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Page>
    </section>
  );
}
export function Activity({ view, pt }: { view: PlanningView; pt: boolean }) {
  const { t, date } = locale(pt);
  const groups: { label: string; data: PlanningView["gates"] }[] = [
    {
      label: t("Tasks", "Tarefas"),
      data: view.execution.map((v) => ({
        ...v,
        status: v.state,
        id: v.id + " · " + v.mission,
      })),
    },
    { label: t("Gates", "Controles"), data: view.gates },
    { label: t("Approvals", "Aprovações"), data: view.approvals },
    { label: t("Evidence", "Evidências"), data: view.evidence },
  ];
  return (
    <details className={css.group}>
      <summary>{t("Maestro activity", "Atividade do Maestro")}</summary>
      {groups.map(({ label, data }) => (
        <section key={label}>
          <h4>
            {label} · {data.length}
          </h4>
          {data.length > 0 && (
            <Page data={data.slice().reverse()} scope={label} pt={pt}>
              {(rows) => (
                <ul>
                  {rows.map((v) => (
                    <li key={v.id}>
                      <span>{v.id}</span>
                      <span>{v.status}</span>
                      <time dateTime={v.at}>{date(v.at)}</time>
                    </li>
                  ))}
                </ul>
              )}
            </Page>
          )}
        </section>
      ))}
    </details>
  );
}
