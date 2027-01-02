import { useState, type FormEvent } from "react";
import { areaName, areas } from "./squad";
import { RequestError } from "./service";
import { useTyped } from "./typed";
import type { RequestPort, Squad } from "./types";

type Row = {
  key: number;
  id?: string;
  name: string;
  area: string;
  title: string;
};
interface Draft {
  version: number;
  name: string;
  title: string;
  rows: Row[];
}
const most = 12;
const refusals: Record<number, [string, string]> = {
  400: [
    "Not saved. Use letters, numbers, spaces, periods, hyphens and apostrophes, and give each member a different name.",
    "Não foi salvo. Use letras, números, espaços, pontos, hífens e apóstrofos, e dê um nome diferente a cada integrante.",
  ],
  403: [
    "Not saved. The project policy does not allow this change.",
    "Não foi salvo. A política do projeto não permite esta mudança.",
  ],
  409: [
    "Not saved. The squad changed elsewhere, or another program runs a mission now. What you typed is still here.",
    "Não foi salvo. A squad mudou em outro lugar, ou outro programa executa uma missão agora. O que você digitou continua aqui.",
  ],
};
// Record edits at the input. A later board can change untouched defaults.
type Edit = Partial<Pick<Row, "name" | "area" | "title">>;
type Member = Pick<Row, "key" | "id"> & Edit;
interface Choices {
  version: number;
  name?: string;
  title?: string;
  rows: Member[];
}
// Draws come from the service and last only while the form is on screen.
interface Form extends Choices {
  drawn?: string;
  rows: (Member & { drawn?: string })[];
}
function activeRows(form: Form, squad: Squad) {
  return form.rows.filter(
    (r) =>
      r.id === undefined || squad.members.some((m) => m.id === r.id && !m.former),
  );
}
function choicesOf(form: Form, squad: Squad): Choices {
  return {
    version: form.version,
    name: form.name,
    title: form.title,
    rows: activeRows(form, squad).map(({ key, id, name, area, title }) => ({
      key,
      id,
      name,
      area,
      title,
    })),
  };
}
function draftWith(choices: Form, squad: Squad): Draft {
  return {
    version: choices.version,
    name: choices.name ?? choices.drawn ?? squad.name,
    title: choices.title ?? squad.operator.title,
    rows: choices.rows.map((row) => {
      const member = squad.members.find((m) => m.id === row.id && !m.former);
      return {
        key: row.key,
        id: row.id,
        name: row.name ?? row.drawn ?? member?.name ?? "",
        area: row.area ?? member?.area ?? "GENERALIST",
        title: row.title ?? member?.title ?? "",
      };
    }),
  };
}

// The form keeps what was typed until it is saved or discarded, also while the
// page reads the project again.
export function SquadForm({
  pt,
  squad,
  parallel,
  canSave,
  request,
  refresh,
}: {
  pt: boolean;
  squad: Squad;
  // How many tasks the project allows at a time.
  parallel: number;
  canSave: boolean;
  request: RequestPort;
  refresh: () => void;
}) {
  const kept = useTyped("squad", (): Choices | undefined =>
    draft ? choicesOf(draft, squad) : undefined,
  );
  const [draft, edit] = useState<Form | null>(() =>
      kept ? choicesOf(kept, squad) : null,
    ),
    [busy, wait] = useState(false),
    [outcome, report] = useState({ text: "", failed: false });
  const t = (en: string, br: string) => (pt ? br : en);
  const unclear = t(
    "The service did not confirm. What you typed is still here.",
    "O serviço não confirmou. O que você digitou continua aqui.",
  );
  const choices: Form = draft
    ? { ...draft, rows: activeRows(draft, squad) }
    : {
        version: squad.version,
        rows: squad.members
          .filter((m) => !m.former)
          .map(({ id }, key) => ({ id, key })),
      };
  const shown = draftWith(choices, squad);
  const { rows } = shown;
  const change = (more: Partial<Form>) => {
    edit({ ...choices, ...more });
    report({ text: "", failed: false });
  };
  const alter = (key: number, more: Edit) =>
    change({
      rows: choices.rows.map((r) => (r.key === key ? { ...r, ...more } : r)),
    });
  const failure = (error: unknown) => {
    const status = error instanceof RequestError ? (error.status ?? 0) : 0;
    report({ text: refusals[status]?.[pt ? 1 : 0] ?? unclear, failed: true });
  };
  async function draw(everyone: boolean) {
    wait(true);
    try {
      const { name, people } = await request("/api/squad", { action: "draw" });
      change(
        everyone
          ? {
              rows: choices.rows.map((r, i) => ({
                ...r,
                name: undefined,
                drawn: people[i],
              })),
            }
          : { name: undefined, drawn: name },
      );
    } catch (error) {
      failure(error);
    }
    wait(false);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (off || !draft || !rows.length) return;
    wait(true);
    try {
      await request("/api/squad", {
        action: "save",
        version: shown.version,
        squad: {
          name: shown.name,
          operator: { title: shown.title },
          members: rows.map(({ id, name, area, title }) => ({
            ...(id ? { id } : {}),
            ...{ name, area, title },
          })),
        },
      });
      edit(null);
      report({ text: t("Squad saved.", "Squad salva."), failed: false });
      refresh();
    } catch (error) {
      failure(error);
    }
    wait(false);
  }
  const off = busy || !canSave;
  const changed = !!draft && draft.version !== squad.version;
  return (
    <form id="squad-form" onSubmit={save}>
      <p>
        {t(
          "Names, areas and titles only change what the screens show. They change no permission and choose nobody for a task.",
          "Nomes, áreas e títulos só mudam o que as telas mostram. Não mudam permissões nem escolhem quem faz uma tarefa.",
        )}
      </p>
      <div className="squad-top">
        <label>
          {t("Squad name", "Nome da squad")}
          <input
            required
            maxLength={24}
            value={shown.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        <button type="button" disabled={off} onClick={() => draw(false)}>
          {t("Draw another name", "Sortear outro nome")}
        </button>
        <label>
          {t("Your title", "Seu título")}
          <input
            required
            maxLength={24}
            value={shown.title}
            onChange={(e) => change({ title: e.target.value })}
          />
        </label>
      </div>
      <h3>
        {t("Members", "Integrantes")} · {rows.length}
      </h3>
      <ul className="squad-members">
        {rows.map((r, i) => {
          const who = r.name || t("member ", "integrante ") + (i + 1);
          return (
            <li key={r.key}>
              <label>
                {t("Name", "Nome")}
                <input
                  required
                  maxLength={20}
                  value={r.name}
                  onChange={(e) => alter(r.key, { name: e.target.value })}
                />
              </label>
              <label>
                {t("Preferred area", "Área preferida")}
                <select
                  value={r.area}
                  onChange={(e) => alter(r.key, { area: e.target.value })}
                >
                  {areas.map((area) => (
                    <option key={area} value={area}>
                      {areaName(area, pt)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Plate title (optional)", "Título na placa (opcional)")}
                <input
                  maxLength={24}
                  value={r.title}
                  onChange={(e) => alter(r.key, { title: e.target.value })}
                />
              </label>
              <button
                type="button"
                disabled={rows.length === 1}
                aria-label={t("Remove ", "Remover ") + who}
                onClick={() =>
                  change({ rows: choices.rows.filter((x) => x.key !== r.key) })
                }
              >
                {t("Remove", "Remover")}
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length < parallel && (
        <p role="note">
          {t(
            `This project allows ${parallel} tasks at a time. Add people, or a running task can have nobody at a desk.`,
            `Este projeto permite ${parallel} tarefas ao mesmo tempo. Acrescente pessoas, ou uma tarefa em execução pode ficar sem ninguém na mesa.`,
          )}
        </p>
      )}
      <div className="row tools">
        <button
          type="button"
          disabled={rows.length >= most}
          onClick={() =>
            change({
              rows: [
                ...choices.rows,
                { key: Math.max(-1, ...rows.map((r) => r.key)) + 1 },
              ],
            })
          }
        >
          {t("Add member", "Adicionar integrante")}
        </button>
        <button type="button" disabled={off} onClick={() => draw(true)}>
          {t("Draw other people", "Sortear outras pessoas")}
        </button>
      </div>
      {changed && (
        <p role="alert">
          {t(
            "The squad changed elsewhere. Discard to see it.",
            "A squad mudou em outro lugar. Descarte para ver.",
          )}
        </p>
      )}
      <div className="row tools">
        <button className="primary" disabled={off || !draft || !rows.length}>
          {t("Save", "Salvar")}
        </button>
        <button
          type="button"
          disabled={busy || !draft}
          onClick={() => {
            edit(null);
            report({ text: "", failed: false });
          }}
        >
          {t("Discard", "Descartar")}
        </button>
      </div>
      <p role={outcome.failed ? "alert" : "status"}>{outcome.text}</p>
    </form>
  );
}
