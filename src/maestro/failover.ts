import { leakedLogin, type Hold } from "../domain/execution.js";
import type { Data } from "../domain/record.js";

// Decides what follows one leg of an agent task. Pure: the caller gives the
// recorded result, so a crash and a normal return decide the same. Everything
// that is not recognized holds the task for the operator.

export interface Choices {
  // The list of the task, in the order of the operator.
  providers: string[];
  // Providers of the project opt-in, while the operator consent is current.
  consented: string[];
  // Providers that lost quota or service in this session. See `exhausted`.
  exhausted: string[];
}
export type Next = { reason: string } & (
  | { decision: "SWITCH" | "REPEAT"; provider: string }
  | { decision: "HOLD"; hold: Hold }
  // No other agent of the mission may start.
  | { decision: "STOP" }
);

const switchable = ["QUOTA", "UNAVAILABLE", "AUTH"];
// Refusals about one provider only. They come before any reservation.
const missing = [
  "PROGRAM_NOT_FOUND",
  "PROGRAM_OPTIONS_MISSING",
  "LOGIN_MISSING_OR_EXPIRING",
];

const hold = (reason: string, why: Hold = "DECIDE"): Next => ({
  decision: "HOLD",
  reason,
  hold: why,
});
const stop = (reason: string): Next => ({ decision: "STOP", reason });

// Takes the recorded runs of the current mission session.
export const exhausted = (runs: Data[]): string[] => [
  ...new Set(
    runs
      .filter(({ failure }) => ["QUOTA", "UNAVAILABLE"].includes(failure))
      .map(({ agent }) => String(agent)),
  ),
];

// A new attempt starts here. Without consent the first open provider is
// returned, so that its admission states the exact refusal.
export function firstProvider({ providers, consented, exhausted }: Choices) {
  const open = providers.filter((name) => !exhausted.includes(name));
  return open.find((name) => consented.includes(name)) ?? open[0] ?? null;
}

// Only moves forward in the list, so no provider gets a second turn.
function change(reason: string, provider: string, choices: Choices): Next {
  const { providers, consented, exhausted } = choices;
  const position = providers.indexOf(provider);
  if (position < 0) return hold("PROVIDER_NOT_LISTED");
  const next = providers.find(
    (name, i) =>
      i > position &&
      providers.indexOf(name) === i &&
      consented.includes(name) &&
      !exhausted.includes(name),
  );
  return next === undefined
    ? hold("NO_PROVIDER_LEFT")
    : { decision: "SWITCH", reason, provider: next };
}

// After a refusal that came before the reservation. A ceiling is not a reason
// to try another provider.
export function afterRefusal(
  refusal: string,
  provider: string,
  choices: Choices,
): Next {
  if (["POLICY_DENY", "LOGIN_LEAKED"].includes(refusal)) return stop(refusal);
  if (refusal === "UNRESOLVED_COST") return hold(refusal, "SETTLE_COST");
  return missing.includes(refusal)
    ? change(refusal, provider, choices)
    : hold(refusal);
}

// After a run. `run` is its flat record, with the observations of the adapter.
export function following(
  run: Data,
  provider: string,
  choices: Choices,
  attemptsLeft: boolean,
): Next {
  const { status, costBasis, costMicroUsd, failure } = run;
  const reason = String(run.reason ?? "UNKNOWN");
  if (leakedLogin(run)) return stop("LOGIN_LEAKED");
  if (status === "REVIEW_REQUIRED") return hold(reason, "REVIEW");
  if (
    !["MEASURED", "DECLARED", "NOT_STARTED"].includes(costBasis) ||
    !Number.isSafeInteger(costMicroUsd) ||
    costMicroUsd < 0
  )
    return hold(reason, "SETTLE_COST");
  if (status !== "FAILED" || run.diffDigest) return hold(reason);
  // Nothing ran and nothing was charged. The provider is not the cause.
  const unstarted =
    costBasis === "NOT_STARTED" &&
    reason === "NOT_STARTED" &&
    costMicroUsd === 0;
  // A declared cost belongs to a run that the operator already looks at.
  const unserved =
    costBasis === "MEASURED" &&
    reason === "PROGRAM_REPORTED_FAILURE" &&
    switchable.includes(failure) &&
    run.processTree === "TERMINATED" &&
    run.credentialScan === "COMPLETE" &&
    run.filesChanged === 0;
  if (!unstarted && !unserved) return hold(reason);
  if (!attemptsLeft) return hold("ATTEMPTS_EXHAUSTED");
  return unserved
    ? change(failure, provider, choices)
    : { decision: "REPEAT", reason, provider };
}
