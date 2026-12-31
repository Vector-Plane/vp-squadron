import { human } from "./labels";
import { useState } from "react";
import type { Mission, PageProps } from "./types";
import { when } from "./types";
import { Table } from "./views";

// One opened mission, under its own row. The row already says the name, state,
// count and action. A mission summary belongs first here, before the details.
export function MissionView({
  mission: m,
  pt,
}: {
  mission: Mission;
  pt: boolean;
}) {
  const t = (en: string, br: string) => (pt ? br : en);
  const c = m.continuity;
  const seen = m.failure?.seen;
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
    <>
      {c && (
        <p>
          {t("Next step", "Próximo passo")} ·{" "}
          <strong>{human(c.nextAction, pt)}</strong>
          {c.unresolvedCommands !== 0 &&
            " · " +
              t("Unresolved commands", "Comandos sem resultado") +
              " " +
              c.unresolvedCommands}
        </p>
      )}
      {seen && (
        <p>
          {t("Failure seen", "Falha vista")} {seen.at && when(seen.at, pt)}
          {seen.reason && (
            <>
              {" · "}
              <q dir="auto">{seen.reason}</q>
            </>
          )}
          . {t("The mission is still blocked.", "A missão continua bloqueada.")}
        </p>
      )}
      <details>
        <summary>
          {t("Tasks and limits", "Tarefas e limites")} · {m.tasks.length}
        </summary>
        <Table
          pt={pt}
          name={t("Tasks of", "Tarefas de") + " " + m.id}
          rows={m.tasks.map((task) => ({ ...task }))}
          cols={[
            "id",
            "state",
            "action",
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
    </>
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
  actions,
}: PageProps) {
  const [opened, open] = useState("");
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
      {s.missions.length ? (
        <Table
          pt={pt}
          query={query}
          name={t("Missions", "Missões")}
          rows={s.missions
            .toSorted((a, b) => urgency(a) - urgency(b))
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
            content: (id) => <MissionView mission={find(id)} pt={pt} />,
          }}
          action={readOnly ? undefined : (r) => actions.forMission(find(r.id))}
        />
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
