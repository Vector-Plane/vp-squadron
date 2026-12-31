"use client";
import { useLayoutEffect, useRef, useState } from "react";
import css from "./board.module.css";
import { Drawer } from "./drawer";
import {
  colors,
  columns,
  focus,
  inColumn,
  remember,
  stationsOf,
  worded,
  type Memory,
  type Station,
} from "./tasks";
import type { PageProps, View } from "./types";

// Every task of one mission, in the column of its recorded state. It moves when
// the service reports another state. Nothing here changes the mission.
export default function Board({
  state: view,
  pt,
  query,
  online,
  see,
}: PageProps & { see: (mission: string) => void }) {
  const t = (en: string, br: string) => (pt ? br : en);
  const [chosen, choose] = useState(""),
    [opened, open] = useState("");
  const [seen, note] = useState<{ view: View; memory: Memory }>(() => ({
    view,
    memory: remember(new Map(), view),
  }));
  if (seen.view !== view) note({ view, memory: remember(seen.memory, view) });
  const mission =
    view.missions.find((m) => m.id === chosen) ?? focus(view.missions);
  // It stays here until the reader chooses another, or it is no longer listed.
  if (mission && mission.id !== chosen) turn(mission.id);
  function turn(id: string) {
    choose(id);
    open("");
  }
  const root = useRef<HTMLDivElement>(null),
    held = useRef<HTMLElement | null>(null);
  // A card that changes its column is a new element. The keyboard stays on it,
  // unless the reader left the card before.
  useLayoutEffect(() => {
    const el = held.current;
    if (!el || el.isConnected || document.activeElement !== document.body)
      return;
    root.current
      ?.querySelector<HTMLElement>(
        `[data-task="${CSS.escape(el.dataset.task!)}"]`,
      )
      ?.focus({ preventScroll: true });
  }, [view]);
  if (!mission)
    return (
      <p>
        {t(
          "No missions yet. The tasks appear here when you plan one.",
          "Nenhuma missão ainda. As tarefas aparecem aqui quando você planejar uma.",
        )}
      </p>
    );
  // The times come from the service, so its clock is the one to compare with.
  const now = Date.parse(view.at);
  const all = stationsOf(view, mission, online, now, pt, true, seen.memory);
  // The record says that it runs, and the service sees no session that runs it.
  const lost =
    online &&
    mission.state === "RUNNING" &&
    mission.tasks.some((task) => task.waits?.for === "MISSION");
  const wanted = query.trim().toLowerCase();
  const tasks = all.filter((s) =>
    [s.name, s.headline, s.reason, s.who, s.state, s.person, s.area]
      .join(" ")
      .toLowerCase()
      .includes(wanted),
  );
  const lanes: typeof columns = inColumn(tasks, "off").length
    ? [...columns, ["off", "Other", "Outras"]]
    : columns;
  const current = all.find((s) => s.id === opened),
    run = mission.tasks.find((task) => mission.id + "/" + task.id === opened);
  return (
    <div
      ref={root}
      onFocus={(e) => {
        held.current = e.target.dataset.task ? e.target : null;
      }}
      onBlur={({ target }) => {
        // A removed card is reported before it leaves the page.
        setTimeout(() => {
          if (target.isConnected && document.activeElement !== target)
            if (held.current === target) held.current = null;
        });
      }}
    >
      <div className={css.head}>
        <label>
          {t("Mission", "Missão")}
          <select value={mission.id} onChange={(e) => turn(e.target.value)}>
            {view.missions.map((m) => (
              <option key={m.id}>{m.id}</option>
            ))}
          </select>
        </label>
        <p>
          {!online && t("Last state: ", "Último estado: ")}
          <strong>
            {lost
              ? t(
                  "Started, but not running now",
                  "Começou, mas não está rodando",
                )
              : worded(mission.state, pt)}
          </strong>{" "}
          · {all.length}{" "}
          {all.length === 1 ? t("task", "tarefa") : t("tasks", "tarefas")}
        </p>
      </div>
      <div className={css.board}>
        {lanes.map(([column, en, br]) => {
          const list = inColumn(tasks, column);
          return (
            <section key={column} data-column={column} className={css.lane}>
              <h2>
                {t(en, br)} <span>{list.length}</span>
              </h2>
              {list.length > 0 && (
                <ul>
                  {list.map((s) => (
                    <li key={s.id}>
                      <Card station={s} pt={pt} open={() => open(s.id)} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      {current && (
        <Drawer pt={pt} title={current.name} close={() => open("")}>
          <p>{current.headline}</p>
          <dl className="facts">
            {[
              [t("State", "Estado"), current.state],
              [t("In this state for", "Neste estado há"), current.spent],
              [t("Squad member", "Integrante"), current.person],
              [
                current.hint
                  ? t("Preferred area", "Área preferida")
                  : t("Area", "Área"),
                current.area,
              ],
              [t("Worker", "Quem executa"), current.who],
              [t("Action", "Ação"), current.action],
              ...current.facts,
              [t("Program", "Programa"), run?.program],
              [t("Model", "Modelo"), run?.model],
            ]
              .filter(([, value]) => value)
              .map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          <button className={css.leave} onClick={() => see(mission.id)}>
            {t("Open the mission", "Abrir a missão")}
          </button>
        </Drawer>
      )}
    </div>
  );
}
function Card({
  station: s,
  pt,
  open,
}: {
  station: Station;
  pt: boolean;
  open: () => void;
}) {
  // The column and the sentence tell the state, except in the column of what
  // stopped, where a failure and a block are together.
  const state = s.column === "stuck" ? s.state : "",
    spent = s.spent && (pt ? "há " : "for ") + s.spent;
  return (
    <button
      className={css.card}
      style={{ background: colors[s.mood] }}
      data-task={s.id}
      data-state={s.code}
      onClick={open}
    >
      <strong>{s.name}</strong>
      <span>{s.headline}</span>
      {s.reason && <span>{s.reason}</span>}
      {(state || spent) && (
        <span>{[state, spent].filter(Boolean).join(" · ")}</span>
      )}
      {(s.person || s.area) && (
        <span className={css.person}>
          {s.person && <b>{s.person}</b>}
          {s.person && s.area && " · "}
          {s.area && (s.hint ? s.area : <b>{s.area}</b>)}
        </span>
      )}
    </button>
  );
}
