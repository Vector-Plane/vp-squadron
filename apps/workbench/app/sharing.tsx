import { useEffect, useState } from "react";
import { Drawer } from "./drawer";
import { Pagination, usePagination } from "./pagination";
import { refusal } from "./refusals";
import { RequestError } from "./service";
import { useTyped } from "./typed";
import type { PageProps } from "./types";
type Room = {
  status: string;
  scope?: string;
  ttlSeconds?: number;
  maxViewers?: number;
  link?: string;
  otp?: string;
  expiresAt?: string;
  participants?: { id: string; state: string }[];
  preview?: Record<string, number>;
};
// Why a request did not work. The page translates it.
type Failure = { why: string; code?: number };
const failure = (e: unknown): Failure =>
  e instanceof RequestError
    ? { why: e.message, code: e.status }
    : { why: "Unreadable answer." };
export default function Sharing({ pt, request, readOnly }: PageProps) {
  const kept = useTyped("sharing", (): [string, number, number] | undefined =>
    scope === "pipeline" && duration === 300 && maximum === 1
      ? undefined
      : [scope, duration, maximum],
  );
  const [scope, select] = useState(kept?.[0] ?? "pipeline"),
    [duration, durationOf] = useState(kept?.[1] ?? 300),
    [maximum, limit] = useState(kept?.[2] ?? 1);
  const [room, set] = useState<Room>(),
    [busy, wait] = useState(false),
    [error, fail] = useState<Failure | null>(null),
    // Stays until the next action, although the status can be read again.
    [refused, refuse] = useState<Failure | null>(null),
    [link, invite] = useState(""),
    [otp, code] = useState<{ participant: string; value: string }>();
  const t = (a: string, b: string) => (pt ? b : a);
  const active = room?.status === "ACTIVE";
  useEffect(() => {
    let current = true;
    if (busy || room?.status === "PREVIEW") return;
    async function poll() {
      try {
        const r: Room = await request("/api/live", { action: "status" });
        if (!current) return;
        set(r);
        fail(null);
        if (r.status !== "ACTIVE") {
          invite("");
          code(undefined);
        }
        code((previous) =>
          previous &&
          r.participants?.some(
            (x) => x.id === previous.participant && x.state === "CHALLENGE",
          )
            ? previous
            : undefined,
        );
      } catch (e) {
        if (current) {
          fail(failure(e));
          invite("");
          code(undefined);
        }
      }
    }
    poll();
    const id = setInterval(poll, 5000);
    return () => {
      current = false;
      clearInterval(id);
    };
  }, [request, busy, room?.status]);
  const guests = usePagination(room?.participants ?? [], 12);
  const [decision, review] = useState<{
    action: string;
    participant?: string;
    binding: string;
  }>();
  const settings = active
    ? {
        scope: room.scope,
        ttlSeconds: room.ttlSeconds,
        maxViewers: room.maxViewers,
      }
    : { scope, ttlSeconds: duration, maxViewers: maximum };
  const complete = Boolean(
    settings.scope && settings.ttlSeconds && settings.maxViewers,
  );
  const binding = JSON.stringify([
    settings,
    room?.status,
    room?.expiresAt,
    room?.participants,
  ]);
  const actions: Record<string, string> = {
    start: t("Start preview", "Iniciar prévia"),
    stop: t("Stop sharing", "Parar compartilhamento"),
    revoke: t("Revoke access", "Revogar acesso"),
    approve: t("Approve guest", "Aprovar visitante"),
    resend: t("Replace code", "Substituir código"),
  };
  async function send(action: string, participant?: string, confirmed = false) {
    if (
      busy ||
      (action !== "stop" &&
        (readOnly || (error && action !== "preview") || !complete))
    )
      return;
    if (action !== "preview" && !confirmed) {
      review({ action, participant, binding });
      return;
    }
    if (confirmed && decision?.binding !== binding) return;
    review(undefined);
    wait(true);
    fail(null);
    refuse(null);
    code(undefined);
    try {
      const result: Room = await request("/api/live", {
        action,
        participant,
        ...(participant || action === "stop" ? {} : settings),
      });
      const { link: issued, otp: oneTime, ...snapshot } = result;
      set(snapshot);
      if (issued) invite(issued);
      if (oneTime && participant) code({ participant, value: oneTime });
      if (action === "stop") invite("");
    } catch (e) {
      refuse(failure(e));
      set(undefined);
    } finally {
      wait(false);
    }
  }
  const problem = refused ?? error;
  return (
    <section className="sheet">
      {decision && (
        <Drawer
          pt={pt}
          title={actions[decision.action]}
          close={() => review(undefined)}
        >
          <p>
            {t("Read-only preview", "Prévia de leitura")} ·{" "}
            {settings.scope ?? "—"} · {settings.ttlSeconds ?? "—"} s
          </p>
          <p>
            {t("Viewer limit", "Limite de visitantes")} ·{" "}
            {settings.maxViewers ?? "—"}
          </p>
          {decision.participant && (
            <p>
              {t("Guest", "Visitante")} · {decision.participant.slice(0, 8)}
            </p>
          )}
          {binding !== decision.binding && (
            <p role="alert">
              {t(
                "The session changed. Review again.",
                "A sessão mudou. Revise novamente.",
              )}
            </p>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              decision.binding !== binding ||
              ((readOnly || !complete || !!error) && decision.action !== "stop")
            }
            onClick={() => send(decision.action, decision.participant, true)}
          >
            {t("Confirm", "Confirmar")}
          </button>
        </Drawer>
      )}
      <h2>
        {t("Local relay laboratory", "Laboratório de relay local")} ·{" "}
        {room?.status ?? "—"}
      </h2>
      <p>
        {t(
          "Disposable data only. A viewer can see counts until expiry, sign-out or disconnection. The guest preview runs on this device at port 8789.",
          "Somente dados descartáveis. A pessoa convidada vê contagens até expirar, sair ou desconectar. A prévia roda neste dispositivo na porta 8789.",
        )}
      </p>
      {problem && (
        <p role="alert">
          {refused && t("The service refused. ", "O serviço recusou. ")}
          {refusal(problem.why, pt, problem.code)}
        </p>
      )}
      {!active ? (
        <>
          <fieldset disabled={readOnly || busy}>
            <legend>{t("Read-only invitation", "Convite de leitura")}</legend>
            <label>
              {t("Scope", "Escopo")}
              <select
                value={scope}
                onChange={(e) => {
                  select(e.target.value);
                  set(undefined);
                }}
              >
                <option value="pipeline">Pipeline</option>
                <option value="checkpoints">Checkpoints</option>
              </select>
            </label>
            <label>
              {t("Lifetime in seconds", "Duração em segundos")}
              <input
                type="number"
                min={15}
                max={3600}
                value={duration}
                onChange={(e) => {
                  durationOf(+e.target.value);
                  set(undefined);
                }}
              />
            </label>
            <label>
              {t("Viewer limit", "Limite de visitantes")}
              <input
                type="number"
                min={1}
                max={5}
                value={maximum}
                onChange={(e) => {
                  limit(+e.target.value);
                  set(undefined);
                }}
              />
            </label>
            <button onClick={() => send("preview")}>
              {t("Preview", "Visualizar")}
            </button>
            {room?.preview && (
              <>
                <p>
                  {Object.entries(room.preview)
                    .map(([k, v]) => k + " " + v)
                    .join(" · ")}
                </p>
                <button onClick={() => send("start")}>
                  {t("Start preview", "Iniciar prévia")}
                </button>
              </>
            )}
          </fieldset>
        </>
      ) : (
        <>
          <p>
            {t("Expires", "Expira")} ·{" "}
            {room.expiresAt &&
              new Date(room.expiresAt).toLocaleString(pt ? "pt-BR" : "en")}
          </p>
          {link && (
            <label>
              {t("Invitation link", "Link de convite")}
              <input readOnly value={link} onFocus={(e) => e.target.select()} />
            </label>
          )}
          {otp && (
            <label>
              {t("Deliver separately", "Entregue separadamente")}·{" "}
              {otp.participant.slice(0, 8)}
              <output>{otp.value}</output>
            </label>
          )}
          {guests.rows.map((p) => (
            <div className="row tools" key={p.id}>
              <span>
                {p.id.slice(0, 8)} · {p.state}
              </span>
              {(p.state === "PENDING" || p.state === "CHALLENGE") && (
                <button
                  disabled={busy || readOnly || !!error || !complete}
                  onClick={() =>
                    send(p.state === "PENDING" ? "approve" : "resend", p.id)
                  }
                >
                  {p.state === "PENDING"
                    ? t("Approve", "Aprovar")
                    : t("New code", "Novo código")}
                </button>
              )}
              <button
                disabled={busy || readOnly || !!error || !complete}
                onClick={() => send("revoke", p.id)}
              >
                {t("Revoke", "Revogar")}
              </button>
            </div>
          ))}
          <Pagination {...guests.controls} pt={pt} />
          <button disabled={busy} onClick={() => send("stop")}>
            {t("Stop sharing", "Parar compartilhamento")}
          </button>
        </>
      )}
    </section>
  );
}
