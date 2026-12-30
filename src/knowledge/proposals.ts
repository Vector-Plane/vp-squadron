import { storable, type Data } from "../domain/record.js";
import { digest } from "../policies/files.js";
import { plain } from "./lessons.js";

// What an agent suggests is text from outside. It is shown to the operator with
// the run and becomes a lesson only if they propose and approve it themselves.
export interface Proposal {
  when: string;
  advice: string;
}
const marker = "LESSON PROPOSAL: ";
export const proposalRequest =
  "\n\nIf this task showed something useful for later tasks, you may end your final message with one line in this form. The operator reads it and decides. Otherwise leave it out.\n" +
  marker +
  '{"when": "the case, 200 characters at most", "advice": "what to do, 600 characters at most"}\n';

// Null unless the last line is exactly one proposal within the lesson limits.
export function proposalIn(message: string): Proposal | null {
  const line = message.trimEnd().split("\n").at(-1)!;
  if (!line.startsWith(marker) || line.length > 4000) return null;
  try {
    const { when, advice, ...rest } = JSON.parse(line.slice(marker.length));
    return !Object.keys(rest).length &&
      plain(when, 200) &&
      plain(advice, 600) &&
      storable([when, advice])
      ? { when, advice }
      : null;
  } catch {
    return null;
  }
}

export const proposalDigest = ({ when, advice }: Data) =>
  digest(JSON.stringify({ when, advice }));
