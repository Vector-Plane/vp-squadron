"use client";
import { useEffect, useState } from "react";
import { refusal } from "./refusals";
import type { View } from "./types";

// What the page knows about the local service. READY and DEGRADED come from an
// answer. The others say why there is no current one.
export type Service = {
  status:
    | "READY"
    | "CHECKING"
    | "STALE"
    | "DEGRADED"
    | "STOPPING"
    | "STOPPED"
    | "UNREACHABLE";
  reason?: string;
  reads?: boolean;
  recovered?: boolean;
  detail?: string;
  code?: number;
  at?: number;
};
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly service?: Service,
    readonly lost?: "time" | "connection",
    readonly reason?: string,
  ) {
    super(message);
  }
}
const names: Record<Service["status"], [string, string]> = {
  READY: ["Local", "Local"],
  CHECKING: ["Checking", "Verificando"],
  STALE: ["Not updated", "Desatualizado"],
  DEGRADED: ["Degraded", "Com restrição"],
  STOPPING: ["Stopping", "Encerrando"],
  STOPPED: ["Stopped", "Encerrado"],
  UNREACHABLE: ["No response", "Sem resposta"],
};
const reasons: Record<string, [string, string]> = {
  JOURNAL_REPLACED: [
    "The project journal was replaced or removed. Stop this service, run squadron recovery inspect, then start it again.",
    "O histórico do projeto foi trocado ou removido. Pare este serviço, execute squadron recovery inspect e inicie de novo.",
  ],
  OWNER_UNCONFIRMED: [
    "Could not confirm that you own the project journal. Restore owner-only permissions on .squadron and its files, then run squadron recovery inspect.",
    "Não foi possível confirmar que o histórico é seu. Restaure as permissões exclusivas de .squadron e execute squadron recovery inspect.",
  ],
  JOURNAL_UNAVAILABLE: [
    "The project journal cannot be read. It may be busy for a moment. If this continues, stop this service and run squadron recovery inspect.",
    "O histórico do projeto não pode ser lido. Ele pode estar ocupado. Se continuar, pare este serviço e execute squadron recovery inspect.",
  ],
  STORAGE_LOW: [
    "Less than 64 MiB of disk space is free. Actions are off and return when there is space.",
    "Há menos de 64 MiB livres em disco. As ações estão desligadas e voltam quando houver espaço.",
  ],
};
// Only a full answer that is still recent counts as current data.
export const fresh = (s: Service) =>
  s.status === "READY" || (s.status === "DEGRADED" && s.reads === true);
export const serviceName = (s: Service, pt: boolean) =>
  names[s.status][pt ? 1 : 0];
export function answered(prior: Service, next: Service): Service {
  const recovered =
    next.status === "READY" && !["READY", "CHECKING"].includes(prior.status);
  return recovered ? { ...next, recovered } : next;
}
// What a failed read proves. A lost connection is an operator stop only after
// this service said that it was stopping.
export function explain(prior: Service, error: unknown): Service {
  const e = error instanceof RequestError ? error : new RequestError("");
  if (e.service) return e.service;
  const leaving = ["STOPPING", "STOPPED"].includes(prior.status);
  if (e.lost && leaving)
    return e.lost === "connection" && prior.status === "STOPPING"
      ? { status: "STOPPED", at: Date.now() }
      : prior;
  return e.lost
    ? { status: "UNREACHABLE" }
    : { status: "STALE", detail: e.message, code: e.status };
}
function describe(s: Service, pt: boolean) {
  const t = (en: string, br: string) => (pt ? br : en);
  switch (s.status) {
    case "READY":
      return s.recovered
        ? t(
            "Connected again. The data is current.",
            "Conexão restabelecida. Os dados estão atualizados.",
          )
        : "";
    case "CHECKING":
      return "";
    case "DEGRADED":
      return (
        reasons[s.reason ?? ""]?.[pt ? 1 : 0] ??
        t("The service has a problem.", "O serviço está com um problema.")
      );
    case "STOPPING":
      return t(
        "The operator is stopping this service. A mission that is already running finishes first.",
        "O operador está encerrando este serviço. Uma missão em execução termina antes.",
      );
    case "STOPPED":
      return (
        t(
          "The operator stopped this service at ",
          "O operador encerrou este serviço às ",
        ) +
        new Date(s.at ?? Date.now()).toLocaleTimeString(pt ? "pt-BR" : "en") +
        t(
          ". Start it again and pair to continue.",
          ". Inicie de novo e conecte para continuar.",
        )
      );
    case "UNREACHABLE":
      return t(
        "No response from the local service. It may have crashed. Check its terminal. This page keeps trying.",
        "O serviço local não responde e pode ter falhado. Confira o terminal dele. Esta página continua tentando.",
      );
    case "STALE":
      return (
        t(
          "The service answered but this view was not updated.",
          "O serviço respondeu, mas esta tela não foi atualizada.",
        ) + (s.detail ? " " + refusal(s.detail, pt, s.code) : "")
      );
  }
}
function Age({ at, pt }: { at: string; pt: boolean }) {
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const age =
    seconds < 60
      ? seconds + " s"
      : minutes < 60
        ? minutes + " min"
        : Math.floor(minutes / 60) + " h " + (minutes % 60) + " min";
  return (
    <p data-age="">
      {pt
        ? `Dados antigos, de ${new Date(at).toLocaleTimeString("pt-BR")} · há ${age}`
        : `Old data from ${new Date(at).toLocaleTimeString("en")} · ${age} ago`}
    </p>
  );
}
// The text is a live region, so it changes only with the reason. The age grows
// each second outside of it.
export function ServiceNotice({
  service,
  view,
  pt,
  withheld,
}: {
  service: Service;
  view: View;
  pt: boolean;
  withheld: boolean;
}) {
  return (
    <div className="service" data-state={service.status}>
      <p role="status">{describe(service, pt)}</p>
      <p role="status" data-withheld="">
        {withheld &&
          (pt
            ? "Os dados do projeto estão ocultos, porque não dá para saber se a leitura ainda é permitida. Eles voltam quando a política puder ser lida. O que você digitou continua guardado."
            : "The project data is hidden, because nobody can tell whether it may still be read. It returns when the policy can be read. What you typed is kept.")}
      </p>
      {!withheld && !fresh(service) && <Age at={view.at} pt={pt} />}
    </div>
  );
}
