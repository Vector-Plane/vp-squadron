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
  "Pause was not recorded. Refresh before requesting a new pause.":
    "A pausa não foi registrada. Atualize a consulta antes de pedir outra pausa.",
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
  "Project policy restricts control commands":
    "A política do projeto restringe os comandos de controle.",
  "The project policy cannot be read. Check its file.":
    "A política do projeto não pode ser lida. Confira o arquivo dela.",
  // Sharing a reading.
  "Local relay unavailable. Check loopback port 8787.":
    "O relay local não está disponível. Confira a porta 8787.",
  "Sharing restricted by classification":
    "Há dados restritos neste projeto, então ele não pode ser compartilhado.",
  "Invalid lifetime, viewer count or scope":
    "A duração, o limite de visitantes ou o escopo não é válido.",
  "No active room": "Não há compartilhamento ativo.",
  "Room already assigned": "Já existe um compartilhamento ativo.",
  "Unavailable participant": "Esta pessoa não está mais disponível.",
  "Check participant state or wait 30 seconds":
    "Confira o estado desta pessoa ou espere 30 segundos.",
  "Issuance limit reached": "O limite de códigos foi atingido.",
  "Sharing requires the initiating session and explicit --live":
    "Só a sessão que iniciou o compartilhamento pode usá-lo, e o serviço precisa ter sido iniciado com --live.",
  "Sharing disabled": "A política do projeto não permite compartilhar.",
  "Restricted by policy": "A política do projeto não permite.",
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
export function knownRefusal(message: string) {
  return Object.hasOwn(reasons, message) || Object.hasOwn(reworded, message);
}
// Unknown service text is only eligible for display in the current trusted
// English view. Never retain its controls or an unbounded response.
export function plainReason(message: string) {
  return message.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 200);
}
export function refusal(
  message: string,
  pt: boolean,
  code?: number,
  trusted = false,
) {
  if (Object.hasOwn(reworded, message)) return reworded[message][pt ? 1 : 0];
  if (Object.hasOwn(reasons, message)) return pt ? reasons[message] : message;
  if (trusted && !pt && code === 409 && message) return plainReason(message);
  const text = pt
    ? "O serviço deu um motivo que esta página ainda não traduz."
    : "The service gave an unrecognized reason.";
  return text + (code ? (pt ? " Código " : " Code ") + code + "." : "");
}
