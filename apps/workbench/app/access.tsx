import { useEffect, useRef, useState } from "react";
import { Drawer } from "./drawer";
import { when, type RequestPort, type View } from "./types";

// It must work while actions are off, because it only removes access. The page
// leaves when the service answers. False means that nothing ended.
export function SignOutAll({
  pt,
  end,
  tell,
}: {
  pt: boolean;
  end: () => Promise<boolean>;
  tell: (text: string) => void;
}) {
  const [asking, ask] = useState(false),
    [busy, wait] = useState(false),
    [refused, refuse] = useState(false);
  const t = (en: string, br: string) => (pt ? br : en);
  const name = t("Sign out every session", "Encerrar todas as sessões");
  const refusal = t(
    "Too many requests. No session ended. Wait one minute and confirm again.",
    "Muitos pedidos. Nenhuma sessão foi encerrada. Aguarde um minuto e confirme de novo.",
  );
  // The answer can come after the panel, or this page, was closed.
  const open = useRef(false);
  useEffect(() => {
    open.current = asking;
    return () => {
      open.current = false;
    };
  }, [asking]);
  async function send() {
    wait(true);
    refuse(false);
    const answered = await end();
    if (answered || open.current) refuse(!answered);
    else tell(refusal);
    wait(false);
  }
  return (
    <>
      <button
        id="logout-all"
        onClick={() => {
          refuse(false);
          ask(true);
        }}
      >
        {name}
      </button>
      {asking && (
        <Drawer pt={pt} title={name} close={() => ask(false)}>
          <p>
            {t(
              "All open pages of this service, including this one, every television and live sharing end. A running mission continues.",
              "Todas as páginas abertas deste serviço, incluindo esta, as TVs e a transmissão ao vivo são encerradas. Uma missão em execução continua.",
            )}
          </p>
          <p>
            {t(
              "Anyone who has the pairing file can pair again until the service stops.",
              "Quem tem o arquivo de pareamento consegue entrar de novo até o serviço parar.",
            )}
          </p>
          {refused && <p role="alert">{refusal}</p>}
          <div className="row tools">
            <button className="primary" disabled={busy} onClick={send}>
              {t("Confirm", "Confirmar")}
            </button>
            <button onClick={() => ask(false)}>
              {t("Cancel", "Cancelar")}
            </button>
          </div>
        </Drawer>
      )}
    </>
  );
}

// Read-only sessions that show the room on a television. A row leaves only when
// the service no longer lists it.
export function Televisions({
  pt,
  list,
  request,
  refresh,
}: {
  pt: boolean;
  list: NonNullable<View["televisions"]>;
  request: RequestPort;
  refresh: () => void;
}) {
  const [busy, wait] = useState(false),
    [failed, fail] = useState(false);
  const t = (en: string, br: string) => (pt ? br : en);
  if (!list.length) return null;
  async function end(id?: string) {
    wait(true);
    fail(false);
    await request("/api/tv", { action: "end", ...(id ? { id } : {}) }).catch(
      () => fail(true),
    );
    refresh();
    wait(false);
  }
  return (
    <section id="televisions">
      <h3>{t("Televisions", "TVs")}</h3>
      <p>
        {t(
          "They only show the room and end by themselves.",
          "Elas só mostram a Sala e terminam sozinhas.",
        )}
      </p>
      <ul>
        {list.map(({ id, startedAt, expiresAt }) => {
          const times =
            t("Since ", "Desde ") +
            when(startedAt, pt) +
            t(", until ", ", até ") +
            when(expiresAt, pt);
          return (
            <li key={id}>
              {times}{" "}
              <button
                disabled={busy}
                aria-label={t("End television. ", "Encerrar TV. ") + times}
                onClick={() => end(id)}
              >
                {t("End", "Encerrar")}
              </button>
            </li>
          );
        })}
      </ul>
      {failed && (
        <p role="alert">
          {t(
            "The service did not confirm. Try again, or stop the service to end every session.",
            "O serviço não confirmou. Tente de novo ou pare o serviço para encerrar todas as sessões.",
          )}
        </p>
      )}
      <button disabled={busy} onClick={() => end()}>
        {t("End all televisions", "Encerrar todas as TVs")}
      </button>
    </section>
  );
}
