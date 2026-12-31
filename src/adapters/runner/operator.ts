import {
  typedInTerminal,
  unconfirmed,
  type Confirmation,
  type Unconfirmed,
} from "../../domain/confirmation.js";
import { notCounted } from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";
import type { Journal } from "../../storage/journal.js";
import { amount } from "./authorization.js";
import type { Consent } from "./consent.js";
import { costScreen, limitScreen } from "./decision-screens.js";
import { active, alive, RunLedger, unresolved } from "./ledger.js";
import { programs } from "./programs.js";
import {
  entryOf,
  isSettled,
  notMetered,
  quotas,
  tokensOf,
  totals,
  undated,
  windows,
  type Entries,
  type Entry,
} from "./usage.js";

export const nextStep: Record<string, string> = {
  LOGIN_LEAKED: "Replace the login at its provider. Then agents allow",
  UNRESOLVED_COST: "Review agents usage, then agents settle",
  UNCAPPED_RUN_OPEN:
    "A run without a cost ceiling is open in this or another project. Wait for it or settle it",
  UNCAPPED_RUN_NEEDS_EXCLUSIVITY: "Wait until no other agent run is active",
  OPERATOR_CEILING: "Review agents limit",
  CONFIRM_UNCOMMITTED_WORK:
    "Review these files. To delete them, repeat with --digest DIGEST --execute",
  CONFIRM_UNREADABLE_COPY:
    "The files cannot be compared. Review the directory. To delete it, repeat with --confirm and the same --id",
  WORKTREE_NOT_REMOVED:
    "Something other than the copy is there, or it cannot be deleted. Review the directory yourself",
  COPY_CHANGED: "It changed during this command. Review agents clean again",
  COST_NOT_METERED:
    "The work of an editor chat has no cost that Squadron can record. Nothing waits for it",
  CHAT_CLIENT_REQUIRED: "Repeat with --client and one of these chats",
  CHAT_TEXT_CHANGED:
    "The text is not the one that was handed over. End that hand-over, then prepare a new one",
  CHAT_WORK_RETURNED: "Review it with mission decide",
  COPIES_TO_CLEAN: "Review these copies, then agents clean",
  GIVEN_UP: "This task was given up. Use mission resume",
  JOURNAL_BUSY: "Another command writes in this project. Repeat this one later",
  LOCK_CHANGED:
    "The mission can no longer be resumed with the rules of its plan. Review mission drift",
  MCP_CONFIG_CHANGED:
    "Something changed this file. Restore it, or use agents release. The key in use stays valid unless a change was already recorded",
  MCP_CONFIG_EXISTS: "Another file is there, and Squadron does not replace it",
  RUN_NOT_OPEN: "It has already ended",
  AMBIGUOUS_RUN: "Repeat with --id KEY",
  CONFIRM_DIFFERS: "Leave --confirm out, or repeat the same value",
};
export const blocked = (reason: string, details: Data = {}) => ({
  version: 1,
  status: "BLOCKED",
  reason,
  ...(nextStep[reason] ? { next: nextStep[reason] } : {}),
  ...details,
});
// Every cost that is not final, with the key that settles it.
export const openCosts = (entries: Entries, recorded: Entries) =>
  [...entries]
    .filter(([, entry]) => !isSettled(entry) && entry.basis !== notMetered)
    .map(([key, entry]) => ({
      key,
      run: entry.run,
      agent: entry.agent,
      basis: entry.basis,
      state: active(entry)
        ? "ACTIVE"
        : unresolved(entry)
          ? "BLOCKS_NEXT_RUN"
          : "COUNTED_ONLY",
      reservedMicroUsd: entry.reservedMicroUsd,
      inJournal: recorded.has(key),
    }));

// A cost that no project on this machine holds, such as a call made with other
// Squadron directories. It counts in the operator limit only.
export async function declareOutside(
  consent: Consent,
  name: string,
  costMicroUsd: number,
  { agent, confirm, execute, confirmation }: Data,
) {
  if (!Object.hasOwn(programs, agent)) return blocked("UNKNOWN_AGENT");
  if (confirm !== undefined && confirm !== name)
    return blocked("CONFIRM_DIFFERS", { run: name });
  const key = "outside:" + name;
  const examine = () => {
    const { limit } = consent.book();
    const held = Object.hasOwn(limit.runs, key) ? limit.runs[key] : undefined;
    const differs =
      held && (held.agent !== agent || held.microUsd !== costMicroUsd);
    const warning = differs ? "REPLACES_EARLIER_COST" : null;
    const view = {
      run: name,
      agent,
      costMicroUsd,
      previousMicroUsd: held?.microUsd ?? null,
      recordedIn: "OPERATOR_RECORD",
      ...(warning ? { warning } : {}),
    };
    const about = {
      agent: String(agent),
      ...(held ? { "agent now": String(held.agent) } : {}),
      work: "A cost that no project here holds. It counts in the operator limit only",
    };
    return { runs: limit.runs, held, view, about, warning } as const;
  };
  const open = () => {
    const { view, about, warning } = examine();
    return unconfirmed(costScreen(view, about, warning), confirmation);
  };
  const { view } = examine();
  if (execute !== true) return { version: 1, status: "PREVIEW", ...view };
  if (!confirmation) return open();
  const refused = await consent.exclusive(() => {
    const unseen = open();
    if (unseen) return unseen;
    const now = examine();
    const entry: Entry = {
      ...entryOf(
        { run: name, agent, reservedMicroUsd: costMicroUsd },
        "",
        null,
      ),
      origin: null,
      revision: (now.held?.revision ?? 0) + 1,
      basis: "DECLARED",
    };
    consent.setLimit({ runs: { ...now.runs, [key]: entry } });
    return null;
  });
  if (refused) return refused;
  return {
    ...{ version: 1, status: "RECORDED", costBasis: "DECLARED", ...view },
    ...typedInTerminal,
  };
}

// The operator limit covers every project. Without --budget or --calls it only
// shows the current state. Only a higher limit needs the typed code.
export async function limitSpending(consent: Consent, options: Data) {
  const state = () => {
    const book = consent.book();
    const { runs, ...spent } = totals(book.entries.values(), alive);
    return {
      limitMicroUsd: book.limitMicroUsd,
      limitBasis: book.limit.limitMicroUsd === null ? "DEFAULT" : "OPERATOR",
      remainingMicroUsd: Math.max(
        0,
        book.limitMicroUsd - spent.countedMicroUsd,
      ),
      knownRuns: runs,
      ...spent,
      notCounted,
      quotas: book.limit.quotas,
    };
  };
  const { agent, window, calls, budget, confirm } = options;
  const confirmation: Confirmation | undefined = options.confirmation;
  const save = async (
    change: () => Parameters<Consent["setLimit"]>[0],
    proposed: Data,
    open: () => Unconfirmed | null = () => null,
  ) => {
    if (options.execute !== true)
      return { version: 1, status: "PREVIEW", proposed, ...state() };
    const refused =
      (confirmation ? null : open()) ??
      (await consent.exclusive(() => {
        const unseen = open();
        if (!unseen) consent.setLimit(change());
        return unseen;
      }));
    return (
      refused ?? {
        ...{ version: 1, status: "RECORDED", ...state() },
        ...(confirmation ? typedInTerminal : {}),
      }
    );
  };
  if (calls !== undefined) {
    if (!Object.hasOwn(programs, agent)) return blocked("UNKNOWN_AGENT");
    if (!Object.hasOwn(windows, window)) return blocked("WINDOW_IS_5H_OR_7D");
    if (!/^[1-9]\d{0,5}$/.test(calls)) return blocked("CALLS_IS_A_NUMBER");
    const quota = { agent, window, calls: Number(calls) };
    return save(
      () => ({
        quotas: [
          ...consent
            .book()
            .limit.quotas.filter(
              (q) => q.agent !== agent || q.window !== window,
            ),
          quota,
        ],
      }),
      quota,
    );
  }
  if (budget === undefined)
    return { version: 1, status: "REPORTED", ...state() };
  const limitMicroUsd = amount(String(budget));
  if (limitMicroUsd === null) return blocked("STATE_LIMIT_IN_USD");
  if (confirm !== undefined && confirm !== budget)
    return blocked("CONFIRM_DIFFERS", { proposed: { limitMicroUsd } });
  // A code typed for one screen is compared with it, whatever the limit is now.
  const open = () => {
    const now = consent.book().limitMicroUsd;
    return confirmation || limitMicroUsd > now
      ? unconfirmed(limitScreen(now, limitMicroUsd), confirmation)
      : null;
  };
  return save(() => ({ limitMicroUsd }), { limitMicroUsd }, open);
}

// Reads the ledger. The totals are calculated here and stored nowhere.
export function usageReport(
  db: Journal,
  root: string,
  consent: Consent,
  mission: string | null,
) {
  const ledger = new RunLedger(db, root, consent);
  const spent = ledger.spending();
  const all = [...spent.entries];
  const of = (keep: (entry: Entry) => boolean) =>
    all.filter(([, entry]) => keep(entry)).map(([, entry]) => entry);
  const missions = [
    ...new Set(all.map(([, e]) => e.mission).filter((m) => m !== null)),
  ].sort();
  const inScope = (value: unknown) => mission === null || value === mission;
  const chosen = all.filter(([, entry]) => inScope(entry.mission));
  return {
    version: 1,
    status: "REPORTED",
    scope: mission === null ? "PROJECT" : "MISSION",
    mission,
    history: consent.historyKept(db) ? "CURRENT" : "JOURNAL_HISTORY_CHANGED",
    cost: totals(
      chosen.map(([, entry]) => entry),
      alive,
    ),
    // Known to the private record only. Already part of the cost above.
    notInJournalMicroUsd:
      mission === null ? spent.notInJournalMicroUsd : undefined,
    missions:
      mission === null
        ? missions.map((name) => ({
            mission: name,
            ...totals(
              of((e) => e.mission === name),
              alive,
            ),
          }))
        : undefined,
    withoutMission:
      mission === null
        ? totals(
            of((e) => e.mission === null),
            alive,
          )
        : undefined,
    openCosts: openCosts(new Map(chosen), spent.recorded),
    // Counted from the journal. A run that it lost has no token record here.
    tokenUse: tokensOf(
      ledger.specs().filter((spec) => inScope(spec.mission ?? null)),
    ),
    operator: {
      limitMicroUsd: spent.operatorLimitMicroUsd,
      committedMicroUsd: spent.operatorCommittedMicroUsd,
      remainingMicroUsd: Math.max(
        0,
        spent.operatorLimitMicroUsd - spent.operatorCommittedMicroUsd,
      ),
      notCounted,
    },
    // Calls of every known project, because the account is shared.
    quota: quotas(spent.everywhere.values(), spent.quotas, Date.now()),
    quotaUndatedRuns: undated(spent.everywhere.values()),
  };
}
