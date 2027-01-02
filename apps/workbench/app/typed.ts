import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

// What a person typed, and nothing that the service sent. The pages leave the
// memory with the project data, and take their text again when it returns.
export class Typed {
  private readonly kept = new Map<string, unknown>();
  private readonly readers = new Map<string, () => unknown>();
  // Takes the text of the open pages, just before they close.
  save() {
    for (const [name, read] of this.readers) {
      const text = read();
      if (text !== undefined) this.kept.set(name, text);
    }
  }
  look(name: string) {
    return this.kept.get(name);
  }
  // From here on the page has the text.
  follow(name: string, read: () => unknown) {
    this.kept.delete(name);
    this.readers.set(name, read);
    return () => {
      if (this.readers.get(name) === read) this.readers.delete(name);
    };
  }
  clear() {
    this.kept.clear();
  }
}
export const TypedContext = createContext<Typed | null>(null);

// Gives the kept text to the first render of the page. `read` gives the text of
// now, or undefined when nobody typed.
export function useTyped<T>(name: string, read: () => T | undefined) {
  const typed = useContext(TypedContext);
  const [kept] = useState(() => typed?.look(name) as T | undefined);
  const latest = useRef(read);
  useLayoutEffect(() => {
    latest.current = read;
  });
  useLayoutEffect(
    () => typed?.follow(name, () => latest.current()),
    [typed, name],
  );
  return kept;
}

type Field = [name: string, value: string, checked?: boolean];
const fieldsOf = (form: HTMLFormElement) =>
  [...form.elements].filter(
    (e): e is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
      (e instanceof HTMLInputElement ||
        e instanceof HTMLSelectElement ||
        e instanceof HTMLTextAreaElement) &&
      !!e.name,
  );
const ticks = (e: Element): e is HTMLInputElement =>
  e instanceof HTMLInputElement && ["checkbox", "radio"].includes(e.type);
// Only the fields that differ from what the service gave.
export const changedFields = (form: HTMLFormElement): Field[] =>
  fieldsOf(form).flatMap((e): Field[] => {
    if (ticks(e))
      return e.checked === e.defaultChecked
        ? []
        : [[e.name, e.value, e.checked]];
    const given =
      e instanceof HTMLSelectElement
        ? ([...e.options].find((o) => o.defaultSelected) ?? e.options[0])?.value
        : e.defaultValue;
    return e.value === given ? [] : [[e.name, e.value]];
  });
export function fillFields(form: HTMLFormElement, fields: Field[]) {
  for (const [name, value, checked] of fields)
    for (const e of fieldsOf(form)) {
      if (e.name !== name) continue;
      if (!ticks(e)) e.value = value;
      else if (e.value === value) e.checked = !!checked;
    }
}
export type Fields = Field[];
