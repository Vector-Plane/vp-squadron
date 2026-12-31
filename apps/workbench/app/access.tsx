import { useState } from "react";
import { Drawer } from "./drawer";

// It must work while actions are off, because it only removes access. The page
// leaves when the service answers. False means that nothing ended.
export function SignOutAll({
  pt,
  end,
}: {
  pt: boolean;
  end: () => Promise<boolean>;
}) {
  const [asking, ask] = useState(false),
    [busy, wait] = useState(false),
    [refused, refuse] = useState(false);
  const t = (en: string, br: string) => (pt ? br : en);
  const name = t("Sign out every session", "Encerrar todas as sessões");
  async function send() {
    wait(true);
    refuse(false);
    const answered = await end();
    refuse(!answered);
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
              "All open pages of this service, including this one, and live sharing end. A running mission continues.",
              "Todas as páginas abertas deste serviço, incluindo esta, e a transmissão ao vivo são encerradas. Uma missão em execução continua.",
            )}
          </p>
          <p>
            {t(
              "Anyone who has the pairing file can pair again until the service stops.",
              "Quem tem o arquivo de pareamento consegue entrar de novo até o serviço parar.",
            )}
          </p>
          {refused && (
            <p role="alert">
              {t(
                "Too many requests. No session ended. Wait one minute and confirm again.",
                "Muitos pedidos. Nenhuma sessão foi encerrada. Aguarde um minuto e confirme de novo.",
              )}
            </p>
          )}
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
