import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pagination, usePagination } from "./pagination";
import { RequestError } from "./service";
import { validRevision, type RequestPort } from "./types";
import {
  deed,
  factsOf,
  given,
  heading,
  lead,
  repeats,
  resumeReason,
  saying,
  subject,
  treatment,
  unsupportedSummary,
} from "./summary-words";
import type {
  Compact,
  Excerpt,
  Line,
  MissionSummary,
} from "../../../src/domain/distillation";

type Answer = { status: string; reason?: string; summary?: MissionSummary };
type SummaryResponse = { answer: Answer; accessRevision: unknown };
type Refusal = "POLICY" | "SIZE" | "ORIGIN" | "FAILED" | "RULES" | "ACCESS";
type Reading = {
  shown?: MissionSummary;
  // A later answer with other content waits until the reader asks for it.
  later?: MissionSummary;
  refusal?: Refusal;
  // The project sequence of the last snapshot that the answer covers.
  checked?: number;
  // The new text came by itself, because the old one held something withheld now.
  withdrawn?: boolean;
  // Only the fact that this reader saw Git information survives invalidation.
  sawGit?: boolean;
};
const pauseMs = 30000,
  againMs = 60000;

const refused: Record<string, Refusal> = {
  MANDATORY_LINES_EXCEED_LIMIT: "SIZE",
  IMPORT_CUSTODY_UNREADABLE: "ORIGIN",
  RESTRICTED_CORE_RECORD: "POLICY",
};
// The service withholds every commit together. Then each reads null or
// NOT_ALLOWED.
const namesCommit = ({ mission, lines }: MissionSummary) =>
  [
    mission.revision,
    ...lines.flatMap((l) => [l.facts.commit, l.facts.base]),
  ].some((v) => typeof v === "string" && v !== "NOT_ALLOWED");
function forgetSummary(prior: Reading): Reading {
  return prior.sawGit || (prior.shown && namesCommit(prior.shown))
    ? { sawGit: true }
    : {};
}
const links = ({ mission: { previous, replacedBy } }: MissionSummary) =>
  previous === null ? replacedBy : [previous, ...replacedBy];
// Whether the old text holds something that the project withholds in the new
// one: commits, which leave together, the names of linked missions, or records
// that became restricted.
const withholds = (next: MissionSummary, old: MissionSummary) =>
  (namesCommit(old) && !namesCommit(next)) ||
  (next.mission.hiddenLinks > 0 &&
    links(old).some((name) => !links(next).includes(name))) ||
  next.coverage.notExtracted.RESTRICTED > old.coverage.notExtracted.RESTRICTED;

const guidanceCodes = new Set([
  "TASK_WAITS",
  "TASK_DECISION_WITHHELD",
  "TASK_ANSWERED",
  "TASK_RESUME_WITHHELD",
  "TASK_CHAT_REVIEW",
  "TASK_STOPPED",
]);

// Compare the advice itself, including the event that supports it. Other
// journal changes can still wait for the reader to request the new summary.
function guidance(summary: MissionSummary) {
  const items = new Set<string>();
  for (const line of summary.lines) {
    if (guidanceCodes.has(line.code))
      items.add(
        JSON.stringify([
          line.code,
          line.about.task,
          line.source,
          line.facts,
          line.asks,
        ]),
      );
  }
  for (const entry of summary.compact)
    if (guidanceCodes.has(entry[0])) items.add(JSON.stringify(entry));
  return items;
}

function guidanceChanged(next: MissionSummary, old: MissionSummary) {
  if (
    next.checkpoint.resumeRefusal !== old.checkpoint.resumeRefusal ||
    next.mission.replacedBy.some((id) => !old.mission.replacedBy.includes(id))
  )
    return true;
  const current = guidance(next);
  const previous = guidance(old);
  return (
    current.size !== previous.size ||
    [...previous].some((item) => !current.has(item))
  );
}

function read(prior: Reading, { reason, summary }: Answer): Reading {
  if (!summary) return { refusal: refused[reason ?? ""] ?? "FAILED" };
  // The rules version defines the meaning of the lines and compact tuples.
  // The digest also changes when unrelated declarations change.
  if (
    summary.version !== 1 ||
    summary.rules?.version !== "mission-summary/8" ||
    typeof summary.rules.digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(summary.rules.digest)
  )
    return { refusal: "RULES" };
  const checked = summary.at.sequence;
  const { shown } = prior;
  // What the reader may no longer see does not wait for the button.
  if (
    (prior.sawGit && !namesCommit(summary)) ||
    (shown && withholds(summary, shown))
  )
    return { shown: summary, checked, withdrawn: true };
  if (shown && guidanceChanged(summary, shown))
    return { shown: summary, checked };
  // A poll can confirm the same redacted text before the board catches up.
  // Git redaction preserves the digest, so also check for restored facts.
  if (
    prior.withdrawn &&
    shown &&
    shown.contentDigest === summary.contentDigest &&
    !withholds(shown, summary)
  )
    return { shown: summary, checked, withdrawn: true };
  return !shown || shown.contentDigest === summary.contentDigest
    ? { shown: summary, checked }
    : { shown, later: summary, checked };
}
// A failed read cannot confirm access to either version of the summary.
function fail(error: unknown): Reading {
  const status = error instanceof RequestError ? error.status : undefined;
  return { refusal: status === 403 ? "POLICY" : "FAILED" };
}

// One mission summary while its row is open. The caller gives a key by mission.
export function useSummary(
  mission: string,
  sequence: number,
  online: boolean,
  request: RequestPort,
  accessRevision: unknown,
  resumeAllowed: boolean,
) {
  const [reading, set] = useState<Reading>({});
  const [busy, wait] = useState(false),
    [asked, ask] = useState(0);
  const last = useRef({ at: -Infinity, asked: 0 }),
    running = useRef(false),
    active = useRef<object | null>(null);
  // Invalidate before paint. An obsolete request keeps its slot until settled.
  useLayoutEffect(() => {
    const reset = () => {
      active.current = online && !document.hidden ? {} : null;
      set((prior) =>
        online || !prior.shown
          ? forgetSummary(prior)
          : { shown: prior.shown, checked: prior.checked },
      );
      if (active.current) ask((n) => n + 1);
    };
    reset();
    document.addEventListener("visibilitychange", reset);
    return () => {
      active.current = null;
      document.removeEventListener("visibilitychange", reset);
    };
  }, [mission, online, request]);
  // A changed grant invalidates both versions, even while offline. Keep the
  // existing deadline and let an outstanding read finish before polling.
  useLayoutEffect(() => {
    if (active.current) active.current = {};
    set(forgetSummary);
  }, [accessRevision, resumeAllowed]);
  const moved = reading.checked !== undefined && sequence !== reading.checked;
  useEffect(() => {
    const turn = active.current;
    if (!turn || !online || busy || !validRevision(accessRevision)) return;
    const now = last.current.asked !== asked;
    const due =
      last.current.at + (moved ? pauseMs : againMs) - performance.now();
    const id = setTimeout(
      () => {
        if (running.current || document.hidden || turn !== active.current)
          return;
        running.current = true;
        last.current = { at: performance.now(), asked };
        wait(true);
        // The largest size, so that a long mission is cut as late as possible.
        request("/api/summary?mission=" + mission + "&size=max")
          .then(
            (response: SummaryResponse) => (p: Reading): Reading =>
              validRevision(accessRevision) &&
              response?.accessRevision === accessRevision
                ? read(p, response.answer)
                : { refusal: "ACCESS" },
            (error: unknown) => () => fail(error),
          )
          .then((next) => {
            running.current = false;
            if (turn === active.current && !document.hidden)
              set((prior) => {
                const result = next(prior);
                return result.refusal
                  ? { ...forgetSummary(prior), refusal: result.refusal }
                  : result;
              });
            wait(false);
          });
      },
      now ? 0 : Math.max(0, Math.ceil(due)),
    );
    return () => clearTimeout(id);
    // Each snapshot gives a new chance to a check that a hidden page skipped.
  }, [
    mission,
    sequence,
    online,
    request,
    moved,
    busy,
    asked,
    accessRevision,
    resumeAllowed,
  ]);
  return {
    ...(online && !validRevision(accessRevision)
      ? { refusal: "ACCESS" as const }
      : reading),
    busy,
    moved,
    check: () => ask((n) => n + 1),
    renew: () =>
      set((r) => ({ shown: r.later ?? r.shown, checked: r.checked })),
  };
}
type Summary = ReturnType<typeof useSummary>;

function Text({ text, pt }: { text: Excerpt; pt: boolean }) {
  const note = treatment(text.state, pt);
  return (
    <>
      {text.value !== null && <q dir="auto">{text.value}</q>}
      {note && <> ({note})</>}
    </>
  );
}
function Place({ at, pt }: { at: number; pt: boolean }) {
  return (
    <small className="place">
      <span aria-hidden="true">#{at}</span>
      <span className="unseen">
        {pt ? "registro" : "record"} {at}
      </span>
    </small>
  );
}
// Reason and expected result make one sentence.
function Prose({ line, pt }: { line: Line; pt: boolean }) {
  const { code, facts, text } = line;
  if (!text) return null;
  const left =
    text.field === "acceptance" &&
    facts.reason !== "UNMET_OBSERVATION" &&
    ["TASK_OPEN", "TASK_BLOCKED", "TASK_WAITS"].includes(code);
  return (
    <>
      {facts.reason === "UNMET_OBSERVATION" ? ": " : " · "}
      {left && (pt ? "falta: " : "still needed: ")}
      {text.field === "reason" && (pt ? "seu motivo: " : "your reason: ")}
      <Text text={text} pt={pt} />
    </>
  );
}
function historyLabel(code: string, pt: boolean) {
  if (code === "TASK_DECISION_WITHHELD")
    return pt
      ? "Decisão indisponível nesse registro"
      : "Decision unavailable at this record";
  return code === "TASK_ANSWERED" || code === "TASK_RESUME_WITHHELD"
    ? pt
      ? "Resposta registrada"
      : "Answer recorded"
    : pt
      ? "Registro anterior"
      : "Earlier record";
}

function Fact({
  line,
  pt,
  stale = false,
}: { line: Line; pt: boolean; stale?: boolean }) {
  const { asks } = line;
  const historical = stale && guidanceCodes.has(line.code);
  const withheld = line.code === "TASK_DECISION_WITHHELD";
  return (
    <li>
      <span>
        <strong>
          {historical ? historyLabel(line.code, pt) : lead(line, pt)}
        </strong>
        {[
          ...subject(line, pt),
          ...(historical && line.code === "TASK_WAITS" ? [] : factsOf(line, pt)),
          ...(line.imported
            ? [pt ? "veio de outra cópia" : "from another copy"]
            : []),
        ].map((part, i) => (
          <span key={i}> · {part}</span>
        ))}
        {!withheld && <Prose line={line} pt={pt} />}
        {asks && !historical && !withheld && (
          <>
            {asks.question && (
              <span className="asked">
                <Text text={asks.question} pt={pt} />
              </span>
            )}
            {Object.entries(asks.options).map(([key, option]) => (
              <span className="asked" key={key}>
                {key}
                {option && (
                  <>
                    {" · "}
                    <Text text={option} pt={pt} />
                  </>
                )}
              </span>
            ))}
          </>
        )}
      </span>
      <Place at={line.source.sequence} pt={pt} />
    </li>
  );
}
// A shortened answer keeps its value and the record where it was given.
function Brief({
  entry,
  pt,
  stale,
}: { entry: Compact; pt: boolean; stale: boolean }) {
  const [code, name] = entry;
  const denied = entry.length === 5;
  const at = denied ? entry[4] : entry[2];
  return (
    <li>
      <span>
        <strong>
          {stale && guidanceCodes.has(code)
            ? historyLabel(code, pt)
            : saying(code, pt)}
        </strong>
        {name && " · " + (denied ? deed(name, pt) : name)}
        {denied && " · " + entry[2] + "×"}
        {entry.length === 4 &&
          code !== "TASK_DECISION_WITHHELD" &&
          " · " + given(entry[3], pt)}
      </span>
      <Place at={at} pt={pt} />
    </li>
  );
}

function Needs({
  summary: s,
  pt,
  stale,
  resumeAllowed,
}: {
  summary: MissionSummary;
  pt: boolean;
  stale: boolean;
  resumeAllowed: boolean;
}) {
  const [all, show] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const t = (en: string, br: string) => (pt ? br : en);
  // A mission grant controls applying an answer, not the task preview.
  const historical = (code: string) =>
    stale || (code === "TASK_ANSWERED" && !resumeAllowed);
  const rows: ReactNode[] =
    s.form === "COMPACT"
      ? s.compact.map((entry, i) => (
          <Brief key={i} entry={entry} pt={pt} stale={historical(entry[0])} />
        ))
      : s.lines
          .filter((l) => l.attention)
          .map((l) => (
            <Fact key={l.id} line={l} pt={pt} stale={historical(l.code)} />
          ));
  const { replacedBy } = s.mission;
  const refusal = s.checkpoint.resumeRefusal;
  const blocked = !stale && refusal && refusal !== "MISSION_STATE";
  return (
    <>
      {s.partial.includes("UNKNOWN_RECORDS") && (
        <p className="gap">
          {t(
            "This summary can be incomplete. Before you decide, check the events in Activity, Replay.",
            "Este resumo pode estar incompleto. Antes de decidir, confira os eventos em Atividade, Reprodução.",
          )}
        </p>
      )}
      {s.partial.includes("RESTRICTED_RECORDS") && (
        <p className="gap">
          {t(
            "Restricted records exist and are not shown here. Check them before you decide.",
            "Há registros restritos que este resumo não mostra. Confira-os antes de decidir.",
          )}
        </p>
      )}
      {replacedBy.length > 0 && (
        <p>
          {t("Replaced by", "Substituída por")} {replacedBy.join(", ")}
        </p>
      )}
      {(blocked || rows.length > 0) && (
        <h2>
          {stale
            ? t("Earlier records", "Registros anteriores")
            : t("Needs you", "Precisa de você")}
        </h2>
      )}
      {blocked && (
        <p className="gap">
          {t("Cannot resume because ", "Não é possível retomar porque ")}
          {resumeReason(refusal, pt)}.
        </p>
      )}
      {rows.length ? (
        <>
          <ul className="lines" tabIndex={-1} ref={list}>
            {all ? rows : rows.slice(0, 6)}
          </ul>
          {rows.length > 6 && !all && (
            <button
              onClick={() => {
                show(true);
                list.current?.focus();
              }}
            >
              {t("Show all", "Mostrar todos")} · {rows.length}
            </button>
          )}
          {s.form === "COMPACT" && (
            <p>
              {t(
                "Shortened to fit. The terminal shows each item with mission summary.",
                "Encurtado para caber. O terminal mostra cada item com mission summary.",
              )}
            </p>
          )}
        </>
      ) : blocked || s.partial.includes("RESTRICTED_RECORDS") ? null : (
        <p>{t("Nothing needs attention", "Nada precisa de atenção")}</p>
      )}
    </>
  );
}
function Details({ summary: s, pt }: { summary: MissionSummary; pt: boolean }) {
  const above = s.lines.filter((l) => l.attention);
  const lines = s.lines.filter((l) => !l.attention && !repeats(l, above));
  const { rows, controls } = usePagination(lines);
  const left = Object.values(s.omitted).reduce((n, o) => n + o.count, 0);
  const sections = [...new Set(rows.map((l) => l.section))];
  if (!lines.length && !left) return null;
  return (
    <details>
      <summary>
        {pt ? "Detalhes" : "Details"} · {lines.length}
      </summary>
      {sections.map((section) => (
        <div key={section}>
          <h3>{heading(section, pt)}</h3>
          <ul className="lines">
            {rows
              .filter((l) => l.section === section)
              .map((l) => (
                <Fact key={l.id} line={l} pt={pt} />
              ))}
          </ul>
        </div>
      ))}
      {controls.total > controls.size && <Pagination {...controls} pt={pt} />}
      {left > 0 && (
        <p>
          {pt
            ? `O limite de tamanho deixou mais ${left} de fora. Consulte Atividade, Reprodução.`
            : `The size limit left ${left} more out. See Activity, Replay.`}
        </p>
      )}
    </details>
  );
}

const reasons: Record<Refusal, [en: string, pt: string]> = {
  RULES: unsupportedSummary,
  ACCESS: [
    "The summary is unavailable until access can be confirmed.",
    "O resumo está indisponível até que o acesso seja confirmado.",
  ],
  POLICY: [
    "Not allowed by the project policy",
    "Não permitido pela política do projeto",
  ],
  SIZE: [
    "The open items are too many for this page. Use mission status in the terminal. It does not list policy denials.",
    "Os itens em aberto são muitos para esta página. Use mission status no terminal. Ele não lista as negações da política.",
  ],
  ORIGIN: [
    "The origin of this copy cannot be read. Import it again into an empty folder.",
    "A origem desta cópia não pode ser lida. Importe de novo em uma pasta vazia.",
  ],
  FAILED: ["Could not read this summary", "Não foi possível ler este resumo"],
};
// What needs the reader, the next step, whether this is current, and the rest.
export function SummaryView({
  summary: {
    shown,
    later,
    refusal,
    withdrawn,
    checked,
    busy,
    moved,
    check,
    renew,
  },
  online,
  pt,
  next,
  resume,
  resumeAllowed,
  muted,
}: {
  summary: Summary;
  online: boolean;
  pt: boolean;
  next: ReactNode;
  resume: ReactNode;
  resumeAllowed: boolean;
  muted: ReactNode;
}) {
  const line = useRef<HTMLParagraphElement>(null);
  const t = (en: string, br: string) => (pt ? br : en);
  // The button that was used can leave, so the focus moves to its line.
  const then = (step: () => void) => () => {
    step();
    line.current?.focus();
  };
  const old = !!later || !online || moved || !!refusal;
  const current = shown && !old && shown.at.sequence === checked;
  // The shell's generic next step lacks the task grants and refusal details.
  // A summary with task guidance already supplies the more specific wording.
  const showResume =
    current &&
    shown.mission.state === "SUSPENDED" &&
    shown.status === "COMPLETE" &&
    shown.checkpoint.resumeRefusal === null &&
    !shown.mission.replacedBy.length &&
    !shown.mission.hiddenLinks &&
    !guidance(shown).size;
  const changed =
    t("This summary changed after #", "Este resumo mudou depois de #") +
    shown?.at.sequence;
  const problem = refusal && reasons[refusal][pt ? 1 : 0];
  const less = t(
    "Part of this summary can no longer be shown. This is the new one",
    "Uma parte deste resumo não pode mais ser mostrada. Este é o novo",
  );
  const notice = problem ?? (later ? changed : withdrawn ? less : null);
  return (
    <div className="mission-summary">
      {shown && (
        <Needs
          summary={shown}
          pt={pt}
          stale={old}
          resumeAllowed={resumeAllowed}
        />
      )}
      {current && next}
      {showResume && resume}
      {online && !refusal && !current && (
        <p>
          {t(
            "Next step pending confirmation",
            "Próximo passo aguardando confirmação",
          )}
        </p>
      )}
      {!shown && muted}
      <p className="validity" tabIndex={-1} ref={line}>
        {notice ??
          (!shown
            ? !online
              ? t("Not read yet", "Ainda não lido")
              : busy
                ? t("Reading the summary…", "Lendo o resumo…")
                : t("Waiting for confirmation", "Aguardando confirmação")
            : !old && t("Summary is current", "Resumo em dia"))}
        {shown && old && !later && !problem && (
          <span>{t("Checked at #", "Conferido em #") + checked}</span>
        )}
        {later ? (
          <button className="plain" onClick={then(renew)}>
            {t("Show the new one", "Mostrar o novo")}
          </button>
        ) : (
          online &&
          !busy &&
          (refusal === "FAILED" || (!refusal && (!shown || old))) && (
            <button className="plain" onClick={then(check)}>
              {refusal
                ? t("Try again", "Tentar de novo")
                : t("Check now", "Conferir agora")}
            </button>
          )
        )}
      </p>
      <span className="unseen" role="status">
        {notice}
      </span>
      {shown && <Details summary={shown} pt={pt} />}
    </div>
  );
}
