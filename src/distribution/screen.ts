import type { Screen } from "../domain/confirmation.js";
import type { Data } from "../domain/record.js";
import type { Release } from "./archive.js";

const named = (r: Release | null) =>
  r ? r.version + ", SHA-256 " + r.sha256 : "No managed release";

// Free space stays out, because it changes on its own while the owner reads.
export function distributionScreen(plan: Data, folder: string): Screen {
  const { command, prior, target, preflight } = plan;
  const list = (title: string, lines: string[]) =>
    lines.length ? [{ title, text: lines.join("\n") }] : [];
  const { status, next = [], ...groups } = preflight?.backups ?? {};
  return {
    command,
    subject: plan.planId,
    answer: command,
    facts: {
      installation: folder,
      from: named(prior),
      to: named(target),
      plan: plan.planId,
      signature: "Not verified. Compare the SHA-256 with your own source",
      ...(plan.resume
        ? { continues: "An interrupted switch with this same plan" }
        : {}),
      ...(preflight ? { "existing backups": status } : {}),
      node: plan.node,
    },
    texts: [
      ...list("What changes", plan.effects),
      ...list("What stays", plan.retained),
      ...(preflight
        ? [
            ...list("Checked for active work", [
              preflight.scope,
              ...preflight.projects,
            ]),
            ...list(
              "Work in the queue of a replaced journal",
              preflight.orphanedQueues.map((q: Data) => JSON.stringify(q)),
            ),
            ...Object.entries<string[]>(groups).flatMap(([group, names]) =>
              list("Backups, " + group, names),
            ),
            ...list("About the backups", next),
          ]
        : []),
    ],
  };
}
