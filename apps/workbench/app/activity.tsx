import dynamic from "next/dynamic";
import type { PageProps } from "./types";
import { Table } from "./views";
const Replay = dynamic(() => import("./replay"), { ssr: false });

export default function Activity({
  replay,
  stale,
  gates,
  alerts,
  ...props
}: PageProps & {
  replay: boolean;
  stale: boolean;
  gates: boolean;
  alerts: { name: string; status: string }[];
}) {
  const { pt, state: s, query } = props;
  const t = (en: string, br: string) => (pt ? br : en);
  if (replay) return stale ? null : <Replay {...props} key={s.project.id} />;
  const open = s.quality.filter((g) => g.status !== "PASSED");
  return (
    <>
      <section className="sheet">
        <h2>{t("Alerts", "Alertas")}</h2>
        {alerts.length ? (
          <Table
            pt={pt}
            name={t("Alerts", "Alertas")}
            rows={alerts}
            query={query}
            action={() => (
              <a href="#overview">{t("Open missions", "Abrir missões")}</a>
            )}
          />
        ) : (
          <p>{t("Nothing needs attention.", "Nada requer atenção.")}</p>
        )}
        {gates && (
          <details>
            <summary>
              {t("Release gates not passed", "Critérios da versão pendentes")} ·{" "}
              {open.length}
            </summary>
            <Table pt={pt} rows={s.quality} cols={["name", "status"]} />
          </details>
        )}
      </section>
      <section className="sheet">
        <h2>{t("Events", "Eventos")}</h2>
        <Table
          pt={pt}
          name={t("Events", "Eventos")}
          rows={s.events.slice().reverse()}
          cols={["sequence", "action", "kind", "at"]}
          query={query}
        />
      </section>
    </>
  );
}
