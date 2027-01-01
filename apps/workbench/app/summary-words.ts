import { title } from "./actions";
import type { Excerpt, Fact, Line } from "../../../src/domain/distillation";

type Words = [en: string, pt: string];
export const unsupportedSummary: Words = [
  "This Workbench does not support the summary rules returned by the service. Use matching versions of the Workbench and service.",
  "Este Workbench não reconhece as regras de resumo do serviço. Use versões compatíveis do Workbench e do serviço.",
];
// What each line of a mission summary says, and the facts shown with it, in
// this order. A fact that is not listed here stays in the command.
const codes: Record<string, [...Words, facts?: string]> = {
  RUN_OPEN: [
    "An agent call has no recorded end",
    "Uma chamada de agente está sem fim registrado",
    "reservedMicroUsd",
  ],
  CHAT_RUN_OPEN: [
    "A task is with an editor chat",
    "Uma tarefa está com o chat de um editor",
    "expiresAt",
  ],
  COST_UNKNOWN: [
    "The cost of a call is not known",
    "O custo de uma chamada não é conhecido",
    "reason reservedMicroUsd",
  ],
  DELIVERY_UNCERTAIN: [
    "It is not certain that the commit was made",
    "Não há certeza de que o commit foi feito",
    "approval",
  ],
  COMMAND_OPEN: [
    "An action has no recorded result",
    "Uma ação está sem resultado registrado",
    "action",
  ],
  MISSION_BLOCKED: [
    "The mission waits for your decision",
    "A missão espera sua decisão",
    "reason",
  ],
  TASK_BLOCKED: ["Task blocked", "Tarefa bloqueada", "reason"],
  TASK_WAITS: [
    "Waits for your answer",
    "Espera sua resposta",
    "reason answers",
  ],
  TASK_DECISION_WITHHELD: [
    "Current permissions prevent a decision on this task. Review the mission status",
    "As permissões atuais impedem a decisão sobre esta tarefa. Confira o estado da missão",
  ],
  TASK_STOPPED: [
    "Resolve the cause before answering",
    "Resolva a causa antes de responder",
    "reason",
  ],
  TASK_CHAT_REVIEW: [
    "Check current options with mission decide",
    "Confira as opções atuais com mission decide",
  ],
  TASK_ANSWERED: [
    "Answered, resume the mission",
    "Respondida, retome a missão",
    "answer",
  ],
  TASK_RESUME_WITHHELD: [
    "Answer recorded. Resume guidance withheld by current permissions. Review the mission status",
    "Resposta registrada. As permissões atuais impedem recomendar a retomada. Confira o estado da missão",
    "answer",
  ],
  REQUEST_AMBIGUOUS: [
    "A part of the request is not clear",
    "Uma parte do pedido não está clara",
  ],
  REQUEST_REJECTED: [
    "The request was rejected",
    "O pedido foi recusado",
    "situation",
  ],
  REQUEST_DECISION_OPEN: [
    "The request needs your approval",
    "O pedido precisa da sua aprovação",
    "approval",
  ],
  CHANGE_UNDECIDED: [
    "A change to the request waits for your decision",
    "Uma mudança no pedido espera sua decisão",
    "decision",
  ],
  DRIFT_BLOCKING: [
    "A change stops this mission",
    "Uma mudança impede esta missão",
    "kind",
  ],
  DELIVERY_WAITS: [
    "A delivery waits for you",
    "Uma entrega espera você",
    "status approval",
  ],
  TASK_OPEN: ["Not finished", "Não concluída", "depends"],
  SOURCE_MOVED: [
    "The project changed after the plan",
    "O projeto mudou depois do plano",
    "files revision",
  ],
  REQUEST_INCOMPLETE: [
    "The request does not say this",
    "O pedido não informa isto",
  ],
  DRIFT: ["Something changed", "Algo mudou", "kind"],
  SLOT_EMPTY: [
    "A place for an agent is free",
    "Há uma vaga de agente livre",
    "reason",
  ],
  SCHEDULE_HELD: [
    "The schedule is on hold",
    "O agendamento está suspenso",
    "reason",
  ],
  DELIVERY_CHECKING: [
    "The checks of a delivery are running",
    "As verificações de uma entrega estão em andamento",
  ],
  REQUEST_CONSTRAINT: ["The request requires", "O pedido exige"],
  NON_GOAL: ["Out of scope", "Fora do escopo"],
  ATTEMPT_LIMITS: [
    "Limits per task",
    "Limites por tarefa",
    "maxAttempts maxNoProgress deadlineMs costBudget",
  ],
  PLAN_LOCK: ["Versions fixed by the plan", "Versões fixadas pelo plano"],
  MISSION_CEILING: [
    "Cost limit of the mission",
    "Limite de custo da missão",
    "budgetUsd",
  ],
  AGENT_CEILING: [
    "Limits of an agent",
    "Limites de um agente",
    "budgetUsd totalUsd wallMs",
  ],
  TIME_BUDGET: [
    "Time and attempts",
    "Tempo e tentativas",
    "wallLimitMs attemptLimit charged",
  ],
  MODE_RECORDED: ["Mode", "Modo", "mode expiresAt"],
  DENIED: [
    "The policy denied an action",
    "A política negou uma ação",
    "action",
  ],
  LOGIN_EXPOSED: [
    "A login was exposed. Renew it",
    "Um login ficou exposto. Renove-o",
  ],
  RUN_FAILED: [
    "An agent call failed",
    "Uma chamada de agente falhou",
    "reason failure task filesChanged",
  ],
  TASK_FAILED: ["Attempt failed", "Tentativa falhou", "reason"],
  MISSION_STOPPED: ["The mission stopped", "A missão parou", "reason"],
  PLAN_REFUSED: [
    "A plan was refused",
    "Um plano foi recusado",
    "reason action",
  ],
  DRIFT_SEEN: ["A change was found", "Uma mudança foi encontrada", "kind"],
  SESSION_INTERRUPTED: [
    "A session was interrupted",
    "Uma sessão foi interrompida",
  ],
  CHECK_FAILED: ["A check failed", "Uma verificação falhou", "reason exit"],
  DELIVERY_STALE: [
    "A delivery is out of date",
    "Uma entrega está desatualizada",
  ],
  TASK_COMPLETED: ["Finished", "Concluída"],
  DIFF_ACCEPTED: [
    "You accepted a change",
    "Você aceitou uma alteração",
    "files applied",
  ],
  DIFF_REJECTED: [
    "You rejected a change",
    "Você recusou uma alteração",
    "files applied",
  ],
  DIFF_RETRY_ASKED: [
    "You asked for another attempt",
    "Você pediu outra tentativa",
    "files applied",
  ],
  COMMITTED: ["Commit made", "Commit feito", "commit revertedBy"],
  REVERTED: ["Commit reverted", "Commit revertido", "commit reverts"],
  QUESTION_ANSWERED: [
    "You answered a question",
    "Você respondeu a uma pergunta",
    "answer applied",
  ],
  RETRY_ANSWERED: [
    "You decided about another attempt",
    "Você decidiu sobre outra tentativa",
    "answer applied",
  ],
  REQUEST_APPROVED: [
    "The request was approved",
    "O pedido foi aprovado",
    "situation",
  ],
  CHANGE_APPROVED: [
    "A change to the request was approved",
    "Uma mudança no pedido foi aprovada",
  ],
  CHANGE_REJECTED: [
    "A change to the request was rejected",
    "Uma mudança no pedido foi recusada",
  ],
  ADR: ["Decision record", "Registro de decisão", "status"],
  LESSON: ["Lesson", "Lição", "recorded"],
  COMMIT_CONFIRMED: [
    "You confirmed a commit",
    "Você confirmou um commit",
    "commit observed",
  ],
  COMMIT_ABANDONED: [
    "A commit was abandoned",
    "Um commit foi abandonado",
    "commit",
  ],
  APPROVAL_REVOKED: ["You took back an approval", "Você retirou uma aprovação"],
  DELIVERY_DISCARDED: [
    "A delivery was discarded",
    "Uma entrega foi descartada",
  ],
  COMMAND_CLOSED_UNKNOWN: [
    "An action was closed without a known result",
    "Uma ação foi encerrada sem resultado conhecido",
    "action",
  ],
  FAILURE_SEEN: ["Alert muted", "Alerta silenciado"],
};
// Actions that the policy can deny in a mission. Any other keeps its own name.
const deeds: Record<string, Words> = {
  inventory: ["read the project files", "ler os arquivos do projeto"],
  "docs.read": ["read the documentation", "ler a documentação"],
  "git.read": ["read Git", "ler o Git"],
  "git.stage": ["prepare a commit", "preparar um commit"],
  "git.commit": ["make a commit", "fazer um commit"],
  "git.push": ["send commits", "enviar commits"],
  "host.read": ["read the installed tools", "ler as ferramentas instaladas"],
  "mission.plan": ["plan a mission", "planejar uma missão"],
  "mission.run": ["run the mission", "executar a missão"],
  "mission.resume": ["resume the mission", "retomar a missão"],
  "mission.pause": ["pause the mission", "pausar a missão"],
  "mission.inspect": ["read the mission", "ler a missão"],
  "handoff.export": ["export to another session", "exportar para outra sessão"],
  "data.export": ["export data", "exportar dados"],
  "data.import": ["import data", "importar dados"],
  "report.write": ["write a report", "gravar um relatório"],
  "network.send": ["send to the network", "enviar pela rede"],
  "production.deploy": ["publish to production", "publicar em produção"],
};
const values: Record<string, Words> = {
  NOT_ALLOWED: [
    "commit: not allowed by the project policy",
    "commit: não permitido pela política do projeto",
  ],
  UNLISTED: ["not known to this version", "não conhecido por esta versão"],
  UNLISTED_REASON: [
    "reason not known to this version",
    "motivo não conhecido por esta versão",
  ],
  UNLISTED_ACTION: [
    "action not known to this version",
    "ação não conhecida por esta versão",
  ],
  // Stops of a mission and of a task
  PAUSED: ["paused", "pausada"],
  ESCALATED: [
    "stopped after the last attempt",
    "parou depois da última tentativa",
  ],
  BUDGET_EXHAUSTED: [
    "the time or the attempts ended",
    "o tempo ou as tentativas acabaram",
  ],
  WORKSPACE_DRIFT: [
    "the project files changed",
    "os arquivos do projeto mudaram",
  ],
  PLAN_RULES_CHANGED: [
    "the rules of the plan changed",
    "as regras do plano mudaram",
  ],
  OPERATOR_QUESTION: [
    "there is a question for you",
    "há uma pergunta para você",
  ],
  START_NOT_RECORDED: [
    "the start was not recorded",
    "o início não foi registrado",
  ],
  RUNNER_INTERRUPTED: [
    "the agent was interrupted",
    "o agente foi interrompido",
  ],
  RUNNER_FAILED: ["the agent failed", "o agente falhou"],
  NOT_STARTED: ["it did not start", "não começou"],
  PROVIDER_NOT_LISTED: [
    "the provider is not in the plan",
    "o provedor não está no plano",
  ],
  NO_PROVIDER_LEFT: [
    "no other provider to try",
    "não há outro provedor para tentar",
  ],
  ATTEMPTS_EXHAUSTED: ["no attempts left", "sem tentativas restantes"],
  MISSION_BUDGET_EXHAUSTED: [
    "the limit of the mission was reached",
    "o limite da missão foi atingido",
  ],
  SETTLE_COST_FIRST: [
    "an earlier cost must be settled first",
    "um custo anterior precisa ser resolvido antes",
  ],
  ATTEMPT_MISSING: [
    "an imported task has no attempt. Create a new mission",
    "tarefa importada sem tentativa. Crie uma missão nova",
  ],
  RUN_MISSING: [
    "the record of the call is missing",
    "falta o registro da chamada",
  ],
  CHAT_WORK: [
    "the task is for an editor chat",
    "a tarefa é para o chat de um editor",
  ],
  REQUEST_NOT_READY: ["the request is not ready", "o pedido não está pronto"],
  REJECTED_BY_OPERATOR: ["you rejected it", "você recusou"],
  ATTEMPT_INTERRUPTED: [
    "the attempt was interrupted",
    "a tentativa foi interrompida",
  ],
  CAPABILITY_DENIED: [
    "the policy denies this action",
    "a política nega esta ação",
  ],
  VERSION_EVIDENCE_REQUIRED: [
    "the versions need evidence",
    "falta evidência das versões",
  ],
  MANUAL_WORK: ["manual work needed", "precisa de trabalho manual"],
  UNMET_OBSERVATION: [
    "the expected result did not appear",
    "não apareceu o resultado esperado",
  ],
  // Provider
  QUOTA: [
    "the provider limit was reached",
    "o limite do provedor foi atingido",
  ],
  UNAVAILABLE: ["the provider did not answer", "o provedor não respondeu"],
  AUTH: ["the login was refused", "o login foi recusado"],
  LOGIN_LEAKED: ["the login was exposed", "o login ficou exposto"],
  WORK: ["problem in the work itself", "problema no próprio trabalho"],
  UNKNOWN: ["cause not known", "causa desconhecida"],
  // End of a call
  CREDENTIAL_IN_FILES: [
    "a credential was found in the files",
    "havia uma credencial nos arquivos",
  ],
  CREDENTIAL_IN_OUTPUT: [
    "a credential was found in the output",
    "havia uma credencial na saída",
  ],
  PROCESS_TREE_UNKNOWN: [
    "it is not known whether its processes ended",
    "não se sabe se os processos terminaram",
  ],
  CANCELLED: ["cancelled", "cancelada"],
  DEADLINE: ["the time ended", "o prazo acabou"],
  LOW_DISK: ["little disk space", "pouco espaço em disco"],
  NETWORK_DOWN: ["no network", "sem rede"],
  OUTPUT_LIMIT: ["the output was too large", "a saída passou do limite"],
  NO_FINAL_REPORT: ["no final report", "sem relatório final"],
  FINDINGS_MISSING: [
    "the review has no findings record",
    "a revisão não registrou os achados",
  ],
  FINDINGS_INVALID: [
    "the findings of the review cannot be read",
    "os achados da revisão não podem ser lidos",
  ],
  FINDINGS_EXCESSIVE: [
    "the review has too many findings",
    "a revisão tem achados demais",
  ],
  FINDINGS_OUTSIDE_CHANGE: [
    "the review is about other files",
    "a revisão trata de outros arquivos",
  ],
  WORKTREE_UNREADABLE: [
    "the working copy cannot be read",
    "a cópia de trabalho não pode ser lida",
  ],
  WORKTREE_NOT_CREATED: [
    "the working copy was not created",
    "a cópia de trabalho não foi criada",
  ],
  PROTECTED_PATH: ["it changed a protected file", "mudou um arquivo protegido"],
  UNSAFE_FILE_TYPE: [
    "it made a file type that is not safe",
    "criou um tipo de arquivo inseguro",
  ],
  PATH_OUTSIDE_SCOPE: [
    "it changed files outside the task",
    "mudou arquivos fora da tarefa",
  ],
  HIDDEN_PATH: ["it changed a hidden file", "mudou um arquivo oculto"],
  TOO_MANY_CHANGES: ["too many files changed", "arquivos demais mudaram"],
  UNSUPPORTED_FILE_NAME: [
    "a file name is not supported",
    "um nome de arquivo não é aceito",
  ],
  DIFF_INCOMPLETE: [
    "the change is not complete",
    "a alteração está incompleta",
  ],
  COST_ABOVE_CEILING: ["the cost passed the limit", "o custo passou do limite"],
  PROGRAM_REPORTED_FAILURE: [
    "the program reported a failure",
    "o programa informou uma falha",
  ],
  UNEXPECTED_EXIT: [
    "the program ended without warning",
    "o programa terminou sem aviso",
  ],
  COST_UNKNOWN: ["the cost is not known", "o custo não é conhecido"],
  UNREVIEWED_CHANGE: [
    "a change was not reviewed",
    "uma alteração não foi revisada",
  ],
  EGRESS_NOT_OPENED: [
    "the network access was not opened",
    "o acesso à rede não foi aberto",
  ],
  RELEASED: [
    "you ended the hand-over to the chat",
    "você encerrou a entrega ao chat",
  ],
  ABANDONED: ["you gave the task up", "você desistiu da tarefa"],
  NO_CHANGES: ["the copy has no change", "a cópia não tem alterações"],
  HIDDEN_NAME: [
    "a new file name starts with a dot",
    "um arquivo novo tem nome iniciado por ponto",
  ],
  TOO_LARGE: ["the copy is too large", "a cópia é grande demais"],
  MCP_CONFIG_CHANGED: [
    "the tool file of the copy changed",
    "o arquivo de ferramentas da cópia mudou",
  ],
  SECRET_FOUND: [
    "something that looks like a secret was found",
    "havia algo que parece um segredo",
  ],
  COPY_MISSING: ["the copy is missing", "falta a cópia"],
  // Refused starts
  POLICY_DENY: ["the policy denies it", "a política não permite"],
  LESSONS_DENIED: [
    "the policy denies the lessons",
    "a política nega as lições",
  ],
  SUMMARY_DENIED: [
    "the policy denies the facts about the mission",
    "a política nega os fatos da missão",
  ],
  PROFILE_CI_CD: [
    "not allowed in a CI profile",
    "não permitido em perfil de CI",
  ],
  SANDBOX_UNAVAILABLE: [
    "no isolation on this computer",
    "sem isolamento neste computador",
  ],
  PROGRAM_NOT_FOUND: [
    "the program was not found",
    "o programa não foi encontrado",
  ],
  PROGRAM_INSPECTION_FAILED: [
    "the program could not be checked",
    "o programa não pôde ser conferido",
  ],
  PROGRAM_OPTIONS_MISSING: [
    "the program does not have the needed options",
    "o programa não tem as opções necessárias",
  ],
  LOGIN_USES_API_KEY: [
    "the login uses an API key",
    "o login usa uma chave de API",
  ],
  LOGIN_MISSING_OR_EXPIRING: [
    "the login is missing or ends soon",
    "o login falta ou vence em breve",
  ],
  PROMPT_UNSUPPORTED_OR_SENSITIVE: [
    "the instructions have text that is not accepted",
    "as instruções têm texto não aceito",
  ],
  PATH_NOT_IN_OPT_IN: [
    "a path is not authorized",
    "um caminho não está autorizado",
  ],
  CONTAINMENT_UNENFORCEABLE: [
    "a protection cannot be applied",
    "uma proteção não pode ser aplicada",
  ],
  UNRESOLVED_COST: [
    "an earlier cost is not settled",
    "um custo anterior não foi resolvido",
  ],
  UNCAPPED_RUN_OPEN: [
    "a call without a cost limit is open",
    "há uma chamada aberta sem limite de custo",
  ],
  UNCAPPED_RUN_NEEDS_EXCLUSIVITY: [
    "a call without a cost limit must run alone",
    "uma chamada sem limite de custo precisa rodar sozinha",
  ],
  RUN_ID_USED: [
    "the name of the call was already used",
    "o nome da chamada já foi usado",
  ],
  UNKNOWN_AGENT: ["agent not known", "agente desconhecido"],
  AGENT_NOT_IN_OPT_IN: [
    "the agent is not authorized",
    "o agente não está autorizado",
  ],
  CHAT_NOT_IN_OPT_IN: [
    "no editor chat is authorized",
    "nenhum chat de editor está autorizado",
  ],
  CHAT_TEXT_TOO_LONG: [
    "the text for the editor chat is too long",
    "o texto para o chat do editor é longo demais",
  ],
  BASE_REVISION_CHANGED: [
    "the project moved to another commit",
    "o projeto mudou de commit",
  ],
  CONTEXT_UNAVAILABLE: [
    "the context cannot be read",
    "o contexto não pode ser lido",
  ],
  INPUT_UNAVAILABLE: [
    "an earlier result is missing",
    "falta um resultado anterior",
  ],
  INPUT_DIFF_UNAVAILABLE_OR_CHANGED: [
    "an earlier change is missing or different",
    "uma alteração anterior falta ou mudou",
  ],
  INPUT_NOT_ACCEPTED: [
    "an earlier change was not accepted",
    "uma alteração anterior não foi aceita",
  ],
  INPUT_BASE_CHANGED: [
    "an earlier change has another base",
    "uma alteração anterior tem outra base",
  ],
  INPUT_IMPORTED: [
    "an earlier result came from another copy",
    "um resultado anterior veio de outra cópia",
  ],
  INPUT_CONFLICT: [
    "earlier changes conflict",
    "alterações anteriores entram em conflito",
  ],
  INPUT_PROTECTED_PATH: [
    "an earlier change has a protected file",
    "uma alteração anterior tem um arquivo protegido",
  ],
  OPERATOR_CONSENT_MISSING: [
    "your consent is missing",
    "falta o seu consentimento",
  ],
  JOURNAL_HISTORY_CHANGED: ["the history changed", "o histórico mudou"],
  PROJECT_OPT_IN_MISSING: [
    "the project did not authorize agents",
    "o projeto não autorizou agentes",
  ],
  PROJECT_OPT_IN_UNTRUSTED: [
    "the authorization of the project is not safe",
    "a autorização do projeto não é segura",
  ],
  PROJECT_STATE_FROM_REPOSITORY: [
    "the project state came from the repository",
    "o estado do projeto veio do repositório",
  ],
  PROJECT_OPT_IN_TRACKED_OR_NO_REPOSITORY: [
    "the authorization is tracked by Git, or there is no repository",
    "a autorização está no Git, ou não há repositório",
  ],
  PROJECT_OPT_IN_INVALID: [
    "the authorization of the project is not valid",
    "a autorização do projeto é inválida",
  ],
  PROJECT_OPT_IN_DISABLED: [
    "the project turned agents off",
    "o projeto desligou os agentes",
  ],
  CALL_CEILING: [
    "the cost limit of the call was reached",
    "o limite de custo da chamada foi atingido",
  ],
  CALL_CEILING_UNENFORCEABLE: [
    "the cost limit of the call cannot be applied",
    "o limite de custo da chamada não pode ser aplicado",
  ],
  TASK_CEILING: [
    "the cost limit of the task was reached",
    "o limite de custo da tarefa foi atingido",
  ],
  MISSION_CEILING: [
    "the cost limit of the mission was reached",
    "o limite de custo da missão foi atingido",
  ],
  TOTAL_CEILING: [
    "the total cost limit was reached",
    "o limite total de custo foi atingido",
  ],
  OPERATOR_CEILING: [
    "your cost limit was reached",
    "o seu limite de custo foi atingido",
  ],
  // Request and plan
  REQUEST_MISSING: ["there is no request", "não há pedido"],
  REQUEST_ALTERED: ["the request was altered", "o pedido foi alterado"],
  UNRESOLVED_AMBIGUITY: [
    "a part of the request is not clear",
    "uma parte do pedido não está clara",
  ],
  MISSION_REPLACED: [
    "another mission replaced it",
    "outra missão a substituiu",
  ],
  PLAN_NOT_BOUND: [
    "the plan is not of this request",
    "o plano não é deste pedido",
  ],
  NOT_APPROVED: ["not approved", "não aprovado"],
  REQUEST_REJECTED: ["the request was rejected", "o pedido foi recusado"],
  CHANGE_UNDECIDED: [
    "a change waits for a decision",
    "uma mudança espera decisão",
  ],
  IMPORTED_DECISION: [
    "the decision came from another copy",
    "a decisão veio de outra cópia",
  ],
  UNRESOLVED_INTENT: [
    "a risky part of the request is open",
    "uma parte arriscada do pedido está aberta",
  ],
  REQUIRED_TASK_MISSING: [
    "a required task is missing",
    "falta uma tarefa obrigatória",
  ],
  LOOP_LIMITS: [
    "the attempts pass the limits",
    "as tentativas passam dos limites",
  ],
  NO_INVENTORY_EXECUTOR: [
    "no program can read the project",
    "nenhum programa pode ler o projeto",
  ],
  TASK_NOT_ALLOWED: ["a task is not allowed", "uma tarefa não é permitida"],
  WORKLOAD_ABOVE_BUDGET: [
    "the work does not fit in the time",
    "o trabalho não cabe no tempo",
  ],
  LOCK_UNRESOLVED: [
    "a skill or plugin version is not fixed",
    "uma versão de skill ou plugin não está fixada",
  ],
  INVALID_MISSION_BUDGET: [
    "the cost limit is not valid",
    "o limite de custo é inválido",
  ],
  INVALID_QUESTION: ["a question is not valid", "uma pergunta é inválida"],
  INVALID_AGENT_TASK: [
    "an agent task is not valid",
    "uma tarefa de agente é inválida",
  ],
  CHAT_MUST_BE_ALONE: [
    "an editor chat cannot share a task with an agent",
    "um chat de editor não divide a tarefa com um agente",
  ],
  ONE_CHAT_TASK: [
    "only one task can be for an editor chat",
    "só uma tarefa pode ser do chat de um editor",
  ],
  CHAT_NEEDS_SELECTED_FILES: [
    "a task for an editor chat must select its files",
    "a tarefa do chat de um editor precisa escolher os arquivos",
  ],
  CHAT_HAS_NO_LIMITS: [
    "an editor chat accepts no cost or time limit",
    "o chat de um editor não aceita limite de custo ou tempo",
  ],
  AGENT_TASKS_UNAVAILABLE: [
    "agent tasks are not available",
    "tarefas de agente não estão disponíveis",
  ],
  PLAN_ACTION_DENIED: [
    "the policy denies an action of the plan",
    "a política nega uma ação do plano",
  ],
  // Free place, schedule and check
  PROVIDER_LIMIT: ["limit of the provider", "limite do provedor"],
  COST_CEILING: ["cost limit", "limite de custo"],
  WRITE_CONFLICT: [
    "the tasks write the same files",
    "as tarefas escrevem nos mesmos arquivos",
  ],
  PAUSING: ["the mission is pausing", "a missão está pausando"],
  JOURNAL_REPLACED: ["the history was replaced", "o histórico foi trocado"],
  DEFINITION_CHANGED: [
    "the schedule was changed",
    "o agendamento foi alterado",
  ],
  POLICY_CHANGED: ["the policy changed", "a política mudou"],
  OCCURRENCE_BLOCKED: [
    "the last mission is blocked",
    "a última missão está bloqueada",
  ],
  OUTCOME_UNKNOWN: [
    "the last result is not known",
    "o último resultado não é conhecido",
  ],
  PLAN_BLOCKED: ["the plan was refused", "o plano foi recusado"],
  MISSION_ID_TAKEN: [
    "the mission name is in use",
    "o nome da missão está em uso",
  ],
  OPERATOR: ["you put it on hold", "você suspendeu"],
  NONZERO_EXIT: ["the command reported an error", "o comando informou um erro"],
  CHECK_CHANGED_FILES: [
    "the check changed files",
    "a verificação mudou arquivos",
  ],
  // What changed
  SOURCE_CHANGED: [
    "the project files changed",
    "os arquivos do projeto mudaram",
  ],
  LOCKS_CHANGED: ["the fixed versions changed", "as versões fixadas mudaram"],
  CHECKPOINT_UNSETTLED: [
    "the recovery point is not settled",
    "o ponto de recuperação não está resolvido",
  ],
  BUDGET_AT_RISK: [
    "the time or the attempts are near the end",
    "o tempo ou as tentativas estão no fim",
  ],
  TASK_BLOCKED: ["a task is blocked", "uma tarefa está bloqueada"],
  PAUSE_PENDING: ["a pause was requested", "uma pausa foi pedida"],
  SERVICE_STOPPED: [
    "the supervisor stopped while this mission was running",
    "o supervisor parou durante a execução desta missão",
  ],
  COMMAND_UNRESOLVED: [
    "an action has no result",
    "uma ação está sem resultado",
  ],
  DELIVERY_UNRESOLVED: [
    "a delivery is not settled",
    "uma entrega não está resolvida",
  ],
  SETTINGS_INVALID: [
    "the settings are not valid",
    "as configurações são inválidas",
  ],
  IMPORT_CUSTODY: [
    "this copy was imported and not released",
    "esta cópia foi importada e não liberada",
  ],
  AGENT_TASKS: [
    "agent tasks need attention",
    "tarefas de agente precisam de atenção",
  ],
  REVIEW_LOOP: [
    "the reviews repeat the same result",
    "as revisões repetem o mesmo resultado",
  ],
  // Situations
  NONE: ["no decision yet", "ainda sem decisão"],
  RESTRICTED: ["there is a restricted decision", "há uma decisão restrita"],
  CURRENT: ["valid for the present plan", "vale para o plano atual"],
  NOT_BOUND: ["it is not of the present plan", "não é do plano atual"],
  ALTERED: ["the request was altered after it", "o pedido foi alterado depois"],
  IMPORTED: ["it came from another copy", "veio de outra cópia"],
  OTHER_TEXT: ["it is about an earlier text", "trata de um texto anterior"],
  REVOKED: ["approval taken back", "aprovação retirada"],
  PREPARED: ["ready to be checked", "pronta para verificar"],
  READY: ["ready for the commit", "pronta para o commit"],
  PROPOSED: ["proposed", "proposta"],
  ACCEPTED: ["accepted", "aceita"],
  APPROVED: ["approved", "aprovada"],
  SUPERSEDED: ["replaced", "substituída"],
  ASSISTED: ["assisted", "assistido"],
  CONTINUOUS: ["continuous", "contínuo"],
};
const headings: Record<string, Words> = {
  uncertain: ["Uncertain", "Incerto"],
  open: ["Still open", "Ainda aberto"],
  constraints: ["Limits", "Limites"],
  failures: ["Failures", "Falhas"],
  results: ["Results", "Resultados"],
  decisions: ["Decisions", "Decisões"],
};
const pick =
  (list: Record<string, Words | [...Words, string?]>, pt: boolean) =>
  (key: string): string =>
    Object.hasOwn(list, key) ? list[key][pt ? 1 : 0]! : key;
export const deed = (name: string, pt: boolean) =>
  pick(deeds, pt)(pick(values, pt)(title(name, pt)));
export const heading = (section: string, pt: boolean) =>
  pick(headings, pt)(section);
export const saying = (code: string, pt: boolean) => pick(codes, pt)(code);
export const resumeReason = (code: string, pt: boolean) =>
  pick(values, pt)(code === "CHECKPOINT" ? "CHECKPOINT_UNSETTLED" : code);
export const given = (answer: string, pt: boolean) =>
  (pt ? "sua resposta: " : "your answer: ") + answer;
// A task can wait for the operator without any answer that would continue it.
export const lead = ({ code, facts }: Line, pt: boolean) =>
  code === "TASK_WAITS" && facts.answers === ""
    ? pt
      ? "Parada até você agir"
      : "Stopped until you act"
    : saying(code, pt);

const short = (v: Fact) => String(v).slice(0, 10);
const minutes = (v: Fact) =>
  Number(v) < 60000
    ? Number(v) / 1000 + " s"
    : +(Number(v) / 60000).toFixed(1) + " min";
// How a fact reads after the words of its line. No text, no fact.
function told(
  name: string,
  v: Fact,
  facts: Line["facts"],
  pt: boolean,
): string {
  const t = (en: string, br: string) => (pt ? br : en);
  const word = pick(values, pt);
  const usd = (n: number) =>
    n.toLocaleString(pt ? "pt-BR" : "en", {
      style: "currency",
      currency: "USD",
    });
  switch (name) {
    case "reason": {
      const { detail } = facts;
      return (
        word(String(v)) +
        (detail && detail !== "UNLISTED" ? ` (${detail})` : "")
      );
    }
    case "action":
      return deed(String(v), pt);
    case "depends":
      return v === "" ? "" : t("after ", "depois de ") + v;
    case "answers":
      return v === "" ? "" : t("answers: ", "respostas: ") + v;
    case "answer":
      return facts.next === "RESUME" ? given(String(v), pt) : String(v);
    case "applied":
      return v ? "" : t("not applied", "não aplicada");
    case "observed":
      return v ? "" : t("not seen in Git yet", "ainda não visto no Git");
    case "revision":
      return v ? t("another commit", "outro commit") : "";
    case "files":
      if (typeof v === "boolean")
        return v ? t("other files", "outros arquivos") : "";
      return v + (v === 1 ? t(" file", " arquivo") : t(" files", " arquivos"));
    case "filesChanged":
      return v ? v + t(" files changed", " arquivos mudados") : "";
    case "reservedMicroUsd":
      return t("reserved ", "reservado ") + usd(Number(v) / 1e6);
    case "budgetUsd":
      return usd(Number(v));
    case "totalUsd":
      return t("total ", "total ") + usd(Number(v));
    case "costBudget":
      return t("cost units ", "unidades de custo ") + v;
    case "deadlineMs":
    case "wallMs":
    case "wallLimitMs":
      return t("time ", "tempo ") + minutes(v);
    case "maxAttempts":
    case "attemptLimit":
      return t("attempts ", "tentativas ") + v;
    case "maxNoProgress":
      return t("without progress ", "sem avanço ") + v;
    case "charged":
      return t("used ", "usadas ") + v;
    case "expiresAt":
      return (
        t("until ", "até ") +
        new Date(String(v)).toLocaleString(pt ? "pt-BR" : "en")
      );
    case "exit":
      return t("exit code ", "código de saída ") + v;
    case "commit":
      return v === "NOT_ALLOWED" ? word(v) : short(v);
    case "revertedBy":
      return t("reverted by ", "revertido por ") + v;
    case "reverts":
      return t("reverts ", "reverte ") + v;
    default:
      return word(String(v));
  }
}
const shownFacts = (code: string) =>
  Object.hasOwn(codes, code) ? (codes[code][2]?.split(" ") ?? []) : [];
export const factsOf = ({ code, facts }: Line, pt: boolean) =>
  shownFacts(code)
    .filter((name) => facts[name] !== null && facts[name] !== undefined)
    .map((name) =>
      code === "TASK_RESUME_WITHHELD" && name === "answer"
        ? given(String(facts.answer), pt)
        : told(name, facts[name], facts, pt),
    )
    .filter(Boolean);

// What the line is about. A number that only tells lines apart is left out.
export function subject({ about }: Pick<Line, "about">, pt: boolean) {
  const { task, delivery, check, item } = about;
  return [task, delivery, check, item]
    .filter((name): name is string => !!name && !/^\d+$/.test(name))
    .map((name) =>
      name === "UNLISTED_TASK"
        ? pt
          ? "tarefa sem nome válido"
          : "task without a valid name"
        : /^#\d+$/.test(name)
          ? "item " + name.slice(1)
          : name,
    );
}
export function treatment(state: Excerpt["state"], pt: boolean) {
  const notes: Record<Excerpt["state"], Words> = {
    EXACT: ["", ""],
    CLEANED: ["a part was removed", "uma parte foi retirada"],
    CUT: ["shortened", "encurtado"],
    CLEANED_AND_CUT: [
      "shortened, and a part was removed",
      "encurtado, e uma parte foi retirada",
    ],
    WITHHELD: ["text withheld", "texto retido"],
  };
  return notes[state][pt ? 1 : 0];
}

// A failure below repeats the line above only when it is the same event and
// task, and everything it would show is there with the same value.
const pairs: Record<string, string> = {
  TASK_FAILED: "TASK_BLOCKED",
  MISSION_STOPPED: "MISSION_BLOCKED",
};
export const repeats = (below: Line, above: readonly Line[]) =>
  above.some(
    (a) =>
      pairs[below.code] === a.code &&
      (a.origin ?? a.source).event === below.source.event &&
      a.about.task === below.about.task &&
      ["reason", "detail"].every(
        (name) =>
          (below.facts[name] ?? null) === null ||
          below.facts[name] === a.facts[name],
      ),
  );
