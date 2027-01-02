import { human } from "./labels";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Waiting } from "./waiting";
import type { InboxReading } from "./use-inbox";
import { SummaryView, useSummary } from "./mission-summary";
import { areaName, personOf } from "./squad";
import type { Mission, PageProps, Squad } from "./types";
import { when } from "./types";
import { Table } from "./views";

// One opened mission, under its own row. The row already says the name, state,
// count and action.
export function MissionView({
  mission: m,
  squad,
  summary,
  ...props
}: Pick<PageProps, "pt" | "online" | "request"> & {
  mission: Mission;
  squad?: Squad;
  sequence: number;
  accessRevision?: string | undefined;
  // The other presentations do not read operator text.
  summary: boolean;
}) {
  const { pt } = props;
  const c = m.continuity;
  const next = c && (
    <p>
      {pt ? "Próximo passo" : "Next step"} ·{" "}
      <strong>{human(c.nextAction, pt)}</strong>
    </p>
  );
  const resume = c?.nextAction === "AWAIT_EXPLICIT_RESUME";
  const seen = m.failure?.seen;
  // A summary says this in its own line.
  const muted = seen && (
    <p>
      {pt ? "Alerta silenciado" : "Alert muted"} {seen.at && when(seen.at, pt)}
      {seen.reason && (
        <>
          {" · "}
          <q dir="auto">{seen.reason}</q>
        </>
      )}
      . {pt ? "A missão continua bloqueada." : "The mission is still blocked."}
    </p>
  );
  return (
    <>
      {c && c.unresolvedCommands !== 0 && (
        <p>
          {pt ? "Comandos sem resultado" : "Unresolved commands"}{" "}
          {c.unresolvedCommands}
        </p>
      )}
      {summary ? (
        <Summary
          {...props}
          mission={m.id}
          muted={muted}
          resumeAllowed={m.resumeAllowed === true}
          next={resume ? null : next}
          resume={
            resume && m.state === "SUSPENDED" && m.resumeAllowed === true
              ? next
              : null
          }
        />
      ) : (
        <>
          {props.online && !resume && next}
          {muted}
        </>
      )}
      <Tasks mission={m} {...{ pt, squad }} />
    </>
  );
}
function Summary({
  mission,
  sequence,
  request,
  accessRevision,
  ...view
}: Pick<PageProps, "pt" | "online" | "request"> & {
  mission: string;
  sequence: number;
  accessRevision?: string | undefined;
  next: ReactNode;
  resume: ReactNode;
  resumeAllowed: boolean;
  muted: ReactNode;
}) {
  const summary = useSummary(
    mission,
    sequence,
    view.online,
    request,
    accessRevision,
    view.resumeAllowed,
  );
  return <SummaryView {...view} summary={summary} />;
}
function Tasks({
  mission: m,
  pt,
  squad,
}: {
  mission: Mission;
  pt: boolean;
  squad?: Squad;
}) {
  const t = (en: string, br: string) => (pt ? br : en);
  const c = m.continuity;
  const facts: [string, string | number][] = [
    ...(c?.checkpoint
      ? ([
          [
            t("Checkpoint", "Ponto de recuperação"),
            (c.checkpoint.sequence === null
              ? ""
              : "#" + c.checkpoint.sequence + " · ") +
              human(c.checkpoint.status, pt),
          ],
          [
            t("Independent acceptance", "Aceite independente"),
            human(c.independentAcceptance, pt),
          ],
        ] as [string, string][])
      : []),
    [t("Waves", "Ondas"), m.waves],
    [t("Parallel limit", "Limite paralelo"), m.parallel ?? "—"],
    [t("Attempts per task", "Tentativas por tarefa"), m.maxAttempts ?? "—"],
    [
      t("Task deadline", "Prazo por tarefa"),
      m.deadlineMs === null ? "—" : m.deadlineMs / 1000 + " s",
    ],
  ];
  return (
    <details>
      <summary>
        {t("Tasks and limits", "Tarefas e limites")} · {m.tasks.length}
      </summary>
      <Table
        pt={pt}
        name={t("Tasks of", "Tarefas de") + " " + m.id}
        rows={m.tasks.map((task) => ({
          ...task,
          person: personOf(squad, task)?.name,
          area: task.area && areaName(task.area, pt),
        }))}
        cols={[
          "id",
          "state",
          "action",
          ...(squad ? ["person", "area"] : []),
          "role",
          ...(["program", "model"] as const).filter((k) =>
            m.tasks.some((task) => task[k]),
          ),
          "depends",
          "owner",
          "attempt",
          "resources",
          "documentation",
        ]}
      />
      <dl className="facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

// Lower comes first. The operator acts on a failure, then on a pause.
const order = ["SUSPENDED", "BLOCKED", "RUNNING", "VERIFYING", "PLANNING"];
const urgency = (m: Mission) =>
  m.failure && !m.failure.seen
    ? -1
    : order.includes(m.state)
      ? order.indexOf(m.state)
      : order.length;
export function Missions({
  pt,
  state: s,
  query,
  readOnly,
  online,
  request,
  actions,
  summary,
  inbox,
  clearFilter,
}: PageProps & {
  summary: boolean;
  inbox: InboxReading | null;
  clearFilter: () => void;
}) {
  const [opened, open] = useState("");
  const [selection, select] = useState({ id: "", visit: 0 });
  const table = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selection.id)
      table.current
        ?.querySelector<HTMLButtonElement>(
          'button.opener[aria-expanded="true"]',
        )
        ?.focus();
  }, [selection]);
  const t = (en: string, br: string) => (pt ? br : en);
  const find = (id: unknown) => s.missions.find((m) => m.id === id)!;
  return (
    <>
      {!readOnly && (
        <div className="row tools">
          {actions.offer("plan")}
          {actions.offer("handoff")}
        </div>
      )}
      {inbox && (
        <Waiting
          pt={pt}
          reading={inbox}
          names={s.missions.map((m) => m.id)}
          open={(id) => {
            clearFilter();
            open(id);
            select(({ visit }) => ({ id, visit: visit + 1 }));
          }}
        />
      )}
      {s.missions.length ? (
        <div ref={table}>
          <Table
            key={selection.visit}
            pt={pt}
            query={query}
            name={t("Missions", "Missões")}
            rows={s.missions
              .toSorted(
                (a, b) =>
                  Number(b.id === selection.id) -
                    Number(a.id === selection.id) || urgency(a) - urgency(b),
              )
              .map((m) => ({
                ...m,
                completed:
                  m.tasks.filter((x) => x.state === "COMPLETED").length +
                  "/" +
                  m.tasks.length,
              }))}
            cols={["id", "state", "completed"]}
            open={{
              id: opened,
              toggle: (id) => open(id === opened ? "" : id),
              content: (id) => (
                <MissionView
                  {...{ pt, online, request, summary }}
                  key={id}
                  mission={find(id)}
                  squad={s.squad}
                  sequence={s.sequence}
                  accessRevision={s.accessRevision}
                />
              ),
            }}
            action={
              readOnly ? undefined : (r) => actions.forMission(find(r.id))
            }
          />
        </div>
      ) : (
        <p>
          {t(
            "No missions yet. Create one to record a local inventory. It runs only when you start it.",
            "Nenhuma missão ainda. Crie uma para registrar um inventário local. Ela só executa quando você inicia.",
          )}
        </p>
      )}
    </>
  );
}
