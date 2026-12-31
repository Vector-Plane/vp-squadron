// Why the page asks for the key again. It keeps the code, not the text, so the
// notice follows a later change of language.
const notices: Record<string, [en: string, pt: string, good?: boolean]> = {
  PAIR_AGAIN: ["Pair again.", "Conecte novamente."],
  EXPIRED: ["Session expired.", "Sessão expirada."],
  WRONG_KEY: [
    "Choose the workbench.key from the running instance.",
    "Use o arquivo workbench.key da instância atual.",
  ],
  LEFT_UNCONFIRMED: [
    "Local view cleared. Service sign-out was not confirmed.",
    "Tela local limpa. O serviço não confirmou a saída.",
  ],
  POLICY: [
    "Project access ended. Review the local policy before pairing again.",
    "O acesso ao projeto terminou. Revise a política local antes de conectar de novo.",
  ],
  POLICY_UNCONFIRMED: [
    "Project access ended. Review the local policy before pairing again. Service sign-out was not confirmed.",
    "O acesso ao projeto terminou. Revise a política local antes de conectar de novo. O serviço não confirmou a saída.",
  ],
  ALL_ENDED: [
    "Every session of this service was signed out.",
    "Todas as sessões deste serviço foram encerradas.",
    true,
  ],
  ALL_UNCONFIRMED: [
    "This view was cleared, but the service did not confirm that the other sessions ended. Stop the service to end them.",
    "Esta tela foi limpa, mas o serviço não confirmou o fim das outras sessões. Pare o serviço para encerrá-las.",
  ],
};
export function notice(code: string, pt: boolean) {
  const [en, br, good] = notices[code] ?? ["", ""];
  return { error: pt ? br : en, good };
}
