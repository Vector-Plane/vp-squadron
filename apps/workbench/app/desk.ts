import { useSyncExternalStore } from "react";
import { knownRefusal } from "./refusals";
import type { RequestPort } from "./types";

export type Action =
  "refresh" | "plan" | "run" | "resume" | "pause" | "acknowledge" | "handoff";
// The action under review in the panel.
export type Pending = {
  action: Action;
  mission?: string;
  failure?: string;
  sequence: number;
  id: string;
  typed: string;
  // Why the service refused it before. The panel then opened again.
  refusal?: string;
  code?: number;
  // An unclassified conflict preserves typing but never authorizes a retry.
  inert?: true;
};
export type Outcome = {
  text: string;
  failed: boolean;
  at?: string;
  old?: boolean;
};
export const none: Outcome = { text: "", failed: false };
interface State {
  pending?: Pending;
  // An action that holds the others until its answer.
  acting: boolean;
  outcome: Outcome;
}

// Only a panel with a field has typed text. Its mission leaves the memory with
// the project data and is found again by the digest of its failure.
function nameless(p?: Pending): Pending | undefined {
  if (!p || (p.action !== "plan" && p.action !== "acknowledge")) return;
  const { action, typed, id, sequence, failure, refusal, code } = p;
  if (action === "acknowledge" && (!failure || !/^[a-f0-9]{64}$/.test(failure)))
    return;
  return {
    action,
    typed,
    id,
    sequence,
    ...(action === "acknowledge" ? { failure } : {}),
    ...(p.inert ? { inert: true, code: 409 } : {}),
    ...(refusal && knownRefusal(refusal) ? { refusal, code } : {}),
  };
}

// The panel, the action that runs and its result. They outlive the page, which
// closes when the project data may no longer be shown.
export class Desk {
  private state: State = { acting: false, outcome: none };
  private withheld = false;
  private disclosure = 0;
  private visit = 0;
  private session = 0;
  private readonly listeners = new Set<() => void>();
  readonly listen = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly now = () => this.state;
  set(more: Partial<State>) {
    this.state = { ...this.state, ...more };
    if (this.withheld) this.state.pending = nameless(this.state.pending);
    for (const listener of this.listeners) listener();
  }
  readonly review = (pending?: Pending) => this.set({ pending });
  readonly finish = (text: string, failed: boolean) =>
    this.set({ outcome: { text, failed, at: new Date().toISOString() } });
  // Another page starts clean. A command that still runs keeps its line.
  readonly leave = () => {
    this.visit++;
    this.set({
      pending: undefined,
      ...(this.state.acting ? {} : { outcome: none }),
    });
  };
  withhold() {
    this.withheld = true;
    this.disclosure++;
    this.set({ outcome: none });
  }
  release() {
    this.withheld = false;
  }
  clear() {
    this.withheld = false;
    this.visit++;
    this.session++;
    this.set({ pending: undefined, acting: false, outcome: none });
  }
  // Sends the reviewed action. Nothing here belongs to a page.
  async send(
    { action, mission, failure, sequence, id, typed }: Pending,
    request: RequestPort,
    words: {
      answer: (result: Result) => { text: string; failed: boolean };
      // Undefined opens the panel again with the reason of the service.
      failure: (
        error: unknown,
        stays: boolean,
        trusted: boolean,
      ) => string | undefined;
      again: (
        error: unknown,
        trusted: boolean,
      ) => Pick<Pending, "refusal" | "code" | "inert">;
    },
  ) {
    const { visit, session, disclosure } = this,
      owns = action !== "pause",
      again = nameless({ action, failure, sequence, id, typed });
    if (owns) this.set({ acting: true });
    try {
      const sent = request("/api/action", {
        action,
        failure,
        sequence,
        id,
        mission: action === "plan" ? typed : mission,
        ...(action === "acknowledge" && typed ? { reason: typed } : {}),
      });
      // The request has its payload. Drop the named panel before suspending.
      mission = undefined;
      failure = undefined;
      const result: Result = await sent;
      if (session !== this.session) return;
      const trusted = !this.withheld && disclosure === this.disclosure;
      const { text, failed } = words.answer({
        status: result?.status,
        sequence: trusted ? result?.sequence : undefined,
        file: trusted ? result?.file : undefined,
      });
      this.finish(text, failed);
    } catch (error) {
      // That session ended, and this desk may already belong to another.
      if (session !== this.session) return;
      const stays = !!again?.typed && visit === this.visit && !this.state.pending;
      const trusted = !this.withheld && disclosure === this.disclosure;
      const line = words.failure(error, stays, trusted);
      if (line === undefined && again)
        this.set({
          outcome: none,
          pending: {
            ...again,
            ...words.again(error, trusted),
            id: crypto.randomUUID(),
          },
        });
      else if (line !== undefined) this.finish(line, true);
    } finally {
      if (owns && session === this.session) this.set({ acting: false });
    }
  }
}
export type Result = { status?: unknown; file?: string; sequence?: number };
export const useDesk = (desk: Desk) =>
  useSyncExternalStore(desk.listen, desk.now, desk.now);
