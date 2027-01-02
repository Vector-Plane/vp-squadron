import { useLayoutEffect, useRef, useState } from "react";
import {
  isHandoverState,
  type HandoverState,
  type Card,
  type CardKind,
} from "../../../src/domain/inbox";
import { formed } from "../../../src/domain/names";
import { preview, type InboxReading } from "./use-inbox";

type Words = [string, string];
const kinds: Record<CardKind, Words> = {
  QUESTION: ["Question", "Pergunta"],
  DIFF: ["Changes to review", "Alterações em revisão"],
  RETRY: ["Attempt stopped", "Tentativa interrompida"],
  COST: ["Unknown cost", "Custo desconhecido"],
  START: ["Start blocked", "Início bloqueado"],
  MISSION: ["Mission on hold", "Missão em espera"],
};
const reasons: Record<string, Words> = {
  INTENT_NOT_APPROVED: [
    "Request awaiting approval",
    "Pedido aguardando aprovação",
  ],
  INTENT_CHANGED: ["Request changed", "Pedido alterado"],
  MISSION_BLOCKED: ["Mission blocked", "Missão bloqueada"],
  POLICY_CHANGED: ["Policy changed", "Política alterada"],
  POLICY_DENIED: ["Policy restriction", "Restrição da política"],
  LOCK_CHANGED: ["Plan changed", "Plano alterado"],
  CONSENT_MISSING: ["Agent consent missing", "Falta autorização para agentes"],
  LOGIN_LEAKED: ["Login exposed", "Credencial exposta"],
  CHECKPOINT_UNSETTLED: [
    "Checkpoint unresolved",
    "Ponto de recuperação pendente",
  ],
  TASK_BLOCKED: ["Task blocked", "Tarefa bloqueada"],
  CHECKS_FAILED: ["Checks failed", "Verificações falharam"],
  CONFIRM_COMMIT: ["Commit awaiting review", "Commit aguardando revisão"],
  RECONCILE_COMMIT: ["Commit outcome uncertain", "Resultado do commit incerto"],
  COMPARISON_WITHHELD: [
    "Policy blocks the Git comparison",
    "A política impede a comparação pelo Git",
  ],
  DECISION_WITHHELD: ["Decision restricted", "Decisão restrita"],
  RESUME_WITHHELD: ["Resume restricted", "Retomada restrita"],
  DELIVERY_UNCHECKED: ["Delivery not checked", "Entrega não verificada"],
  PROJECT_CHANGED: [
    "Project changed. Compare the planned state before reviewing the diff.",
    "O projeto mudou. Compare o estado planejado antes de revisar as alterações.",
  ],
  RECONCILE_RUN: ["Missing run record", "Registro da execução ausente"],
};

const chatStates: Record<HandoverState, Words> = {
  OFFERED: [
    "Awaiting editor chat handover",
    "Aguardando entrega ao chat do editor",
  ],
  INCOMPLETE: ["Incomplete chat handover", "Entrega ao chat incompleta"],
  EXPIRED: ["Chat handover expired", "Prazo da entrega ao chat encerrado"],
  HANDED_OVER: ["Chat handover recorded", "Entrega ao chat registrada"],
  RETURNED: ["Return from chat recorded", "Retorno do chat registrado"],
};

function recordedDetail(card: Card, pt: boolean) {
  const { advice, proof, kind } = card;
  if (
    card.reason === "LOGIN_LEAKED" ||
    (card.reason === "MISSION_BLOCKED" &&
      advice?.code === "PLAN_AGAIN" &&
      advice.facts.reason === "LOGIN_LEAKED")
  )
    return pt
      ? "Substitua a credencial no provedor antes de renovar a autorização. Consulte os custos pendentes em agents usage."
      : "Replace the login at its provider before renewing consent. Check agents usage for unsettled cost.";
  if (kind === "DIFF" && proof.handover === "RETURNED")
    return chatStates.RETURNED[pt ? 1 : 0];
  if (kind === "RETRY" && isHandoverState(proof.handover))
    return proof.handover === "OFFERED"
      ? pt
        ? "Ainda não entregue ao chat do editor"
        : "Not handed to the editor chat yet"
      : chatStates[proof.handover][pt ? 1 : 0];
  if (advice?.code === "WORK_IN_CHAT" && card.answered === null) {
    const state = advice.facts.chat;
    if (isHandoverState(state)) return chatStates[state][pt ? 1 : 0];
  }
  if (kind === "COST" && advice?.code === "SETTLE_COST") {
    const run = formed(proof.run, "name");
    if (
      run &&
      run === advice.facts.run &&
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(run)
    )
      return (
        (pt ? "Execução " : "Run ") +
        run +
        (pt ? " · Consulte o consumo em agents usage" : " · Check agents usage")
      );
  }
  return null;
}

function restricted(card: Card) {
  const code = card.advice?.code;
  return (
    card.resumeWithheld ||
    code === "COMPARISON_WITHHELD" ||
    code === "DECISION_WITHHELD" ||
    code === "RESUME_WITHHELD" ||
    code === "DELIVERY_UNCHECKED" ||
    card.reason === "POLICY_DENIED" ||
    card.reason === "POLICY_CHANGED"
  );
}

export function Waiting({
  pt,
  reading,
  names,
  open,
}: {
  pt: boolean;
  reading: InboxReading;
  names: string[];
  open: (mission: string) => void;
}) {
  const { inbox, refused, behind, loading } = reading;
  const [all, expand] = useState(false);
  const [copied, setCopied] = useState<{ id: string; failed: boolean }>();
  const firstMore = useRef<HTMLLIElement>(null);
  const generation = useRef(0);
  const t = (en: string, br: string) => (pt ? br : en);
  useLayoutEffect(() => {
    generation.current++;
    setCopied(undefined);
  }, [inbox, behind, refused, loading]);
  useLayoutEffect(() => {
    if (all) firstMore.current?.focus();
  }, [all]);

  if (loading)
    return (
      <p role="status">{t("Reading the list…", "Consultando a lista…")}</p>
    );
  if (refused)
    return (
      <p role="status">
        {refused === "POLICY"
          ? t(
              "Access to the list is restricted.",
              "O acesso à lista está restrito.",
            )
          : t("Could not read the list.", "Não foi possível ler a lista.")}
      </p>
    );
  if (!inbox) return null;
  const { cards, more, hidden, unread, moving } = inbox;
  const stale = behind || moving;
  const incomplete = hidden > 0 || unread.length > 0;
  if (!cards.length && !more && !incomplete && !stale) return null;

  const copy = async (id: string, command: string) => {
    const turn = generation.current;
    try {
      await navigator.clipboard.writeText(command);
      if (turn === generation.current) setCopied({ id, failed: false });
    } catch {
      if (turn === generation.current) setCopied({ id, failed: true });
    }
  };
  return (
    <section className="mission-summary">
      <h2>
        {t("Waiting for you", "Esperando você")} · {cards.length + more}
      </h2>
      {stale && (
        <p className="gap" role="status">
          {t(
            "The list may be out of date.",
            "A lista pode estar desatualizada.",
          )}
        </p>
      )}
      <ul className="lines">
        {(all ? cards : cards.slice(0, 5)).map((card, index) => {
          const { mission, tasks, kind, advice, answered } = card;
          const name = mission ?? t("Outside a mission", "Fora de uma missão");
          const link =
            mission && formed(mission, "name") && names.includes(mission);
          const command =
            !stale &&
            !incomplete &&
            !restricted(card) &&
            preview(card) &&
            !card.next.startsWith("squadron delivery commit ") &&
            !card.next.startsWith("squadron delivery reconcile ") &&
            card.next;
          const reason =
            card.reason === "MISSION_BLOCKED"
              ? card.reason
              : advice?.code ?? card.reason.split(":", 1)[0];
          const detail =
            !stale && !incomplete && !restricted(card)
              ? recordedDetail(card, pt)
              : null;
          const label =
            !stale && Object.hasOwn(reasons, reason)
              ? reasons[reason]
              : kinds[kind];
          const feedback = copied?.id === card.id ? copied : undefined;
          return (
            <li
              key={card.id}
              ref={index === 5 ? firstMore : undefined}
              tabIndex={-1}
            >
              <span>
                {link ? (
                  <button
                    type="button"
                    className="plain"
                    onClick={() => open(mission)}
                  >
                    {name}
                  </button>
                ) : (
                  <strong>{name}</strong>
                )}
                {tasks.length > 0 && " · " + tasks.slice(0, 3).join(", ")}
                {tasks.length > 3 && " +" + (tasks.length - 3)}
                {" · " + label[pt ? 1 : 0]}
                {detail && " · " + detail}
                {!stale &&
                  !incomplete &&
                  advice?.code === "COMPARISON_WITHHELD" &&
                  card.answers.length === 1 &&
                  card.answers[0] === "reject" &&
                  t(
                    ". Only reject is offered. Use mission decide to inspect this task.",
                    ". A única opção é rejeitar. Use mission decide para consultar a tarefa.",
                  )}
                {answered !== null && " · " + t("Answered", "Respondida")}
                {answered !== null &&
                  !stale &&
                  !incomplete &&
                  !restricted(card) &&
                  t(
                    ". Check mission status before resuming.",
                    ". Confira o estado da missão antes de retomar.",
                  )}
                {card.resumeWithheld &&
                  reason !== "RESUME_WITHHELD" &&
                  " · " + t("Resume restricted", "Retomada restrita")}
                {card.stops.length > 0 &&
                  " · " +
                    t("Tasks waiting", "Tarefas em espera") +
                    " " +
                    card.stops.length}
              </span>
              {command && (
                <button
                  type="button"
                  className="plain"
                  onClick={() => void copy(card.id, command)}
                >
                  {t("Copy command", "Copiar comando")}
                  <span className="unseen"> {command}</span>
                </button>
              )}
              {command && feedback && (
                <span role="status">
                  {feedback.failed
                    ? t("Copy failed", "Falha ao copiar")
                    : t("Copied", "Copiado")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {!all && cards.length > 5 && (
        <button type="button" onClick={() => expand(true)}>
          {t("Show all", "Mostrar todas")} · {cards.length}
        </button>
      )}
      {more > 0 && (
        <p className="gap">
          {t("Additional cards", "Cartões adicionais")} · {more}
        </p>
      )}
      {hidden > 0 && (
        <p className="gap">
          {t("Hidden missions", "Missões ocultas")} · {hidden}
        </p>
      )}
      {unread.length > 0 && (
        <p className="gap">
          {t("Unread missions", "Missões não lidas")} · {unread.length}
        </p>
      )}
    </section>
  );
}
