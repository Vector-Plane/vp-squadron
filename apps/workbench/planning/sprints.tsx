import type { PlanningView, State } from "../../../src/planning/contracts";
import { locale } from "./labels";
import { Page } from "./rows";
import css from "./planning.module.css";

type Cycle = PlanningView["sprints"][number];
type Props = {
  scope: string;
  view: PlanningView;
  pt: boolean;
  matches: (...values: unknown[]) => boolean;
  writable: boolean;
  retro: (sprint: Cycle) => void;
};
export function Agile({ view, pt, matches, writable, retro, scope }: Props) {
  const { t, name, day, date } = locale(pt);
  const { metrics: m } = view;
  const states = Array.from(
    new Set(view.flow.flatMap((v) => Object.keys(v.metrics.counts))),
  ) as State[];
  const duration = (ms: number | null) =>
    ms === null
      ? t("Unknown", "Desconhecido")
      : Math.round(ms / 60000) + " min";
  const cycles = view.sprints.filter((s) =>
    matches(
      s.key,
      s.title,
      s.method,
      s.note,
      ...view.items
        .filter((i) => i.sprint === s.key)
        .map((i) => i.key + " " + i.title),
    ),
  );
  cycles.sort((a, b) => b.start.localeCompare(a.start));
  return (
    <>
      <section className={css.sprintHeader}>
        <h3>{t("Project totals", "Totais do projeto")}</h3>
        <span>{t("Canceled items excluded", "Sem itens cancelados")}</span>
      </section>
      <dl className={css.totals}>
        {[
          [t("Completed", "Concluídos"), m.done + " / " + m.count],
          [t("Estimated points", "Pontos estimados"), m.points],
          [t("Without estimate", "Sem estimativa"), m.unestimated],
          [t("Mean lead time", "Tempo médio de entrega"), duration(m.leadMs)],
          [t("Mean cycle time", "Tempo médio de ciclo"), duration(m.cycleMs)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!cycles.length && (
        <div className={css.empty}>
          <h3>
            {view.sprints.length
              ? t("No matching sprints", "Nenhuma sprint encontrada")
              : t("No sprints yet", "Nenhuma sprint criada")}
          </h3>
          {writable && !view.sprints.length && (
            <p>
              {t(
                "Create a sprint, then assign items in Pipeline.",
                "Crie uma sprint e associe os itens no Pipeline.",
              )}
            </p>
          )}
        </div>
      )}
      <Page data={cycles} scope={scope} pt={pt}>
        {(page) => (
          <div className={css.cycles}>
            {page.map((s) => {
              const assigned = view.items.filter(
                (i) => i.sprint === s.key && i.state !== "canceled",
              );
              const excess = s.metrics.points - s.capacity;
              return (
                <article key={s.key} className={css.cycle}>
                  <div>
                    <div className={css.ident}>
                      <span>{s.key}</span>
                      <span>
                        {
                          {
                            scrum: "Scrum",
                            kanban: "Kanban",
                            scrumban: "Scrumban",
                          }[s.method]
                        }
                      </span>
                    </div>
                    <h3>{s.title}</h3>
                    <p>
                      {day(s.start)} – {day(s.end)}
                    </p>
                  </div>
                  <div>
                    <p>
                      {t("Planned", "Planejado")}{" "}
                      <b>
                        {s.metrics.points} / {s.capacity} pt
                      </b>
                    </p>
                    {s.capacity > 0 && (
                      <meter
                        aria-label={
                          t("Allocated capacity", "Capacidade alocada") +
                          " " +
                          s.key
                        }
                        value={Math.min(s.metrics.points, s.capacity)}
                        max={s.capacity}
                      />
                    )}
                    {excess > 0 && (
                      <p className={css.hold}>
                        {excess}{" "}
                        {t("pt over capacity", "pt acima da capacidade")}
                      </p>
                    )}
                    {s.metrics.unestimated > 0 && (
                      <p>
                        {t("Without estimate", "Sem estimativa")} ·{" "}
                        {s.metrics.unestimated}
                      </p>
                    )}
                  </div>
                  {writable && (
                    <button
                      aria-label={
                        t("Retrospective", "Retrospectiva") + " " + s.key
                      }
                      onClick={() => retro(s)}
                    >
                      {t("Retrospective", "Retrospectiva")}
                    </button>
                  )}
                  {s.note && (
                    <p className={css.wide}>
                      {t("Retrospective", "Retrospectiva")} · {s.note}
                    </p>
                  )}
                  {!!assigned.length && (
                    <details className={css.group}>
                      <summary>
                        {t("Work items", "Itens")} · {assigned.length}
                      </summary>
                      <Page data={assigned} scope={s.key} pt={pt}>
                        {(rows) => (
                          <ul>
                            {rows.map((i) => (
                              <li key={i.key}>
                                <span>
                                  {i.key} · {i.title}
                                </span>
                                <span>{name(i.state)}</span>
                                <span>
                                  {i.points === null
                                    ? t("Unestimated", "Sem estimativa")
                                    : i.points + " pt"}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Page>
                    </details>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </Page>
      {view.flow.length > 0 && (
        <details className={css.group}>
          <summary>
            {t(
              "Burnup, burndown and cumulative flow",
              "Pontos entregues, restantes e fluxo acumulado",
            )}
          </summary>
          <p>
            {t(
              "Each row shows project totals at a journal event. Points exclude unestimated work. Stage counts include it.",
              "Cada linha mostra os totais do projeto em um evento. Itens sem estimativa contam nas etapas e ficam fora da soma de pontos.",
            )}
          </p>
          <Page data={view.flow.slice().reverse()} scope="flow" pt={pt}>
            {(page) => (
              <div
                role="region"
                className={css.scroll}
                tabIndex={0}
                aria-label={t("Flow history", "Histórico do fluxo")}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t("Event", "Evento")}</th>
                      <th scope="col">{t("Done · pt", "Entregues · pt")}</th>
                      <th scope="col">{t("Left · pt", "Restantes · pt")}</th>
                      {states.map((state) => (
                        <th scope="col" key={state}>
                          {name(state)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.map((e) => (
                      <tr key={e.sequence}>
                        <th scope="row">
                          #{e.sequence} · {date(e.at)}
                        </th>
                        <td>{e.metrics.burnup}</td>
                        <td>{e.metrics.remaining}</td>
                        {states.map((state) => (
                          <td key={state}>{e.metrics.counts[state] ?? 0}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Page>
        </details>
      )}
    </>
  );
}
