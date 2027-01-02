// The search for private values takes quadratic time on some long repeats, and an
// agent can write one. It reads this shorter text instead, where the first value
// that it refuses is the same one. A later value can be missing.
export interface Condensed {
  text: string;
  // The place in the original text. Ask for places in ascending order.
  at(index: number): number;
}

// Shorter runs, such as an indentation, cost little and stay as they are.
const blanks = /\s{16,}/g;
// What the search tells apart in a run: its first character, a plain space, a
// line break or another blank, and that it has more than one character.
const blank = (run: string) =>
  run[0] +
  (run.includes(" ") ? " " : "\t") +
  (/[\n\r\u2028\u2029]/.test(run) ? "\n" : /[^ ]/.test(run) ? "\t" : "");
// Only the long runs of blanks. For a rule that finds key blocks in its own way.
export const withoutLongBlanks = (text: string) => text.replace(blanks, blank);

// A key block ends on its line, so when the first start of a line has no end the
// others have none. They change one letter and stay a word of the same length.
const block = /-----BEGIN /gi;
const firstBlock = /(-----BEGIN )(.+)/gi;
const oneBlock = (text: string) =>
  text.replace(
    firstBlock,
    (_, first: string, rest: string) =>
      first + rest.replace(block, "-----BExIN "),
  );

// An address with a value has a colon and then an at sign before the next space
// or slash. One without both is no address: its second slash becomes a dot. One
// with both is always refused, so nothing after its at sign can matter.
function oneAddress(text: string) {
  let done = "",
    from = 0;
  for (const { index, 1: rest } of text.matchAll(/:\/\/(?=([^ /]*))/g)) {
    const colon = rest.indexOf(":", 1);
    const end = rest.lastIndexOf("@");
    const start = index + 3;
    if (colon > 0 && end > colon + 1)
      return done + text.slice(from, start + end + 1);
    done += text.slice(from, start - 1) + ".";
    from = start;
  }
  return done + text.slice(from);
}

export function condensed(text: string): Condensed {
  const moves: { from: number; by: number }[] = [];
  let by = 0,
    next = 0,
    moved = 0;
  const short = text.replace(blanks, (run, index: number) => {
    const kept = blank(run);
    const from = index - by + kept.length;
    by += run.length - kept.length;
    moves.push({ from, by });
    return kept;
  });
  return {
    text: short.includes("://") ? oneAddress(oneBlock(short)) : oneBlock(short),
    at(index) {
      while (next < moves.length && moves[next].from <= index)
        moved = moves[next++].by;
      return index + moved;
    },
  };
}
