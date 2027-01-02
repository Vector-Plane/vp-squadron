"use client";
import {
  useEffect,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  none,
  useDesk,
  type Action,
  type Desk,
  type Pending,
  type Result,
} from "./desk";
import { Drawer } from "./drawer";
import { human } from "./labels";
import { knownRefusal, plainReason, refusal } from "./refusals";
import { RequestError } from "./service";
import { when, type Mission, type RequestPort, type View } from "./types";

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
// Made apart from the page, so that a command under way keeps none of its data.
function wordsFor(action: Action, pt: boolean) {
  const t = (en: string, br: string) => (pt ? br : en);
  const check = t(
    "Check the journal before repeating an action.",
    "Consulte o histórico antes de repetir uma ação.",
  );
  const why = (error: unknown) => (error instanceof Error ? error.message : "");
  const code = (error: unknown) =>
    error instanceof RequestError ? error.status : undefined;
  return {
    answer(result: Result) {
      const status = String(result?.status ?? "");
      const known = done.includes(status) || refused.includes(status);
      return {
        text: [
          title(action, pt),
          known
            ? human(status, pt)
            : t(
                "The service gave no clear result.",
                "O serviço não deu um resultado claro.",
              ) +
              " " +
              check,
          action === "handoff" &&
            typeof result?.file === "string" &&
            /^\.squadron\/center-[a-f0-9]{32}\.yaml$/.test(result.file) &&
            result.file,
          Number.isSafeInteger(result?.sequence) && "#" + result.sequence,
        ]
          .filter(Boolean)
          .join(" · "),
        failed: !done.includes(status),
      };
    },
    // Only a panel with a field has something to keep. An answer lost on the way
    // or unreadable, an ended session, another page or another open panel
    // leaves only the line.
    failure(error: unknown, stays: boolean, trusted: boolean) {
      const status = code(error) ?? 0;
      const reason = why(error);
      if (stays && status === 409 && !knownRefusal(reason)) return;
      // Only explicit refusals before any effect can reopen an editable draft.
      if (
        stays &&
        status === 409 &&
        (reason === "Journal changed. Refresh before acting." ||
          (action === "plan" && reason === "Mission already planned.") ||
          (action === "acknowledge" &&
            [
              "The reason looks like a credential. Nothing was recorded.",
              "Use a reason of one line, up to 200 characters.",
              "A mission is running. Wait for it to finish, then mark this failure again.",
            ].includes(reason)))
      )
        return;
      return (reason ? refusal(reason, pt, code(error), trusted) + " " : "") + check;
    },
    again: (error: unknown, trusted: boolean) => {
      const reason = why(error);
      return knownRefusal(reason)
        ? { refusal: reason, code: code(error) }
        : {
            inert: true as const,
            refusal: trusted && !pt ? plainReason(reason) : undefined,
            code: 409,
          };
    },
  };
}
export function useActions({
  state,
  pt,
  readOnly,
  lost,
  withheld,
  desk,
  request,
  refresh,
}: {
  state: View;
  pt: boolean;
  readOnly: boolean;
  lost: boolean;
  withheld: boolean;
  desk: Desk;
  request: RequestPort;
  refresh: () => void;
}): Actions {
  const { pending: held, acting, outcome } = useDesk(desk),
    { review } = desk;
  // A mark needs the failure that the panel showed.
  const matches =
    held?.action === "acknowledge" &&
    !withheld &&
    state.permissions.acknowledge === true &&
    held.failure &&
    /^[a-f0-9]{64}$/.test(held.failure)
      ? state.missions.filter(
          (m) =>
            m.state === "BLOCKED" &&
            (!held.mission || m.id === held.mission) &&
            m.failure?.digest === held.failure &&
            m.failure?.seen === null,
        )
      : [];
  const marked = held?.action === "acknowledge"
    ? (matches.length === 1 ? matches[0].id : undefined)
    : held?.mission;
  const pending: Pending | undefined = held && { ...held, mission: marked },
    lacking = held?.action === "acknowledge" && !marked;
  // A result from before the service was lost stays, marked as earlier.
  useEffect(() => {
    const { outcome } = desk.now();
    if (lost && outcome.at) desk.set({ outcome: { ...outcome, old: true } });
  }, [lost, desk]);
  const t = (en: string, br: string) => (pt ? br : en);
  const name = (action: Action) => texts[action][pt ? 1 : 0];
  // A running mission holds the other actions, but it can still be paused.
  const permitted = (action: Action, mission?: Mission) =>
    action === "resume"
      ? mission?.resumeAllowed === true && next(mission) === "resume"
      : state.permissions[action] === true;
  const free = (action: Action, mission?: Mission) =>
    !readOnly && !withheld &&
    permitted(action, mission) &&
    (!acting || action === "pause");
  const selected = pending?.mission
    ? state.missions.find((mission) => mission.id === pending.mission)
    : undefined;
  const valid =
    !!pending &&
    !pending.inert &&
    !lacking &&
    free(pending.action, selected) &&
    pending.sequence === state.sequence;
  const close = () => review(undefined);
  // Only a panel with a field can go on after a change, with the typed text.
  const renewable =
    !!pending &&
    !pending.inert &&
    !lacking &&
    ["plan", "acknowledge"].includes(pending.action) &&
    free(pending.action) &&
    pending.sequence !== state.sequence;
  function offer(action: Action, mission?: Mission) {
    if (readOnly) return null;
    const allowed = permitted(action, mission);
    return (
      <button
        key={action}
        data-action={action}
        disabled={!free(action, mission) || !!pending}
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
          desk.set({
            outcome: none,
            pending: {
              action,
              sequence: state.sequence,
              id: crypto.randomUUID(),
              typed: "",
              mission: mission?.id,
              ...(action === "acknowledge"
                ? { failure: mission?.failure?.digest }
                : {}),
            },
          });
        }}
      >
        {name(action)}
      </button>
    );
  }
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second press finds another panel, or none.
    if (!pending || !valid || desk.now().pending !== held) return;
    desk.set({
      pending: undefined,
      outcome: {
        text: t(
          "Checking policy and journal sequence…",
          "Conferindo política e sequência do histórico…",
        ),
        failed: false,
      },
    });
    desk
      .send(
        { ...pending, typed: pending.typed.trim() },
        request,
        wordsFor(pending.action, pt),
      )
      .finally(refresh);
  }
  const field = pending && {
    value: pending.typed,
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      review({ ...held!, typed: e.target.value }),
    autoComplete: "off",
  };
  const view = (
    <>
      <div
        className="outcome"
        hidden={withheld}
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
            {!withheld && (
              <p>
                <strong>
                  {pending.mission ?? (lacking ? "—" : state.project.id)}
                </strong>{" "}
                · #{pending.sequence}
              </p>
            )}
            {(pending.refusal || pending.inert) && (
              <p role="alert">
                {t("The service refused. ", "O serviço recusou. ") +
                  refusal(pending.refusal ?? "", pt, pending.code, !withheld)}
              </p>
            )}
            {pending.action === "plan" && (
              <label>
                {t("Mission ID", "ID da missão")}
                <input
                  {...field}
                  name="mission"
                  required
                  maxLength={32}
                  pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,31}"
                />
              </label>
            )}
            {pending.action === "acknowledge" && (
              <label>
                {t("Reason (optional)", "Motivo (opcional)")}
                <input
                  {...field}
                  name="reason"
                  maxLength={200}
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
                {pending.inert
                  ? t(
                      "Close this panel and check the journal before taking another action.",
                      "Feche este painel e confira o histórico antes de tomar outra ação.",
                    )
                  : renewable
                    ? t(
                        "The project changed since this panel opened. Review it again to confirm.",
                        "O projeto mudou desde que este painel abriu. Revise de novo para confirmar.",
                      )
                    : lost
                      ? t(
                          "This page is not updated now. Wait here and confirm when it is.",
                          "Esta tela não está atualizada agora. Espere aqui e confirme quando ela voltar.",
                        )
                      : t(
                          "Local state or access changed. Close this panel and review the current action.",
                          "O estado local ou o acesso mudou. Feche este painel e revise a ação atual.",
                        )}
              </p>
            )}
            <div className="row tools">
              {!pending.inert && (
                <button className="primary" disabled={!valid}>
                  {t("Confirm", "Confirmar")}
                </button>
              )}
              {renewable && (
                <button
                  type="button"
                  onClick={() =>
                    review({
                      ...pending,
                      sequence: state.sequence,
                      id: crypto.randomUUID(),
                      refusal: undefined,
                    })
                  }
                >
                  {t("Review again", "Revisar de novo")}
                </button>
              )}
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
    tell: (text) => desk.finish(text, true),
    leave: desk.leave,
    view,
  };
}
