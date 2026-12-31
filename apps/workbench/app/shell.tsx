"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { Drawer } from "./drawer";
import { Pagination, usePagination } from "./pagination";
import { Icon, Mark, Credit } from "./controls";
import type { View, RequestPort } from "./types";
import { when } from "./types";
import { Overview, Records, Table } from "./views";
import { useActions } from "./actions";
import { SignOutAll } from "./access";
import { fresh, serviceName, ServiceNotice, type Service } from "./service";
const Planning = dynamic(() => import("../planning"), { ssr: false });
const Room = dynamic(() => import("./room"), { ssr: false });
const Sharing = dynamic(() => import("./sharing"), { ssr: false });
const Exchange = dynamic(() => import("./market"), { ssr: false });
const Replay = dynamic(() => import("./replay"), { ssr: false });
type Props = {
  pt: boolean;
  theme: string;
  controls: ReactNode;
  state: View;
  service: Service;
  request: RequestPort;
  logout: () => void;
  logoutAll: () => Promise<boolean>;
  refresh: () => void;
};
const groups = [
  ["workspace", "Workspace", "Espaço de trabalho"],
  ["assurance", "Engineering", "Engenharia"],
  ["operations", "Operations", "Operações"],
];
export default function Shell({
  pt,
  theme,
  controls,
  state: s,
  service,
  request,
  logout,
  logoutAll,
  refresh,
}: Props) {
  const stale = !fresh(service),
    online = service.status === "READY";
  const [route, go] = useState("overview"),
    [query, filter] = useState(""),
    [drawer, toggle] = useState(false),
    [compact, shrink] = useState(false);
  const [mode, choose] = useState("operator"),
    [panel, openPanel] = useState(""),
    [search, find] = useState("");
  const navToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!drawer) return;
    const menu = document.querySelector<HTMLElement>(
      ".rail nav a[aria-current=page]",
    );
    menu?.focus();
    const trigger = navToggle.current;
    return () => {
      if (!document.activeElement?.closest("[data-drawer]"))
        trigger?.focus({ preventScroll: true });
    };
  }, [drawer]);
  const title = useRef<HTMLHeadingElement>(null);
  function open(value: string) {
    if (value && document.querySelector(".content [data-drawer],:fullscreen"))
      return;
    openPanel(value);
    toggle(false);
    find("");
  }
  useEffect(() => {
    if (!panel) return;
    function outside(event: FocusEvent) {
      if (event.target instanceof Element && event.target.closest(".content"))
        open("");
    }
    document.addEventListener("focusin", outside);
    return () => document.removeEventListener("focusin", outside);
  }, [panel]);
  const presentation = mode === "presentation",
    readOnly = mode !== "operator" || !online;
  const modules = s.modules.filter(
    (m) =>
      mode === "operator" ||
      (presentation
        ? ["overview", "settings", "architecture", "squad-room"].includes(m.id)
        : !["sharing", "git", "exchange", "sentinel"].includes(m.id)),
  );
  const active = modules.find((m) => m.id === route);
  const t = (en: string, br: string) => (pt ? br : en);
  const notices = s.quality
    .filter((r) => r.status !== "PASSED")
    .map((r) => ({ name: r.name, status: r.status }))
    .concat(
      s.missions
        .filter(
          (m) =>
            ["BLOCKED", "FAILED", "SUSPENDED"].includes(m.state) &&
            !m.failure?.seen,
        )
        .map((m) => ({ name: m.id, status: m.state })),
    );
  const closeReview = useRef(() => {});
  useEffect(() => {
    function change() {
      go(location.hash.slice(1) || "overview");
      filter("");
      toggle(false);
      open("");
      closeReview.current();
      window.scrollTo(0, 0);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") toggle(false);
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        !e.altKey
      ) {
        e.preventDefault();
        open("find");
      }
      const field = document.querySelector<HTMLElement>(".title .filter input");
      if (
        e.key === "/" &&
        field &&
        !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing) &&
        !document.querySelector("[data-drawer],:fullscreen") &&
        !(e.target as Element).closest?.("input,textarea,select")
      ) {
        e.preventDefault();
        field.focus();
      }
    }
    change();
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [route]);
  // A new snapshot can remove or disable the control in use. Keep the keyboard
  // in the page then, and leave it alone after a click elsewhere.
  const held = useRef<Element | null>(null);
  const keep = useCallback(() => {
    const el = held.current;
    if (el && document.activeElement === document.body)
      if (!el.isConnected || el.matches(":disabled"))
        title.current?.focus({ preventScroll: true });
      else held.current = null;
  }, []);
  useEffect(() => {
    const take = (e: FocusEvent) => {
      held.current = e.target as Element;
    };
    // The browser reports a removed control before it leaves the page.
    const leave = () => window.setTimeout(keep);
    document.addEventListener("focusin", take);
    document.addEventListener("focusout", leave);
    return () => {
      document.removeEventListener("focusin", take);
      document.removeEventListener("focusout", leave);
    };
  }, [keep]);
  // After a drawer had its turn to give the focus back.
  useEffect(() => {
    window.setTimeout(keep);
  });
  const shown: View = presentation
    ? {
        ...s,
        permissions: {},
        setup: {},
        missions: s.missions.map((m) => ({
          ...m,
          session: "—",
          failure: null,
          continuity: undefined,
          tasks: m.tasks.map((r) => ({ ...r, owner: "—", session: "—" })),
        })),
        events: [],
        checkpoints: [],
      }
    : s;
  const actions = useActions({ state: shown, pt, readOnly, request, refresh });
  closeReview.current = actions.close;
  const props = {
    state: shown,
    pt,
    query,
    readOnly,
    refresh,
    request,
    actions,
  };
  const pages: Record<string, () => ReactNode> = {
    overview: () => <Overview {...props} />,
    pipeline: () => <Planning {...props} sequence={s.sequence} agile={false} />,
    agile: () => <Planning {...props} sequence={s.sequence} agile />,
    "squad-room": () => <Room {...props} key={theme} stale={stale} />,
    exchange: () => <Exchange {...props} />,
    sharing: () => <Sharing {...props} />,
    replay: () => (stale ? null : <Replay {...props} key={s.project.id} />),
  };
  const results = modules
    .flatMap((m) => {
      const row = {
        name: pt ? m.pt : m.en,
        url: m.route,
        group: pt ? m.pt : m.en,
      };
      const list =
        m.id === "architecture"
          ? s.missions.flatMap((a) => a.tasks.map((i) => a.id + " / " + i.id))
          : m.id === "knowledge"
            ? s.sources.map((r) => String(r.id))
            : m.id === "docs"
              ? [...s.specs, ...s.adrs].map((r) => String(r.id))
              : [];
      return [row, ...list.map((name) => ({ ...row, name }))];
    })
    .filter((i) => i.name.toLowerCase().includes(search.trim().toLowerCase()));
  const found = usePagination(results, 12, search);
  const name = active
    ? t(active.en, active.pt)
    : t("Unavailable page", "Página indisponível");
  const group = groups.find(([id]) => id === active?.group);
  useEffect(() => {
    document.title = name + " · Squadron";
  }, [name]);
  const searchable = !["overview", "sharing"].includes(route);
  const stamp = new Date(s.at).toLocaleTimeString(pt ? "pt-BR" : "en", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div
      className={
        "shell " +
        (drawer ? "drawer " : "") +
        (compact ? "compact " : "") +
        (presentation ? "presentation" : "")
      }
    >
      <a
        className="skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          title.current?.focus();
        }}
      >
        {t("Skip navigation", "Ir ao conteúdo")}
      </a>
      {drawer && (
        <button
          className="scrim"
          aria-label={t("Close", "Fechar")}
          onClick={() => toggle(false)}
        />
      )}
      <aside className="rail">
        <div className="rail-title">
          <Mark />
          <button
            className="plain menu"
            aria-label={t("Close navigation", "Fechar navegação")}
            onClick={() => toggle(false)}
          >
            <Icon id="close" />
          </button>
        </div>
        {!presentation && (
          <button className="project" onClick={() => open("workspace")}>
            <Icon id="infrastructure" />
            <span>{s.project.id}</span>
            <Icon id="down" />
          </button>
        )}
        <nav aria-label={t("Pages", "Páginas")}>
          {groups.map(([group, en, br]) => (
            <section
              hidden={!modules.some((m) => m.group === group)}
              key={group}
            >
              <small>{t(en, br)}</small>
              {modules
                .filter((m) => m.group === group)
                .map((m) => (
                  <a
                    key={m.id}
                    href={m.route}
                    aria-current={route === m.id ? "page" : undefined}
                    onClick={() => {
                      toggle(false);
                      open("");
                    }}
                  >
                    <Icon id={m.id} />
                    <span>{pt ? m.pt : m.en}</span>
                  </a>
                ))}
            </section>
          ))}
        </nav>
        <Credit pt={pt} />
      </aside>
      <div className="workspace">
        <header className="top">
          <button
            ref={navToggle}
            aria-expanded={drawer}
            aria-label={t("Navigation", "Navegação")}
            className="menu"
            onClick={() => toggle(!drawer)}
          >
            <Icon id="menu" />
          </button>
          <div className="crumb">
            <Icon id={active?.id ?? "overview"} />
            <b>{group ? t(group[1], group[2]) : "Squadron"}</b>
          </div>
          <span className="grow" />
          <button
            className="search"
            aria-label={t("Search workspace", "Buscar no projeto")}
            onClick={() => open("find")}
          >
            <Icon id="search" />
            <span>{t("Search workspace", "Buscar no projeto")}</span>
            <kbd>Ctrl K</kbd>
          </button>
          <button
            onClick={refresh}
            className={online ? "ok" : "warn"}
            aria-label={
              serviceName(service, pt) +
              " · " +
              t("Refresh snapshot", "Atualizar dados")
            }
            title={
              t("Refresh", "Atualizar") +
              " · #" +
              s.sequence +
              " · " +
              when(s.at, pt)
            }
          >
            <span className="pulse" />
            <span className="connection">{serviceName(service, pt)}</span>
          </button>
          <button
            aria-label={t("Attention", "Atenção") + " · " + notices.length}
            onClick={() => open("alerts")}
          >
            <Icon id="bell" />
            {notices.length > 0 && (
              <span className="count">{notices.length}</span>
            )}
          </button>
          {controls}
          <button
            id="logout"
            aria-label={t("Sign out", "Sair")}
            title={t("Sign out", "Sair")}
            onClick={logout}
          >
            <Icon id="exit" />
          </button>
        </header>
        <main
          onClickCapture={() => {
            if (panel) open("");
          }}
          className="content"
          data-route={active?.id ?? "denied"}
        >
          <div className="title">
            <h1 id="content" tabIndex={-1} ref={title}>
              {name}
            </h1>
            <small title={when(s.at, pt)}>
              {t("Updated", "Atualizado")} {stamp} · #{s.sequence}
            </small>
            {searchable && (
              <label className="filter">
                <Icon id="search" />
                <input
                  type="search"
                  aria-label={t("Filter page", "Filtrar página")}
                  placeholder={t("Filter…", "Filtrar…")}
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
              </label>
            )}
          </div>
          <ServiceNotice service={service} view={s} pt={pt} />
          {actions.view}
          {mode !== "operator" && (
            <p>
              {t("Read only", "Somente leitura")} · {mode}
            </p>
          )}
          {route === "settings" && active && (
            <section className="sheet row">
              <label>
                {t("Presentation", "Visualização")}{" "}
                <select value={mode} onChange={(e) => choose(e.target.value)}>
                  <option value="operator">{t("Operator", "Operador")}</option>
                  <option value="observer">
                    {t("Observer", "Observador")}
                  </option>
                  <option value="presentation">
                    {t("Presentation", "Apresentação")}
                  </option>
                </select>
              </label>
              <button aria-pressed={compact} onClick={() => shrink(!compact)}>
                {t("Compact", "Compacto")}
              </button>
              <SignOutAll pt={pt} end={logoutAll} />
            </section>
          )}
          {!active ? (
            <a href="#overview">
              {t("Return to overview", "Voltar ao início")}
            </a>
          ) : pages[route] ? (
            route === "squad-room" ? (
              <div className="room-frame">{pages[route]()}</div>
            ) : (
              pages[route]()
            )
          ) : (
            <Records key={route} route={route} {...props} />
          )}
        </main>
      </div>
      {panel && (
        <Drawer
          key={panel}
          pt={pt}
          close={() => open("")}
          title={
            panel === "find"
              ? t("Search workspace", "Buscar no projeto")
              : panel === "alerts"
                ? t("Needs attention", "Requer atenção")
                : t("Workspace", "Projeto")
          }
        >
          {panel === "find" ? (
            <>
              <input
                type="search"
                placeholder={t(
                  "Pages, tasks and documents",
                  "Páginas, tarefas e documentos",
                )}
                aria-label={t("Search", "Buscar")}
                value={search}
                onChange={(e) => find(e.target.value)}
              />
              {found.rows.map((r, i) => (
                <a
                  key={i}
                  href={r.url}
                  onClick={() => {
                    open("");
                    if (r.name !== r.group)
                      setTimeout(() => filter(r.name.split(" / ").at(-1)!), 50);
                  }}
                >
                  {r.name}
                  {r.name !== r.group ? (
                    <small>{r.group}</small>
                  ) : (
                    <Icon id="arrow" />
                  )}
                </a>
              ))}
              <Pagination {...found.controls} pt={pt} />
              {!results.length && <p>{t("No matches", "Sem resultados")}</p>}
            </>
          ) : panel === "alerts" ? (
            <Table rows={notices} pt={pt} />
          ) : (
            <>
              <p>
                {s.federation.workspace} · {s.project.id}
              </p>
              <Table rows={s.federation.members} pt={pt} />
              <p>
                {t(
                  "For a different project, run squadron ui in that project on another port.",
                  "Para trocar de projeto, execute squadron ui no outro projeto em outra porta.",
                )}
              </p>
            </>
          )}
        </Drawer>
      )}
    </div>
  );
}
