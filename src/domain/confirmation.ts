import { randomInt } from "node:crypto";
import { digest } from "../policies/files.js";

// Everything that the operator sees before one decision. The terminal escapes
// all of it, so a value may come from an agent.
export interface Screen {
  command: string;
  // Digest of what the decision applies to.
  subject: string;
  answer: string;
  facts: Record<string, string>;
  // Whole texts, such as a diff. Never a part of one.
  texts: { title: string; text: string | Buffer }[];
}

// The answer of a command that still needs the code. Nothing was recorded. A
// caller without a terminal returns it as it is, and the screen stays out.
export class Unconfirmed {
  readonly version = 1;
  readonly status = "BLOCKED";
  readonly reason = "TERMINAL_REQUIRED";
  readonly detail =
    "This is a decision of the project owner. Ask the owner to run this command.";
  readonly #screen: Screen;
  constructor(screen: Screen) {
    this.#screen = screen;
  }
  get screen() {
    return this.#screen;
  }
}

// Proof that the code of one screen was typed. It shows that a terminal was
// used, not who used it: any program of the same user can open a terminal.
declare const typed: unique symbol;
export interface Confirmation {
  readonly [typed]: true;
}

export const confirmationMinutes = 30;
const unspent = new WeakMap<Confirmation, { seen: string; until: number }>();

const seenAs = ({ command, subject, answer, facts, texts }: Screen) =>
  digest(
    JSON.stringify([
      command,
      subject,
      answer,
      Object.entries(facts),
      texts.map(({ title, text }) => [title, digest(text)]),
    ]),
  );

// A new code for each request, good for one attempt. Only the terminal that
// shows this screen may show the code. It never enters a result or a record.
export function challenge(screen: Screen) {
  const code = String(randomInt(1e6)).padStart(6, "0");
  const seen = seenAs(screen);
  const until = Date.now() + confirmationMinutes * 60000;
  let open = true;
  const answer = (text: string) => {
    const right = open && text === code && Date.now() < until;
    open = false;
    if (!right) return null;
    const confirmation = Object.freeze({}) as Confirmation;
    unspent.set(confirmation, { seen, until });
    return confirmation;
  };
  return { code, answer };
}

// Call this last, with the screen as it would be now, and commit only if it
// returns null. A confirmation of another screen is spent and refused too.
export function unconfirmed(
  screen: Screen,
  confirmation: Confirmation | undefined,
): Unconfirmed | null {
  const kept = confirmation && unspent.get(confirmation);
  if (confirmation) unspent.delete(confirmation);
  const good = kept && kept.seen === seenAs(screen) && Date.now() < kept.until;
  return good ? null : new Unconfirmed(screen);
}

// What the record of a confirmed decision says about it.
export const typedInTerminal = {
  confirmation: "TYPED_IN_TERMINAL",
} as const;
