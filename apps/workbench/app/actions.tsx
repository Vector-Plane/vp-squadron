"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Drawer } from "./drawer";
import { human } from "./labels";
import { when, type Mission, type RequestPort, type View } from "./types";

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
    "Mute alert",
    "Silenciar alerta",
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
  // Shows a result that no longer has a panel of its own.
  tell: (text: string) => void;
  leave: () => void;
  view: ReactNode;
}
// Every other answer is uncertain, so it is shown as one to check.
const done = [
  "RECORDED",
  "UNCHANGED",
  "FINISHED",
  "PAUSE_REQUESTED",
  "SUSPENDED",
];
const refused = ["BLOCKED", "FAILED", "REJECTED", "REVIEW_REQUIRED"];
type Outcome = { text: string; failed: boolean; at?: string; old?: boolean };
const none: Outcome = { text: "", failed: false };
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
  lost,
  request,
  refresh,
}: {
  state: View;
  pt: boolean;
  readOnly: boolean;
  lost: boolean;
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
    [outcome, report] = useState(none);
  const sent = useRef(false);
  const finish = useCallback(
    (text: string, failed: boolean) =>
      report({ text, failed, at: new Date().toISOString() }),
    [],
  );
  const tell = useCallback((text: string) => finish(text, true), [finish]);
  // A result from before the service was lost stays, marked as earlier.
  useEffect(() => {
    if (lost) report((o) => (o.at ? { ...o, old: true } : o));
  }, [lost]);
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
            ? action === "acknowledge"
              ? t(
                  "Stops this alert only. The mission stays blocked.",
                  "Encerra só este alerta. A missão continua bloqueada.",
                )
              : undefined
            : t(
                "Project policy restricts this action",
                "A política do projeto restringe esta ação",
              )
        }
        aria-label={mission && name(action) + " " + mission.id}
        onClick={() => {
          sent.current = false;
          report(none);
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
    const check = t(
      "Check the journal before repeating an action.",
      "Consulte o histórico antes de repetir uma ação.",
    );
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
      const status = String(result?.status ?? "");
      const known = done.includes(status) || refused.includes(status);
      finish(
        [
          name(command.action),
          known
            ? human(status, pt)
            : t(
                "The service gave no clear result.",
                "O serviço não deu um resultado claro.",
              ) +
              " " +
              check,
          result?.file,
          Number.isSafeInteger(result?.sequence) && "#" + result.sequence,
        ]
          .filter(Boolean)
          .join(" · "),
        !done.includes(status),
      );
    } catch (error) {
      finish((error instanceof Error ? error.message + " " : "") + check, true);
    } finally {
      if (owns) wait(false);
      refresh();
    }
  }
  const view = (
    <>
      <div
        className="outcome"
        data-tone={outcome.failed ? "failed" : undefined}
      >
        <span role="status">{outcome.text}</span>
        {outcome.at && (
          <small>
            {" · "}
            {outcome.old && t("Earlier result", "Resultado anterior") + " · "}
            {when(outcome.at, pt)}
          </small>
        )}
      </div>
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
    tell,
    // Another page starts clean. A command that still runs keeps its line.
    leave: () => {
      close();
      if (!acting) report(none);
    },
    view,
  };
}
