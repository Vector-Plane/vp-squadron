import { questionBytes, questionRefusal } from "../../adapters/ask.js";
import { cutLine, discardedLine, type Prompt } from "./prompt.js";
import {
  cleanPaste,
  fullScreen,
  plain,
  runScreen,
  type Line,
  type Paste,
} from "./screen.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// East Asian wide ranges and emoji. Other terminals can disagree on a few.
const wide =
  /^(?:[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|.\ufe0f)/u;
// Characters that take a place but show nothing. An emoji keeps its selector.
const blank =
  /[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180d\u180f\u2800\u3164\uffa0\ufe00-\ufe0d\u{e0100}-\u{e01ef}]|(?<!\p{Emoji})[\ufe0e\ufe0f]/u;
function cell(grapheme: string): [string, number] {
  if (grapheme === "\t") return ["    ", 4];
  const text = plain(grapheme);
  // Joined emoji have no width that every terminal agrees on.
  if (text !== grapheme || blank.test(grapheme)) return ["?", 1];
  return [text, wide.test(text) ? 2 : /^\p{M}/u.test(text) ? 0 : 1];
}

// Visible rows. Each stop is a text position and its column.
interface Row {
  text: string;
  stops: [number, number][];
}
function layout(text: string, columns: number): Row[] {
  const rows: Row[] = [{ text: "", stops: [] }];
  let used = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    let row = rows.at(-1)!;
    const [shown, width] = segment === "\n" ? ["", 0] : cell(segment);
    if (used + width > columns) {
      rows.push((row = { text: "", stops: [] }));
      used = 0;
    }
    row.stops.push([index, used]);
    row.text += shown;
    used += width;
    if (segment === "\n") {
      rows.push({ text: "", stops: [] });
      used = 0;
    }
  }
  // The cursor needs a free column after the last character.
  if (used >= columns) {
    rows.push({ text: "", stops: [] });
    used = 0;
  }
  rows.at(-1)!.stops.push([text.length, used]);
  return rows;
}

interface Snapshot {
  text: string;
  at: number;
}
// Text with one cursor that always stands between whole characters.
class Editor {
  text = "";
  at = 0;
  private readonly past: Snapshot[] = [];
  // Returns false and changes nothing when the text would pass the limit.
  replace(from: number, to: number, by: string) {
    const text = this.text.slice(0, from) + by + this.text.slice(to);
    if (by && Buffer.byteLength(text) > questionBytes) return false;
    this.load(text, from + by.length);
    return true;
  }
  load(text: string, at = text.length) {
    if (text !== this.text) {
      this.past.push({ text: this.text, at: this.at });
      if (this.past.length > 200) this.past.shift();
    }
    this.text = text;
    this.at = this.stops().find((stop) => stop >= at) ?? text.length;
  }
  undo() {
    Object.assign(this, this.past.pop());
  }
  insert(text: string) {
    return this.replace(this.at, this.at, text);
  }
  before() {
    return this.stops().findLast((stop) => stop < this.at) ?? 0;
  }
  after() {
    return this.stops().find((stop) => stop > this.at) ?? this.text.length;
  }
  get lineStart() {
    return this.at ? this.text.lastIndexOf("\n", this.at - 1) + 1 : 0;
  }
  get lineEnd() {
    const end = this.text.indexOf("\n", this.at);
    return end < 0 ? this.text.length : end;
  }
  private stops() {
    return [
      ...Array.from(graphemes.segment(this.text), (s) => s.index),
      this.text.length,
    ];
  }
}

const count = (n: number, what: string) =>
  n + " " + what + (n === 1 ? "" : "s");
const bytes = (text: string) =>
  Buffer.byteLength(text) + "/" + questionBytes + " bytes";
const tooLong = `Not added. The text can have at most ${questionBytes} bytes.`;

// Keeps one draft and the submitted texts while the console is open. Nothing
// is written to disk and nothing here runs a command.
export class Composer {
  private readonly editor = new Editor();
  private readonly history: string[] = [];

  // Holds text that arrived at a prompt, where it must not answer anything.
  keep(paste: Paste) {
    const { editor } = this;
    editor.at = editor.text.length;
    const lines = paste.text?.split("\n").length ?? 0;
    return paste.text !== null &&
      editor.insert((editor.text ? "\n" : "") + paste.text)
      ? `Nothing ran. ${count(lines, "pasted line")} went to the draft. Use /compose in the console to edit it.`
      : "Nothing ran. The pasted text is too long for the draft and was not kept.";
  }
  // Called only for text that passed the checks of the preview.
  accepted(text: string) {
    if (this.history.at(-1) !== text) this.history.push(text);
    if (this.history.length > 50) this.history.shift();
    this.editor.load("");
  }
  // The submitted text, or null when the operator left. The draft stays.
  open(prompt: Prompt): Promise<string | null> {
    return fullScreen()
      ? prompt.lend(() => this.onScreen())
      : this.byLine(prompt);
  }

  private onScreen() {
    const { editor, history } = this;
    let note = "";
    let recalled = history.length;
    let live = "";
    let width = 80;
    let top = 0;
    let cursor: [number, number] = [0, 0];
    let closing: NodeJS.Timeout | null = null;
    const place = (rows: Row[]) =>
      rows.findLastIndex((row) => (row.stops[0]?.[0] ?? 0) <= editor.at);
    const column = (row: Row) =>
      row.stops.find(([at]) => at === editor.at)?.[1] ?? 0;
    const vertical = (step: number) => {
      const rows = layout(editor.text, width);
      const from = place(rows);
      const to = rows[from + step];
      if (!to) return;
      const want = column(rows[from]);
      editor.at =
        to.stops.findLast(([, x]) => x <= want)?.[0] ?? to.stops[0][0];
    };
    const recall = (step: number) => {
      const next = recalled + step;
      if (next < 0 || next > history.length) return;
      if (recalled === history.length) live = editor.text;
      recalled = next;
      editor.load(history[next] ?? live);
    };
    const add = (text: string) => {
      if (!editor.insert(text)) note = tooLong;
    };
    // The rest of an unmarked paste would reach the console after closing.
    const close = (finish: () => void) => {
      closing = setTimeout(finish, 50);
    };
    const edit: Record<string, () => void> = {
      return: () => add("\n"),
      enter: () => add("\n"),
      tab: () => add("\t"),
      backspace: () => editor.replace(editor.before(), editor.at, ""),
      delete: () => editor.replace(editor.at, editor.after(), ""),
      left: () => (editor.at = editor.before()),
      right: () => (editor.at = editor.after()),
      up: () => vertical(-1),
      down: () => vertical(1),
      home: () => (editor.at = editor.lineStart),
      end: () => (editor.at = editor.lineEnd),
    };
    const control: Record<string, () => void> = {
      a: edit.home,
      e: edit.end,
      p: () => recall(-1),
      n: () => recall(1),
      u: () => editor.replace(editor.lineStart, editor.at, ""),
      x: () => editor.load(""),
      z: () => editor.undo(),
    };
    return runScreen<string | null>({
      close: () => void (closing && clearTimeout(closing)),
      cursor: () => cursor,
      frame(columns, height) {
        width = Math.max(columns, 4);
        const rows = layout(editor.text, width);
        const chrome = height >= 6;
        const page = Math.max(height - (chrome ? 4 : 1), 1);
        const at = place(rows);
        top = Math.max(at - page + 1, Math.min(top, at, rows.length - page), 0);
        cursor = [at - top + (chrome ? 1 : 0), column(rows[at])];
        const body = rows
          .slice(top, top + page)
          .map(({ text }): Line => ({ text, measured: true }));
        while (body.length < page) body.push({ text: "" });
        const state: Line = note
          ? { text: note, tone: "warning" }
          : {
              text: `${count(editor.text.split("\n").length, "line")}, ${bytes(editor.text)}. Memory only.`,
              tone: "muted",
            };
        return chrome
          ? [
              { text: "Squadron / Composer", tone: "title" },
              ...body,
              { text: "" },
              state,
              {
                text: "^D submit  Esc keep draft  ^P/^N history  ^Z undo  ^X clear",
                tone: "muted",
              },
            ]
          : [...body, state];
      },
      paste({ text, removed }) {
        note =
          text === null || !editor.insert(text)
            ? tooLong
            : `Pasted ${count(text.split("\n").length, "line")}. ` +
              (removed ? count(removed, "control") + " removed. " : "") +
              "Nothing was submitted.";
      },
      key({ name, text, ctrl }, done) {
        note = "";
        if (closing) {
          clearTimeout(closing);
          closing = null;
          note = "More text followed, so nothing was submitted or closed.";
        }
        if (name === "escape" || (ctrl && name === "c"))
          close(() => done(null));
        else if (ctrl && name === "d") {
          const refusal = questionRefusal(editor.text);
          if (refusal) note = refusal;
          else close(() => done(editor.text));
        } else if (ctrl) control[name]?.();
        else if (Object.hasOwn(edit, name)) edit[name]();
        else if (text) add(cleanPaste(text).text ?? "");
      },
    });
  }

  // For terminals without cursor control.
  private async byLine(prompt: Prompt) {
    const { editor, history } = this;
    const commands =
      "Type or paste text. On a line alone: . submits, .show, .last recalls, .clear, .cancel keeps the draft.";
    console.log(commands);
    const show = () =>
      console.log(
        editor.text
          ? editor.text.split("\n").map(plain).join("\n")
          : "Empty draft.",
      );
    if (editor.text) show();
    for (;;) {
      const read = await prompt.burst();
      if (!read || (!read.pasted && read.text === ".cancel")) return null;
      const { text: typed, pasted } = read;
      if (read.discarded) console.log(discardedLine);
      else if (read.cut) console.log(cutLine);
      else if (!pasted && typed === ".") {
        const refusal = questionRefusal(editor.text);
        if (!refusal) return editor.text;
        console.log(refusal);
      } else if (!pasted && typed === ".show") show();
      else if (!pasted && typed === ".clear") editor.load("");
      else if (!pasted && typed === ".last") {
        editor.load(history.at(-1) ?? editor.text);
        show();
      } else {
        const { text } = cleanPaste(typed);
        editor.at = editor.text.length;
        if (text === null || !editor.insert((editor.text ? "\n" : "") + text))
          console.log(tooLong);
      }
    }
  }
}
