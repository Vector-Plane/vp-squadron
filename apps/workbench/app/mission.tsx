import { human } from "./labels";
import type { Mission } from "./types";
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
