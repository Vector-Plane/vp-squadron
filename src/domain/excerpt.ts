import type { Excerpt } from "./distillation.js";
import { storable } from "./record.js";

const longest = 280;
// Lessons refuse the same characters. The general category alone misses
// fillers and variation selectors, which are invisible too.
const unseen = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
// Asks for the colored form of an emoji. Common in ordinary text.
const emojiForm = /\ufe0f/g;

// They name the person who owns the folder. `/users/42` is a common address of
// an API, so only the Windows form ignores the case.
const homePaths = [
  /(?:^|[^\w.])(?:(?:\/(?:var|usr|mnt\/[a-z]))?\/(?:home|Users)\/+|\/mnt\/[a-z]\/users\/+|~\/)[^\s/]/,
  /(?:^|[^\w.\\])(?:\\\\[\w.$-]+)?\\+Users\\+[^\s\\]/i,
];

export type Sensitive = (text: string) => boolean;

// The only way for words of the operator to enter a summary. The text is
// cleaned before it is judged, so nothing removed can split a credential, and
// judged before the cut, which could otherwise hide half of one.
export function excerpt(
  value: unknown,
  sensitive: Sensitive,
  most = longest,
): Excerpt | null {
  if (typeof value !== "string") return null;
  const text = value.replace(emojiForm, "").trim();
  if (!text) return null;
  const plain = text.normalize("NFKC");
  if (
    unseen.test(text) ||
    homePaths.some((form) => form.test(plain)) ||
    sensitive(plain) ||
    !storable(text)
  )
    return { value: null, state: "WITHHELD" };
  const cleaned = text !== value;
  const points = [...text];
  if (points.length <= most)
    return { value: text, state: cleaned ? "CLEANED" : "EXACT" };
  return {
    value: points.slice(0, most).join(""),
    state: cleaned ? "CLEANED_AND_CUT" : "CUT",
  };
}
