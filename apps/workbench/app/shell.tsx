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
import { Records } from "./views";
import { Missions } from "./mission";
import { useInbox } from "./use-inbox";
import { human } from "./labels";
import { entries, entryOf, surfaceOf, pageOf, topics } from "./entries";
import { useActions } from "./actions";
import type { Desk } from "./desk";
import { useTyped } from "./typed";
import { fresh, serviceName, ServiceNotice, type Service } from "./service";
const Planning = dynamic(() => import("../planning"), { ssr: false });
const Board = dynamic(() => import("./board"), { ssr: false });
const Room = dynamic(() => import("./room"), { ssr: false });
const Sharing = dynamic(() => import("./sharing"), { ssr: false });
const Exchange = dynamic(() => import("./market"), { ssr: false });
const Activity = dynamic(() => import("./activity"), { ssr: false });
const Environment = dynamic(() => import("./environment"), { ssr: false });
type Props = {
  pt: boolean;
  theme: string;
  controls: ReactNode;
  state: View;
  service: Service;
  // The project data may no longer be shown.
  withheld: boolean;
  desk: Desk;
  request: RequestPort;
  logout: () => void;
  logoutAll: () => Promise<boolean>;
  refresh: () => void;
};
export default function Shell({
  pt,
  theme,
  controls,
  state: s,
  service,
  withheld,
  desk,
  request,
  logout,
  logoutAll,
  refresh,
}: Props) {
  const stale = !fresh(service),
    online = service.status === "READY";
  // What the person chose, from before the page was made again.
  type ShellChoices = { mode: string; compact: boolean; query: string };
  const before: ShellChoices | undefined = useTyped("shell", (): ShellChoices => ({
    mode,
    compact,
    query: named.current ? "" : query,
  }));
  const [locationRoute, go] = useState<string | null>(null),
    route = locationRoute ?? "",
    [visit, revisit] = useState(0),
    [query, filter] = useState(before?.query ?? ""),
    [drawer, toggle] = useState(false),
    [compact, shrink] = useState(before?.compact ?? false);
  const [mode, choose] = useState(before?.mode ?? "operator"),
    [panel, openPanel] = useState(""),
    [search, find] = useState("");
  // Whether the filter holds a name from the project and not typed text.
  const named = useRef(false);
  function filterBy(name: string) {
    named.current = !!name;
    filter(name);
  }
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
  const surfaces = s.modules.filter(
    (m) =>
      mode === "operator" ||
      (presentation
        ? ["overview", "settings", "architecture", "squad-room"].includes(m.id)
        : !["sharing", "git", "exchange", "sentinel"].includes(m.id)),
  );
  const allowed = (id: string) => surfaces.some((m) => m.id === id);
  const menu = entries.filter((e) => e.uses.some(allowed));
  const page = pageOf(route),
    entry = menu.find((e) => e === entryOf(page));
  // A joined page follows its entry. Any other page is one surface.
  const active = entry
    ? ["activity", "environment"].includes(page) || allowed(surfaceOf(page))
    : !entryOf(page) && allowed(page);
  // A known surface that the service left out. Sharing needs --live instead.
  const refused =
    page !== "sharing" &&
    topics.some(([, surface]) => surface === page) &&
    !s.modules.some((m) => m.id === page);
  const t = (en: string, br: string) => (pt ? br : en);
  const alerts = s.missions
    .filter(
      (m) =>
        ["BLOCKED", "FAILED", "SUSPENDED"].includes(m.state) &&
        !m.failure?.seen,
    )
    .map((m) => ({ name: m.id, status: m.state }));
  const leavePage = useRef(() => {});
  useEffect(() => {
    function change() {
      go(location.hash.slice(1));
      filterBy("");
      toggle(false);
      open("");
      leavePage.current();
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
    go(location.hash.slice(1));
    if (!before) window.scrollTo(0, 0);
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", key);
    };
  }, [before]);
  useEffect(() => {
    if (!document.querySelector(".content [data-drawer]"))
      title.current?.focus({ preventScroll: true });
  }, [route, visit]);
  // A new snapshot can remove or disable the control in use. Keep the keyboard
  // in the page then, and leave it alone after a click elsewhere.
  const held = useRef<WeakRef<Element> | null>(null);
  const keep = useCallback(() => {
    const el = held.current?.deref();
    if (el && document.activeElement === document.body)
      if (!el.isConnected || el.matches(":disabled"))
        title.current?.focus({ preventScroll: true });
      else held.current = null;
  }, []);
  useEffect(() => {
    const take = (e: FocusEvent) => {
      held.current = new WeakRef(e.target as Element);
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
          resumeAllowed: undefined,
          continuity: undefined,
          tasks: m.tasks.map((r) => ({ ...r, owner: "—", session: "—" })),
        })),
        events: [],
        checkpoints: [],
      }
    : s;
  const actions = useActions({
    state: shown,
    pt,
    readOnly,
    lost: stale && service.status !== "CHECKING",
    withheld,
    desk,
    request,
    refresh,
  });
  leavePage.current = actions.leave;
  const props = {
    state: shown,
    pt,
    query,
    readOnly,
    online,
    refresh,
    request,
    actions,
  };
  const display = (
    <div className="row tools">
      <label>
        {t("Presentation", "Visualização")}{" "}
        <select value={mode} onChange={(e) => choose(e.target.value)}>
          <option value="operator">{t("Operator", "Operador")}</option>
          <option value="observer">{t("Observer", "Observador")}</option>
          <option value="presentation">
            {t("Presentation", "Apresentação")}
          </option>
        </select>
      </label>
      <button aria-pressed={compact} onClick={() => shrink(!compact)}>
        {t("Compact", "Compacto")}
      </button>
    </div>
  );
  // Keep one request slot across routes, but never fetch on the provisional
  // overview before the browser has supplied the initial fragment.
  const showInbox =
    locationRoute !== null &&
    active &&
    page === "overview" &&
    mode === "operator" &&
    online &&
    !withheld;
  // A policy change can alter the shell's grants without a journal event.
  // These values invalidate a reading. Only the inbox can assess each task.
  const inboxGrants = JSON.stringify([
    s.permissions.resume,
    s.missions.map(({ id, resumeAllowed }) => [id, resumeAllowed]),
  ]);
  const inbox = useInbox(
    s.sequence,
    showInbox,
    request,
    inboxGrants,
    s.accessRevision,
  );
  const pages: Record<string, () => ReactNode> = {
    overview: () => (
      <Missions
        {...props}
        summary={mode === "operator"}
        inbox={showInbox ? inbox : null}
        clearFilter={() => filterBy("")}
      />
    ),
    pipeline: () => <Planning {...props} sequence={s.sequence} agile={false} />,
    tasks: () => (
      <Board
        {...props}
        see={(mission) => {
          location.hash = "overview";
          setTimeout(() => filterBy(mission), 50);
        }}
      />
    ),
    agile: () => <Planning {...props} sequence={s.sequence} agile />,
    "squad-room": () => <Room {...props} theme={theme} stale={stale} />,
    exchange: () => <Exchange {...props} />,
    sharing: () => <Sharing {...props} />,
    activity: () => (
      <Activity
        {...props}
        {...{ stale, alerts }}
        replay={false}
        gates={allowed("sentinel")}
      />
    ),
    replay: () => (
      <Activity {...props} {...{ stale, alerts }} replay gates={false} />
    ),
    environment: () => (
      <Environment
        {...props}
        {...{ route, visit, allowed, display, logoutAll }}
      />
    ),
  };
  const results = [
    ...menu.map((e) => ({
      name: t(e.en, e.pt),
      group: "",
      url: "#" + e.page,
      filter: "",
    })),
    ...topics
      .filter(([, surface]) => allowed(surface))
      .map(([url, surface, en, br, also = ""]) => {
        const target = entryOf(pageOf(url)),
          own = s.modules.find((m) => m.id === surface)!;
        return {
          name: t(en, br),
          group: target ? t(target.en, target.pt) : t(own.en, own.pt),
          url: "#" + url,
          filter: "",
          also,
        };
      }),
    ...(allowed("overview")
      ? s.missions.flatMap((m) =>
          m.tasks.map((task) => ({
            name: m.id + " / " + task.id,
            group: t("Missions", "Missões"),
            url: "#overview",
            filter: m.id,
          })),
        )
      : []),
    ...(
      [
        ["knowledge", s.sources],
        ["docs", [...s.specs, ...s.adrs]],
      ] as const
    ).flatMap(([id, rows]) => {
      const own = surfaces.find((m) => m.id === id);
      return own
        ? rows.map((r) => ({
            name: String(r.id),
            group: t(own.en, own.pt),
            url: own.route,
            filter: String(r.id),
          }))
        : [];
    }),
  ].filter((i) =>
    (i.name + " " + i.group + ("also" in i ? " " + i.also : ""))
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const found = usePagination(results, 12, search);
  const surface = surfaces.find((m) => m.id === page);
  const label = entry ?? surface;
  const name =
    active && label
      ? t(label.en, label.pt)
      : t("Unavailable page", "Página indisponível");
  useEffect(() => {
    document.title = name + " · Squadron";
  }, [name]);
  const searchable = active && !["sharing"].includes(page);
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
        <nav aria-label={t("Pages", "Páginas")}>
          {menu.map((e) => (
            <a
              key={e.page}
              href={"#" + e.page}
              aria-current={entry === e ? "page" : undefined}
              onClick={() => {
                toggle(false);
                open("");
              }}
            >
              <Icon id={e.icon} />
              <span>{t(e.en, e.pt)}</span>
            </a>
          ))}
        </nav>
        {!presentation && !withheld && allowed("infrastructure") && (
          <a className="project" href="#projects">
            <small>{t("Project", "Projeto")}</small>
            <span>{s.project.id}</span>
          </a>
        )}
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
          <span className="grow" />
          <button
            className="search"
            disabled={withheld}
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
          {!withheld && allowed("replay") && (
            <a
              className="bell"
              href="#activity"
              aria-label={t("Alerts", "Alertas") + " · " + alerts.length}
            >
              <Icon id="bell" />
              {alerts.length > 0 && (
                <span className="count">{alerts.length}</span>
              )}
            </a>
          )}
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
          data-route={active ? page : "denied"}
        >
          <div className="title">
            <h1 id="content" tabIndex={-1} ref={title}>
              {name}
            </h1>
            {entry?.tabs && active && (
              <nav className="tabs" aria-label={name}>
                {entry.tabs
                  .filter(([id]) => id === "activity" || allowed(surfaceOf(id)))
                  .map(([id, en, br]) => (
                    <a
                      key={id}
                      href={"#" + id}
                      aria-current={page === id ? "page" : undefined}
                    >
                      {t(en, br)}
                    </a>
                  ))}
              </nav>
            )}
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
                  onChange={(e) => {
                    // An edit can still contain the project-supplied name.
                    if (!e.target.value) named.current = false;
                    filter(e.target.value);
                  }}
                />
              </label>
            )}
          </div>
          <ServiceNotice {...{ service, pt, withheld }} view={s} />
          {actions.view}
          {mode !== "operator" && (
            <p>
              {t("Read only", "Somente leitura")} · {mode}
            </p>
          )}
          {withheld ? null : !active ? (
            <>
              {refused && <p>{human("NOT_ALLOWED", pt)}</p>}
              <a href="#overview">
                {t("Return to missions", "Voltar às missões")}
              </a>
            </>
          ) : pages[page] ? (
            page === "squad-room" ? (
              <div className="room-frame">{pages[page]()}</div>
            ) : (
              pages[page]()
            )
          ) : (
            <Records key={page} route={page} {...props} />
          )}
        </main>
      </div>
      {panel && !withheld && (
        <Drawer
          key={panel}
          pt={pt}
          close={() => open("")}
          title={t("Search workspace", "Buscar no projeto")}
        >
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
                  // The browser reports no change for the address in use.
                  if (r.url === location.hash) {
                    filterBy("");
                    revisit((n) => n + 1);
                  }
                  if (r.filter) setTimeout(() => filterBy(r.filter), 50);
                }}
              >
                {r.name}
                {r.group ? <small>{r.group}</small> : <Icon id="arrow" />}
              </a>
            ))}
            <Pagination {...found.controls} pt={pt} />
            {!results.length && <p>{t("No matches", "Sem resultados")}</p>}
          </>
        </Drawer>
      )}
    </div>
  );
}
