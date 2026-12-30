import type { Data } from "../../domain/record.js";
import { check } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { amount } from "./authorization.js";
import type { Consent } from "./consent.js";
import { active, alive, RunLedger, unresolved } from "./ledger.js";
import { programs } from "./programs.js";
import {
  entryOf,
  isSettled,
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
  AMBIGUOUS_RUN: "Repeat with --id KEY",
  CONFIRM_UNRECORDED_COST: "Repeat with --confirm and the same --id",
  CONFIRM_CORRECTION: "Repeat with --confirm and the same --id",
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
    .filter(([, entry]) => !isSettled(entry))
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
  { agent, confirm, execute }: Data,
) {
  if (!Object.hasOwn(programs, agent)) return blocked("UNKNOWN_AGENT");
  const key = "outside:" + name;
  const examine = () => {
    const { limit } = consent.book();
    const held = Object.hasOwn(limit.runs, key) ? limit.runs[key] : undefined;
    return {
      runs: limit.runs,
      held,
      reason:
        held &&
        (held.agent !== agent || held.microUsd !== costMicroUsd) &&
        confirm !== name
          ? "CONFIRM_CORRECTION"
          : null,
    };
  };
  const { held, reason } = examine();
  const view = {
    run: name,
    agent,
    costMicroUsd,
    previousMicroUsd: held?.microUsd ?? null,
    recordedIn: "OPERATOR_RECORD",
  };
  if (reason) return blocked(reason, view);
  if (execute !== true) return { version: 1, status: "PREVIEW", ...view };
  await consent.exclusive(() => {
    const now = examine();
    check(!now.reason, "Declared cost changed. Review again");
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
  });
  return { version: 1, status: "RECORDED", costBasis: "DECLARED", ...view };
}

// The operator limit covers every project. Without --budget or --calls it only
// shows the current state.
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
      quotas: book.limit.quotas,
    };
  };
  const { agent, window, calls, budget, confirm } = options;
  const save = async (
    change: () => Parameters<Consent["setLimit"]>[0],
    proposed: Data,
  ) => {
    if (options.execute !== true)
      return { version: 1, status: "PREVIEW", proposed, ...state() };
    await consent.exclusive(() => consent.setLimit(change()));
    return { version: 1, status: "RECORDED", ...state() };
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
  const raises = () => limitMicroUsd > consent.book().limitMicroUsd;
  if (raises() && confirm !== budget)
    return blocked("CONFIRM_HIGHER_LIMIT", {
      next: "Repeat with --confirm " + budget,
      proposed: { limitMicroUsd },
      ...state(),
    });
  return save(
    () => {
      check(!raises() || confirm === budget, "Limit changed. Review again");
      return { limitMicroUsd };
    },
    { limitMicroUsd },
  );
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
    },
    // Calls of every known project, because the account is shared.
    quota: quotas(spent.everywhere.values(), spent.quotas, Date.now()),
    quotaUndatedRuns: undated(spent.everywhere.values()),
  };
}
