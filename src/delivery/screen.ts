import type { Screen } from "../domain/confirmation.js";
import type { DeliveryPreview } from "./index.js";

// What the operator has to see before one commit. The commit identifier covers
// its tree, parent, message, author and dates.
export function deliveryScreen(view: DeliveryPreview): Screen {
  const { reverts, checks, notices, missionsLeftBehind } = view;
  const lines = (title: string, rows: string[]) =>
    rows.length ? [{ title, text: rows.join("\n") }] : [];
  return {
    command: "delivery commit",
    subject: view.commit,
    answer: "commit",
    facts: {
      delivery: view.id,
      mission: view.mission,
      commit: view.commit,
      parent: view.base,
      author: view.author,
      ...(reverts
        ? {
            "takes back": `delivery ${reverts.delivery}, commit ${reverts.commit}`,
          }
        : {
            "accepted runs": view.runs
              .map((r) => r.run + " " + r.diffDigest)
              .join(", "),
          }),
      "checks ran on":
        "The parent plus this change, without your uncommitted files",
      dependencies: "Not compared with the lockfile",
      limits: view.limits,
      review: "Reviewed by you, checked by commands. No independent acceptance",
      effect: "Puts this commit in your current branch. It is not pushed",
    },
    texts: [
      { title: "Message", text: view.message },
      ...lines(
        "Checks",
        checks.map(
          (c) => `${c.id} ${c.status}, exit ${c.exit}, ${c.elapsedMs} ms`,
        ),
      ),
      ...lines(
        "Changed tests and settings make a passed check say less",
        notices.map((n) => `${n.kind} ${n.path}`),
      ),
      ...lines(
        "These missions cannot continue after the commit",
        missionsLeftBehind,
      ),
      { title: "The whole diff", text: view.diff },
    ],
  };
}
