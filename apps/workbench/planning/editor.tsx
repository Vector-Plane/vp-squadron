import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type {
  ItemView,
  ItemType,
  PlanningView,
} from "../../../src/planning/contracts";
import { fillFields, type Fields } from "../app/typed";
import { locale } from "./labels";
import css from "./planning.module.css";

export type Action = "edit" | "create" | "move" | "sprint" | "retro" | "import";
export type Draft = {
  action: Action;
  item?: ItemView;
  sprint?: PlanningView["sprints"][number];
  sequence: number;
  // Text from before the project data was withheld, for the new form.
  typed?: Fields;
};
export function editorTitle(draft: Draft, pt: boolean) {
  const { t } = locale(pt);
  const heading = {
    create: t("New item", "Novo item"),
    edit: t("Edit", "Editar"),
    move: t("Move", "Mover"),
    sprint: t("New sprint", "Nova sprint"),
    retro: t("Retrospective", "Retrospectiva"),
    import: t("Import JSON", "Importar JSON"),
  };
  return [heading[draft.action], draft.item?.key ?? draft.sprint?.key]
    .filter(Boolean)
    .join(" ");
}

const isField = (
  field: EventTarget,
): field is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
  field instanceof HTMLInputElement ||
  field instanceof HTMLSelectElement ||
  field instanceof HTMLTextAreaElement;

// A fresh board may have removed a sprint, dependency or destination.
function available(form: HTMLFormElement, fields: Fields): Fields {
  const controls = [...form.elements];
  return fields.filter(([name, value, checked]) =>
    controls.some((field) => {
      if (!isField(field) || field.name !== name) return false;
      if (field instanceof HTMLSelectElement)
        return [...field.options].some(
          (option) => !option.disabled && option.value === value,
        );
      if (field.type === "checkbox")
        return field.value === value && checked !== undefined;
      return checked === undefined;
    }),
  );
}

export function Editor({
  draft,
  view,
  pt,
  cancel,
  save,
  pending,
  stale,
  problem,
  onEdit,
}: {
  draft: Draft;
  view: PlanningView;
  pt: boolean;
  cancel: () => void;
  save: (body: Record<string, unknown>) => void;
  pending: boolean;
  stale: boolean;
  problem: string;
  onEdit: (fields: Fields) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const edited = useRef<Fields>(draft.typed ?? []);
  const [missing, flag] = useState(false);
  useLayoutEffect(() => {
    const own = form.current!;
    const visible = available(own, edited.current);
    fillFields(own, visible);
    flag(visible.length !== edited.current.length);
  }, [view]);
  function keep(fields: Fields) {
    edited.current = fields;
    onEdit(fields);
    flag(available(form.current!, fields).length !== fields.length);
  }
  function remember(event: FormEvent<HTMLFormElement>) {
    const field = event.target;
    if (!isField(field) || !field.name) return;
    const { name, value } = field;
    const checked =
      field instanceof HTMLInputElement && field.type === "checkbox"
        ? field.checked
        : undefined;
    const next = edited.current.filter(
      ([key, id]) => key !== name || (checked !== undefined && id !== value),
    );
    next.push([name, value, checked]);
    keep(next);
  }
  const { action, item, sprint } = draft;
  const { t, name } = locale(pt);
  const labels: Record<Action, string> = {
    create: t("Create item", "Criar item"),
    edit: t("Save changes", "Salvar alterações"),
    move: t("Move item", "Mover item"),
    sprint: t("Create sprint", "Criar sprint"),
    retro: t("Save retrospective", "Salvar retrospectiva"),
    import: t("Import into backlog", "Importar para o backlog"),
  };
  const entry = action === "create" || action === "edit";
  const options = view.items.filter((i) => i.key !== item?.key);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || pending || missing) return;
    const form = new FormData(event.currentTarget);
    const fields = Object.fromEntries(form);
    const key = item?.key ?? sprint?.key ?? fields.key;
    if (action === "import") return save({ action, items: fields.items });
    if (action === "sprint")
      return save({ ...fields, action, capacity: Number(fields.capacity) });
    if (!entry) return save({ ...fields, action, key });
    save({
      ...fields,
      key,
      action,
      depends: form.getAll("depends"),
      parent: fields.parent || null,
      sprint: fields.sprint || null,
      evidence: fields.evidence || null,
      points: fields.points === "" ? null : Number(fields.points),
    });
  }
  return (
    <form
      ref={form}
      className={css.editor}
      onChange={remember}
      onSubmit={submit}
      aria-label={labels[action]}
    >
      {action === "move" && item ? (
        <h3>{item.title}</h3>
      ) : (
        <p>
          {t(
            "Saved locally. Leave out secrets and personal data.",
            "Salvo localmente. Não inclua segredos nem dados pessoais.",
          )}
        </p>
      )}
      <fieldset disabled={pending || stale}>
        {(action === "create" || action === "sprint") && (
          <label>
            {t("ID", "ID")}
            <input
              name="key"
              placeholder={action === "create" ? "API-1" : "SP-1"}
              autoCapitalize="characters"
              pattern="[A-Z][A-Z0-9\-]{0,23}"
              title={t(
                "Start with A to Z, then use uppercase letters, digits or hyphens",
                "Comece com A a Z e use apenas maiúsculas, números ou hífen",
              )}
              required
              maxLength={24}
            />
          </label>
        )}
        {action === "create" && (
          <label>
            {t("Type", "Tipo")}
            <select name="type">
              {(
                [
                  "task",
                  "feature",
                  "story",
                  "bug",
                  "epic",
                  "release",
                ] as ItemType[]
              ).map((kind) => (
                <option value={kind} key={kind}>
                  {name(kind)}
                </option>
              ))}
            </select>
          </label>
        )}
        {(entry || action === "sprint") && (
          <label className={css.wide}>
            {t("Title", "Título")}
            <input
              required
              name="title"
              defaultValue={item?.title}
              maxLength={100}
            />
          </label>
        )}
        {entry && (
          <>
            <label className={css.wide}>
              {t("Acceptance criterion", "Critério de aceitação")}
              <input
                name="acceptance"
                required
                maxLength={160}
                defaultValue={item?.acceptance}
              />
            </label>
            <label>
              {t("Point estimate", "Estimativa em pontos")}
              <input
                type="number"
                name="points"
                min="0"
                max="999"
                defaultValue={item?.points ?? ""}
              />
            </label>
            <label>
              Sprint
              <select name="sprint" defaultValue={item?.sprint ?? ""}>
                <option value="">{t("Unassigned", "Sem sprint")}</option>
                {view.sprints.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.key} · {s.title}
                  </option>
                ))}
              </select>
            </label>
            <details className={css.related}>
              <summary>
                {t("Dependencies and evidence", "Dependências e evidências")}
              </summary>
              <label>
                {t("Parent", "Item superior")}
                <select name="parent" defaultValue={item?.parent ?? ""}>
                  <option value="">{t("None", "Nenhum")}</option>
                  {options.map((i) => (
                    <option key={i.key} value={i.key}>
                      {i.key} · {i.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Evidence ID", "ID da evidência")}
                <input
                  name="evidence"
                  maxLength={80}
                  defaultValue={item?.evidence ?? ""}
                />
              </label>
              {options.length > 0 && (
                <fieldset className={css.checks}>
                  <legend>
                    {t("Prerequisites · up to 12", "Pré-requisitos · até 12")}
                  </legend>
                  {options.map((i) => (
                    <label key={i.key}>
                      <input
                        name="depends"
                        type="checkbox"
                        value={i.key}
                        defaultChecked={item?.depends.includes(i.key)}
                      />{" "}
                      {i.key} · {i.title}
                    </label>
                  ))}
                </fieldset>
              )}
            </details>
          </>
        )}
        {action === "move" && item && (
          <label>
            {t("Move from", "Mover de")} {name(item.state)} {t("to", "para")}
            <select required name="to" defaultValue="">
              <option value="" disabled>
                {t("Choose a stage", "Escolha uma etapa")}
              </option>
              {item.allowed.map((state) => (
                <option key={state} value={state}>
                  {name(state)}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === "sprint" && (
          <>
            <label>
              {t("Method", "Método")}
              <select name="method">
                <option value="scrum">Scrum</option>
                <option value="kanban">Kanban</option>
                <option value="scrumban">Scrumban</option>
              </select>
            </label>
            <label>
              {t("Start date", "Data inicial")}
              <input type="date" name="start" required />
            </label>
            <label>
              {t("End date", "Data final")}
              <input type="date" name="end" required />
            </label>
            <label>
              {t("Capacity in points", "Capacidade em pontos")}
              <input
                name="capacity"
                type="number"
                min="0"
                max="9999"
                required
              />
            </label>
          </>
        )}
        {action === "retro" && (
          <label className={css.wide}>
            {t("Retrospective", "Retrospectiva")}
            <input
              required
              maxLength={200}
              name="note"
              defaultValue={sprint?.note ?? ""}
            />
          </label>
        )}
        {action === "import" && (
          <label className={css.wide}>
            {t(
              "JSON array · 1–10 new items with key, type and title",
              "Lista JSON · 1–10 itens novos com key, type e title",
            )}
            <textarea
              spellCheck={false}
              name="items"
              rows={7}
              maxLength={1750}
              required
            />
          </label>
        )}
      </fieldset>
      {stale && (
        <p role="alert">
          {t(
            "The journal changed. Review the new board and start a fresh edit.",
            "O registro mudou. Confira o quadro e inicie uma nova edição.",
          )}
        </p>
      )}
      {missing && (
        <div className={css.hold}>
          <p role="alert">
            {t(
              "Some draft choices are unavailable. Wait for them to return or discard those choices and review the form.",
              "Algumas opções do rascunho estão indisponíveis. Aguarde o retorno ou descarte essas opções e revise o formulário.",
            )}
          </p>
          <button
            type="button"
            disabled={pending || stale}
            onClick={() => keep(available(form.current!, edited.current))}
          >
            {t("Discard unavailable choices", "Descartar opções indisponíveis")}
          </button>
        </div>
      )}
      {problem && (
        <p className={css.hold} role="alert">
          {problem}
        </p>
      )}
      <div className={css.bar}>
        <button
          className={css.primary}
          disabled={pending || stale || missing}
          type="submit"
        >
          {pending ? t("Saving…", "Salvando…") : labels[action]}
        </button>
        <button type="button" disabled={pending} onClick={cancel}>
          {t("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
}
