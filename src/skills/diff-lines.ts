// The lines of one file in a Git diff, or of ordinary text, which has no hunk.
// Hunk sizes decide what is a header, so changed text cannot imitate one.
export interface DiffRow {
  // Start of the row in the text, and its content without the marker.
  offset: number;
  text: string;
  // null outside a hunk, and for the notice about a missing final newline,
  // which has no text.
  mark: "+" | "-" | " " | null;
  hunk: number;
  // Line numbers of the two versions. A row has one or both.
  old: number;
  new: number;
}

export function* diffRows(part: string): Generator<DiffRow> {
  let before = 0,
    after = 0,
    left = 0,
    right = 0,
    offset = 0,
    hunk = 0;
  for (const row of part.split("\n")) {
    const inside = left > 0 || right > 0;
    const sign = row[0];
    const mark =
      !inside || sign === "\\"
        ? null
        : sign === "+" || sign === "-"
          ? sign
          : " ";
    const text = mark ? row.slice(1) : inside ? "" : row;
    yield { offset, text, mark, hunk, old: before, new: after };
    offset += row.length + 1;
    if (mark && mark !== "+") {
      before++;
      left--;
    }
    if (mark && mark !== "-") {
      after++;
      right--;
    }
    if (inside) continue;
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!header) continue;
    before = Number(header[1]);
    left = Number(header[2] ?? 1);
    after = Number(header[3]);
    right = Number(header[4] ?? 1);
    hunk++;
  }
}

// Enough for any name before the value and for the start of the value. A fixed
// size keeps the search linear, whatever the length of a line.
const reach = 256;
const plain = (text: string) => text.trim().replace(/\s+/g, " ");
const comment = /^(?:\/\/|\/\*|\*\/|<!--|(?:#|\*|--|;)(?=\s|$))/;
const marker = /^(?:\/\/+|\/\*+|<!--|#+|\*\/?|--|;)\s*/;
const note = /^(?:\/\/.*|\/\*.*?(?:\*\/|$)|\*\/|<!--.*|[#*;-].*)\s*/;
// What a line can still hold after the separator when its value comes below: a
// comment, an open quote or parenthesis, a continuation or a YAML block mark.
// Only the first anchor of a word is followed to the end of that word.
const trailing =
  /((?:=|:(?=\s))\s*(?:(?:[&!](?<!=[&!]\S*?=[&!])\S*\s)?[|>][+-]?\d?[+-]?\s)?)(?:\/\/|\/\*|<!--|(?:#|--|;)(?=\s|$)).*$/;
const opening =
  /([:=])\s*(?:["'`]{1,3}|\(|\\|(?<=:\s)(?:[&!]\S*\s)?[|>][+-]?\d?[+-]?)$/;
// In YAML another key below a key opens a mapping, not a value.
const nested = /^(?:- )?["']?[\w.$/-]+["']?:(?:\s|$)/;

// A branch such as `case "a":` opens a block. With another colon inside, the
// line can hold a name of its own and is read as usual.
const branch = /^(?:case|if|elif|while|for)(?=[\s("'])[^:]*:$/;

type Refused = (text: string, below: number) => boolean;
export interface Wrapped {
  row: DiffRow;
  // null for ordinary text.
  side: "old" | "new" | null;
}

// One version of the file, read two lines at a time without indentation, blank
// lines and comments.
class Version {
  // The last line with content, and whether its value has to come below.
  #text = "";
  #open = false;
  #comment = false;
  #changed = false;
  #row: DiffRow | null = null;
  constructor(private readonly refused: Refused) {}
  // Returns the row of the name when this row completes a refused value.
  read(row: DiffRow): DiffRow | null {
    if (this.#row?.hunk !== row.hunk) {
      this.#open = this.#comment = false;
      this.#text = "";
    }
    let text = plain(row.text);
    const commented = comment.test(text);
    // Commented code keeps its value. A comment between code lines does not.
    if (commented)
      text = text.replace(this.#open && !this.#comment ? note : marker, "");
    if (!text) return null;
    const changed = row.mark !== " ";
    if (
      (this.#open || (this.#text && text.startsWith("="))) &&
      (this.#changed || changed) &&
      this.#refuses(text)
    )
      return this.#row;
    if (/[:=]/.test(text))
      text = text.replace(trailing, "$1").trimEnd().replace(opening, "$1");
    // A line with only a separator or an opening mark continues the one above.
    if (this.#text && /^[:=]$/.test(text)) {
      this.#text = this.#text.slice(-reach) + " " + text;
      this.#open = true;
      this.#changed ||= changed;
    } else if (!this.#open || !/^(?:["'`]{1,3}|\(|\\)$/.test(text)) {
      this.#text = text;
      this.#open = /[:=]$/.test(text);
      this.#comment = commented;
      this.#changed = changed;
      this.#row = row;
    }
    return null;
  }
  #refuses(text: string) {
    const above = this.#text.slice(-reach);
    return (
      !branch.test(this.#text) &&
      !(above.endsWith(":") && nested.test(text)) &&
      this.refused(above + "\n " + text.slice(0, reach), above.length + 2)
    );
  }
}

// A formatter can move a value to the line below its name. `refused` gets the
// joined text and where the second line starts. Files and hunks are never
// joined, and at least one of the two lines has changed. Text outside a hunk is
// read as it is.
export function wrappedValue(part: string, refused: Refused): Wrapped | null {
  const versions = { new: new Version(refused), old: new Version(refused) };
  const ordinary = new Version(refused);
  for (const row of diffRows(part)) {
    if (row.mark === null) {
      const found = ordinary.read(row);
      if (found) return { row: found, side: null };
      continue;
    }
    for (const side of ["new", "old"] as const) {
      if (row.mark === (side === "new" ? "-" : "+")) continue;
      const found = versions[side].read(row);
      if (found) return { row: found, side };
    }
  }
  return null;
}
