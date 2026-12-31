// Credential formats recognized without a keyword beside them. Each boundary
// adds this list to its own older rule. Readers of existing journals, bundles
// and installed packages, and the inventory behind the project fingerprint,
// keep only the older rule, or accepted data would become unreadable or stale.
//
// Shapes follow the real case and length. A shape that also fits ordinary
// names would refuse every record of a legitimate project.
const shapes = [
  "gh[pousr]_[A-Za-z0-9]{20}",
  "github_pat_[A-Za-z0-9]{20}",
  "A[KS]IA[A-Z0-9]{16}(?![A-Za-z0-9])",
  "sk-[\\w-]{16}",
  "AIza[\\w-]{30}",
  "xox[a-eprs]-(?=[\\w%-]{0,11}\\d)[\\w%-]{12}",
  "xapp-\\d-[A-Z0-9]{8}",
];
// The last two JSON segments of a signed token. The signature may be empty.
// Exact and lazy repeats keep long values from overflowing the stack.
const signed = "[\\w-]\\.eyJ[\\w-]{8}[\\w-]*?\\.";

export const knownFormat = new RegExp(
  `(?<![A-Za-z0-9])(?:${shapes.join("|")})|${signed}`,
);

// UTF-16 text has a zero byte beside each letter, so these rules would miss it.
// The second start covers the other byte order.
export function* readings(data: Buffer) {
  yield data.toString("latin1");
  if (!data.includes(0)) return;
  yield data.toString("utf16le");
  yield data.subarray(1).toString("utf16le");
}

// A name shown in a refusal can itself hold the refused value.
export const shown = (name: string, refused: (text: string) => boolean) =>
  /^[\w./-]{1,160}$/.test(name) && !knownFormat.test(name) && !refused(name)
    ? name
    : "REDACTED";
