import type { Excerpt } from "./distillation.js";
import { storable } from "./record.js";

const longest = 280;
// Lessons refuse the same characters. The general category alone misses
// fillers and variation selectors, which are invisible too.
const unseen = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
// Asks for the colored form of an emoji. Common in ordinary text.
const emojiForm = /\ufe0f/g;

export type Sensitive = (text: string) => boolean;

// The only way for words of the operator to enter a summary. The text is
// cleaned before it is judged, so nothing removed can split a credential, and
// judged before the cut, which could otherwise hide half of one.
export function excerpt(value: unknown, sensitive: Sensitive): Excerpt | null {
  if (typeof value !== "string") return null;
  const text = value.replace(emojiForm, "").trim();
  if (!text) return null;
  if (unseen.test(text) || sensitive(text.normalize("NFKC")) || !storable(text))
    return { value: null, state: "WITHHELD" };
  const cleaned = text !== value;
  const points = [...text];
  if (points.length <= longest)
    return { value: text, state: cleaned ? "CLEANED" : "EXACT" };
  return {
    value: points.slice(0, longest).join(""),
    state: cleaned ? "CLEANED_AND_CUT" : "CUT",
  };
}
