// Splits a simple command line of sh into commands and words. Null when it uses
// anything whose result is not visible in the text.
export function shellCommands(text: string): string[][] | null {
  const commands: string[][] = [[]];
  let word: string | null = null;
  const end = () => {
    if (word !== null) commands.at(-1)!.push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) return null;
      word = (word ?? "") + text.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      word ??= "";
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length || /[$`]/.test(text[i]!)) return null;
        if (text[i] === "\\" && text[i + 1] === "\n") return null;
        if (text[i] === "\\" && /[$`"\\]/.test(text[i + 1] ?? "")) i++;
        word += text[i];
      }
    } else if (c === "\\") {
      const next = text[++i];
      if (next === undefined || next === "\n") return null;
      word = (word ?? "") + next;
    } else if (/[;&|\n]/.test(c)) {
      end();
      commands.push([]);
    } else if (/[ \t]/.test(c)) end();
    else if (/[$`<>(){}]/.test(c) || (word === null && /[#~]/.test(c)))
      return null;
    else word = (word ?? "") + c;
  }
  end();
  return commands.filter((words) => words.length);
}
