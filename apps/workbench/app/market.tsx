import { useEffect, useState } from "react";
import { useTyped } from "./typed";
import type { PageProps, Row } from "./types";
import type { PackageView } from "../../../src/exchange/sdk";
import { Pagination, usePagination } from "./pagination";
import { Table } from "./views";
type Result = {
  packages: PackageView[];
  registries: Row[];
  status: string;
  rejected: number;
};
export default function Exchange({ pt, request, query, state }: PageProps) {
  const kept = useTyped("market", (): string | undefined => name || undefined);
  const [view, set] = useState<Result>(),
    [failed, fail] = useState(false),
    [kind, select] = useState(""),
    [installed, only] = useState(false),
    [handle, inspect] = useState(""),
    [name, type] = useState(kept ?? "");
  const t = (a: string, b: string) => (pt ? b : a);
  useEffect(() => {
    let active = true;
    request("/api/exchange")
      .then((r) => {
        if (active) {
          set(r);
          fail(false);
        }
      })
      .catch(() => {
        if (active) {
          fail(true);
          set(undefined);
        }
      });
    return () => {
      active = false;
    };
  }, [request, state.sequence]);
  const matches = (view?.packages ?? []).filter(
    (p) =>
      (!installed || p.installed) &&
      (!kind || p.kind === kind) &&
      [
        p.id,
        p.version,
        p.license,
        p.publisher,
        p.trust,
        p.origin,
        p.channel,
        p.status,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const paging = usePagination(
    matches,
    12,
    JSON.stringify([kind, installed, query]),
  );
  if (!view)
    return (
      <p role="status">
        {failed
          ? t(
              "Unavailable. Check registry policy.",
              "Verifique a política de registro.",
            )
          : t("Reading local manifests…", "Lendo manifestos locais…")}
      </p>
    );
  const id = (p: PackageView) =>
    p.kind.toLowerCase() + ":" + p.id + "@" + p.version;
  const key = (p: PackageView) => p.origin + id(p) + p.digest;
  const item = paging.rows.find((p) => key(p) === handle) ?? paging.rows[0];
  return (
    <>
      <div className="row tools">
        <select
          aria-label={t("Category", "Categoria")}
          value={kind}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">{t("All kinds", "Todos os tipos")}</option>
          {Array.from(new Set(view.packages.map((p) => p.kind))).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button aria-pressed={installed} onClick={() => only(!installed)}>
          {t("Installed", "Instalados")}
        </button>
        <small>
          {matches.length} · {view.status} · {view.rejected}{" "}
          {t("rejected", "rejeitados")}
        </small>
      </div>
      <div className="grid market">
        <section className="sheet">
          <h2>{t("Local catalog", "Catálogo local")}</h2>
          {!item && <p>{t("No results", "Sem resultados")}</p>}
          <div className="catalog">
            {paging.rows.map((p) => (
              <button
                key={key(p)}
                aria-pressed={item === p}
                onClick={() => inspect(key(p))}
              >
                <strong>{p.id}</strong>
                <small>
                  {p.kind} · {p.version} · {p.status}
                </small>
              </button>
            ))}
          </div>
          <Pagination pt={pt} {...paging.controls} />
        </section>
        {item && (
          <section className="sheet">
            <h2>{item.id}</h2>
            <p>
              {item.publisher} · {item.version} · {item.channel}
            </p>
            <Table
              pt={pt}
              rows={Object.entries(item)
                .filter(
                  ([k]) =>
                    !["publisher", "version", "id", "channel"].includes(k),
                )
                .map(([name, value]) => ({ name, value }))}
            />
            <h3>
              {t("Review in the local terminal", "Revisar no terminal local")}
            </h3>
            <code>squadron exchange info {id(item)}</code>
            {["Plugin", "Skill", "Pack"].includes(item.kind) && (
              <p>
                <code>squadron exchange install {id(item)} --plan</code>
              </p>
            )}
            <p>
              {t(
                "A plan grants no permissions. Review signatures, provenance and requested effects before any installation.",
                "O plano não concede permissões. Confira assinatura, procedência e efeitos antes da instalação.",
              )}
            </p>
          </section>
        )}
      </div>
      <section className="sheet">
        <h2>{t("Registry freshness", "Atualização dos registros")}</h2>
        <Table rows={view.registries} pt={pt} />
      </section>
      <section className="sheet">
        <h2>{t("Publisher preview", "Prévia do autor")}</h2>
        <label>
          {t("Local plugin ID", "ID do plugin local")}
          <input
            placeholder="namespace.name"
            value={name}
            maxLength={60}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        {/^[a-z][a-z0-9-]+\.[a-z][a-z0-9-]+$/.test(name) &&
        !name.startsWith("squadron.") ? (
          <p>
            <code>squadron exchange init --kind plugin --id {name} --plan</code>
          </p>
        ) : (
          <p>
            {t(
              "Choose your own namespace. Publication is disabled.",
              "Use seu próprio namespace. Publicação desativada.",
            )}
          </p>
        )}
      </section>
    </>
  );
}
