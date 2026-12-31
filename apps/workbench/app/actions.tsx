"use client";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Drawer } from "./drawer";
import { human } from "./labels";
import type { Mission, RequestPort, View } from "./types";

export type Action =
  "refresh" | "plan" | "run" | "resume" | "pause" | "acknowledge" | "handoff";
const texts: Record<Action, [string, string, string, string]> = {
  refresh: [
    "Refresh inventory",
    "Atualizar inventário",
    "Read local installation and sibling metadata and append the observations to the private journal. No binaries will run.",
    "Ler os metadados das instalações locais e do harness e registrar as observações no histórico privado. Nenhum programa será executado.",
  ],
  plan: [
    "New mission",
    "Nova missão",
    "Create a local inventory, fingerprint and timer plan. Execution requires a separate start action.",
    "Criar um plano local com inventário, impressão digital e espera. A execução exige outra ação.",
  ],
  run: [
    "Run",
    "Executar",
    "Run the planned tasks in this mission and record their results and checkpoints.",
    "Executar as tarefas planejadas nesta missão e registrar resultados e pontos de recuperação.",
  ],
  resume: [
    "Resume",
    "Retomar",
    "Recheck workspace drift, leases and pinned versions, then continue the unfinished tasks from the last checkpoint.",
    "Conferir mudanças no projeto, reservas e versões fixadas e continuar as tarefas pendentes a partir do último ponto de recuperação.",
  ],
  pause: [
    "Pause",
    "Pausar",
    "Request a cooperative pause at the next scheduling boundary.",
    "Pedir uma pausa cooperativa no próximo ponto seguro da execução.",
  ],
  acknowledge: [
    "Mark as seen",
    "Marcar como vista",
    "Stop the alert for this failure only. The mission stays blocked. Nothing is resolved, resumed or retried. A new failure alerts again.",
    "Encerrar o alerta apenas desta falha. A missão continua bloqueada. Nada é resolvido, retomado ou repetido. Uma nova falha alerta de novo.",
  ],
  handoff: [
    "Export to another session",
    "Exportar para outra sessão",
    "Write a private YAML bundle under .squadron. Transfer only through an approved channel. No native chat history is included.",
    "Gravar um pacote YAML privado em .squadron. Transfira apenas por um canal aprovado. Nenhum histórico de conversa é incluído.",
  ],
};
export interface Actions {
  offer: (action: Action, mission?: Mission) => ReactNode;
  forMission: (mission: Mission) => ReactNode;
  close: () => void;
  view: ReactNode;
}
// The title of an action, as its button shows it.
export const title = (name: string, pt: boolean) =>
  Object.hasOwn(texts, name) ? texts[name as Action][pt ? 1 : 0] : name;
// The step that the recorded state allows. The service decides again.
function next(m: Mission): Action | undefined {
  if (m.state === "RUNNING") return "pause";
  const c = m.continuity;
  if (c?.schemaVersion !== 1 || c.unresolvedCommands !== 0) return;
  if (m.state === "PLANNING") return "run";
  return c.resumeRefusal === null ? "resume" : undefined;
}
export function useActions({
  state,
  pt,
  readOnly,
  request,
  refresh,
}: {
  state: View;
  pt: boolean;
  readOnly: boolean;
  request: RequestPort;
  refresh: () => void;
}): Actions {
  const [pending, review] = useState<{
    action: Action;
    mission?: string;
    failure?: string;
    sequence: number;
    id: string;
  }>();
  const [acting, wait] = useState(false),
    [outcome, report] = useState({ text: "", failed: false });
  const sent = useRef(false);
  const t = (en: string, br: string) => (pt ? br : en);
  const name = (action: Action) => texts[action][pt ? 1 : 0];
  // A running mission holds the other actions, but it can still be paused.
  const free = (action: Action) =>
    !readOnly &&
    state.permissions[action] === true &&
    (!acting || action === "pause");
  const valid =
    !!pending && free(pending.action) && pending.sequence === state.sequence;
  const close = () => review(undefined);
  function offer(action: Action, mission?: Mission) {
    if (readOnly) return null;
    const allowed = state.permissions[action] === true;
    return (
      <button
        key={action}
        data-action={action}
        disabled={!free(action) || !!pending}
        title={
          allowed
            ? undefined
            : t(
                "Project policy restricts this action",
                "A política do projeto restringe esta ação",
              )
        }
        aria-label={mission && name(action) + " " + mission.id}
        onClick={() => {
          sent.current = false;
          report({ text: "", failed: false });
          review({
            action,
            sequence: state.sequence,
            id: crypto.randomUUID(),
            mission: mission?.id,
            ...(action === "acknowledge"
              ? { failure: mission?.failure?.digest }
              : {}),
          });
        }}
      >
        {name(action)}
      </button>
    );
  }
  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || !valid || sent.current) return;
    sent.current = true;
    const form = new FormData(event.currentTarget);
    const command = { ...pending };
    if (command.action === "plan")
      command.mission = String(form.get("mission"));
    const reason = String(form.get("reason") ?? "").trim();
    const owns = command.action !== "pause";
    close();
    if (owns) wait(true);
    report({
      text: t(
        "Checking policy and journal sequence…",
        "Conferindo política e sequência do histórico…",
      ),
      failed: false,
    });
    try {
      const result = await request("/api/action", {
        ...command,
        ...(reason ? { reason } : {}),
      });
      report({
        text: [
          name(command.action),
          human(result.status, pt),
          result.file,
          "#" + result.sequence,
        ]
          .filter(Boolean)
          .join(" · "),
        failed: ["BLOCKED", "FAILED", "REJECTED", "REVIEW_REQUIRED"].includes(
          result.status,
        ),
      });
    } catch (error) {
      report({
        text:
          (error instanceof Error ? error.message + " " : "") +
          t(
            "Check the journal before repeating an action.",
            "Consulte o histórico antes de repetir uma ação.",
          ),
        failed: true,
      });
    } finally {
      if (owns) wait(false);
      refresh();
    }
  }
  const view = (
    <>
      <p
        role="status"
        className="outcome"
        data-tone={outcome.failed ? "failed" : undefined}
      >
        {outcome.text}
      </p>
      {pending && (
        <Drawer pt={pt} title={name(pending.action)} close={close}>
          <form className="review" onSubmit={apply}>
            <p>{texts[pending.action][pt ? 3 : 2]}</p>
            <p>
              <strong>{pending.mission ?? state.project.id}</strong> · #
              {pending.sequence}
            </p>
            {pending.action === "plan" && (
              <label>
                {t("Mission ID", "ID da missão")}
                <input
                  name="mission"
                  required
                  maxLength={32}
                  pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,31}"
                  autoComplete="off"
                />
              </label>
            )}
            {pending.action === "acknowledge" && (
              <label>
                {t("Reason (optional)", "Motivo (opcional)")}
                <input
                  name="reason"
                  maxLength={200}
                  autoComplete="off"
                  aria-describedby="reason-hint"
                />
                <small id="reason-hint">
                  {t(
                    "Kept in the project journal. Do not enter credentials.",
                    "Fica no histórico do projeto. Não informe credenciais.",
                  )}
                </small>
              </label>
            )}
            {!valid && (
              <p role="alert">
                {t(
                  "Local state or access changed. Close this panel and review the current action.",
                  "O estado local ou o acesso mudou. Feche este painel e revise a ação atual.",
                )}
              </p>
            )}
            <div className="row tools">
              <button className="primary" disabled={!valid}>
                {t("Confirm", "Confirmar")}
              </button>
              <button type="button" onClick={close}>
                {t("Cancel", "Cancelar")}
              </button>
            </div>
          </form>
        </Drawer>
      )}
    </>
  );
  return {
    offer,
    forMission: (m) => {
      const step = next(m);
      return (
        <div className="row tools">
          {step && offer(step, m)}
          {m.failure && !m.failure.seen && offer("acknowledge", m)}
        </div>
      );
    },
    close,
    view,
  };
}
