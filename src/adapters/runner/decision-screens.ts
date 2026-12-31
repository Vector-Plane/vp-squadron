import type { Screen } from "../../domain/confirmation.js";
import { described, notCounted } from "../../domain/chat.js";
import type { Data } from "../../domain/record.js";
import { digest } from "../../policies/files.js";
import type { OptIn } from "./opt-in.js";
import { usd } from "./usage.js";

// What the operator has to see before a decision about agents and their cost.
// Totals of other projects are left out, because they can change meanwhile.
const dollars = (micro: number) => "US$ " + usd(micro);
const json = (value: unknown) => JSON.stringify(value, null, 2);

export const costWarnings = {
  COST_ABOVE_RESERVATION: "This is more than the amount reserved for the call",
  UNRECORDED_COST:
    "An earlier build did not keep whether the recorded cost was measured",
  REPLACES_EARLIER_COST: "This replaces a different cost declared earlier",
} as const;
export type CostWarning = keyof typeof costWarnings;

// Everything that a person gives up by allowing an editor chat.
const chatFacts = ({ clients, maxMinutes }: NonNullable<OptIn["chat"]>) => ({
  "editor chats": described(clients)
    .map(({ name, by }) => `${name} from ${by}`)
    .join("; "),
  "they receive":
    "The task and the files offered to it. The company of the chat and the one of the model chosen there can receive them",
  "not enforced":
    "A chat runs with your own rights and can read or change anything that you can. Squadron only checks the files that come back",
  "cost of the chats": "Not measured and not limited. " + notCounted,
  "time for a chat": `${maxMinutes} minutes to return its work`,
});

export function consentScreen(
  root: string,
  limits: OptIn,
  now: {
    consent: string;
    next?: string;
    committedMicroUsd: number;
    openCosts: {
      key: string;
      run: string | null;
      agent: string | null;
      reservedMicroUsd: number;
    }[];
    protectNotInCommit: string[];
  },
): Screen {
  const { digest: subject, ...stated } = limits;
  const { openCosts, protectNotInCommit: absent } = now;
  return {
    command: "agents allow",
    subject,
    answer: "allow",
    facts: {
      project: root,
      "limits digest": subject,
      "consent now": now.consent,
      ...(now.next ? { "do this first": now.next } : {}),
      "at most": `${dollars(limits.totalMicroUsd)} in this project, ${dollars(limits.perCallMicroUsd)} for each call`,
      "counted so far": dollars(now.committedMicroUsd),
      ...(absent.length
        ? { "protected but not in the commit": absent.join(", ") }
        : {}),
      ...(limits.chat ? chatFacts(limits.chat) : {}),
      effect:
        "Agents can then be called within these limits, with the account that is signed in here. The provider receives the files offered to them",
    },
    texts: [
      { title: "All limits of this project", text: json(stated) },
      ...(openCosts.length
        ? [
            {
              title: "Costs that are not final",
              text: openCosts
                .map(
                  (c) =>
                    `${c.run ?? "unnamed run"}, key ${c.key}, ${c.agent ?? "unknown agent"}, reserved ${dollars(c.reservedMicroUsd)}`,
                )
                .join("\n"),
            },
          ]
        : []),
    ],
  };
}

export const limitScreen = (now: number, proposed: number): Screen => ({
  command: "agents limit",
  subject: digest(JSON.stringify(["agents limit", now, proposed])),
  answer: dollars(proposed),
  facts: {
    "limit now": dollars(now),
    "new limit": dollars(proposed),
    "applies to":
      "All projects that use this Squadron configuration, together. " +
      notCounted,
    effect: "Raises the limit. The limits of each project stay",
  },
  texts: [],
});

// `view` is the preview of the command. `about` says which cost it is.
export function costScreen(
  view: Data & { costMicroUsd: number; previousMicroUsd: number | null },
  about: Record<string, string>,
  warning: CostWarning | null,
): Screen {
  const { run, costMicroUsd, previousMicroUsd, recordedIn } = view;
  return {
    command: "agents settle",
    subject: digest(JSON.stringify([view, about])),
    answer: dollars(costMicroUsd),
    facts: {
      run,
      ...about,
      "cost now":
        previousMicroUsd === null ? "open" : dollars(previousMicroUsd),
      "new cost": dollars(costMicroUsd),
      ...(warning ? { warning: costWarnings[warning] } : {}),
      "recorded in":
        recordedIn === "JOURNAL"
          ? "This project"
          : "The private record of the operator only",
      effect:
        "Records the cost that you read at the provider. No call is repeated. An open cost stops blocking the next call",
    },
    texts: [],
  };
}
