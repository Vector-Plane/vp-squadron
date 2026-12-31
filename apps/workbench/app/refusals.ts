// The service gives its reasons in English. These are the ones that a page can
// meet. For any other, Portuguese has a neutral line with the code.
const reasons: Record<string, string> = {
  "Mission already planned.": "Já existe uma missão com esse ID.",
  "Idempotency key already used": "Este pedido já foi enviado.",
  "Inspect mission state, workspace and lease. Reconcile any pending effects before retrying.":
    "Confira o estado da missão, os arquivos do projeto e se outro programa a executa. Resolva o que ficou pendente antes de repetir.",
  "Pause requires a running mission owned by this service with no pending pause. If it is starting, retry in a moment. Use the owning host otherwise.":
    "Só dá para pausar uma missão que este serviço executa e que ainda não tem pausa pedida. Se ela está começando, tente de novo em instantes. Se outro programa a executa, pause por ele.",
  "Reconcile pause intent with the mission and its checkpoint.":
    "A pausa não foi confirmada. Confira a missão e o último ponto de recuperação.",
  "This mission is not blocked. There is no failure to mark.":
    "Esta missão não está bloqueada. Não há falha para marcar.",
  "This failure is already marked and its reason cannot change. Nothing was recorded.":
    "Esta falha já foi marcada e o motivo não pode mudar. Nada foi gravado.",
  "This is not the current failure. Review the mission again.":
    "Esta não é mais a falha atual. Revise a missão de novo.",
  "A mission is running. Wait for it to finish, then mark this failure again.":
    "Há uma missão em execução. Espere terminar e marque a falha de novo.",
  "The reason looks like a credential. Nothing was recorded.":
    "O motivo parece uma credencial. Nada foi gravado.",
  "Use a reason of one line, up to 200 characters.":
    "Use um motivo de uma linha, com até 200 caracteres.",
  "Restricted by project policy": "A política do projeto não permite.",
  "The project policy cannot be read. Check its file.":
    "A política do projeto não pode ser lida. Confira o arquivo dela.",
  "No response from the local service.": "O serviço local não respondeu.",
  "Unreadable answer.": "A resposta do serviço não pôde ser lida.",
  "Session ended": "A sessão terminou.",
  "Request budget exhausted":
    "O serviço recebeu pedidos demais. Tente de novo em um minuto.",
};
// These ask to refresh. Reloading the page would end the session, so the page
// says it in its own words.
const reworded: Record<string, [en: string, pt: string]> = {
  "Refresh and inspect the journal, policy or active lease": [
    "Check the journal, the project policy and whether another mission is running.",
    "Confira o histórico, a política do projeto e se outra missão está em execução.",
  ],
  "Journal changed. Refresh before acting.": [
    "The journal changed. Review before acting.",
    "O histórico mudou. Revise antes de agir.",
  ],
};
export function refusal(message: string, pt: boolean, code?: number) {
  if (Object.hasOwn(reworded, message)) return reworded[message][pt ? 1 : 0];
  if (!pt) return message;
  return Object.hasOwn(reasons, message)
    ? reasons[message]
    : "O serviço deu um motivo que esta página ainda não traduz." +
        (code ? ` Código ${code}.` : "");
}
