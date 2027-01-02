import { requestOf } from "../assurance/history.js";
import type { MissionSummary } from "../domain/distillation.js";
import type { Data } from "../domain/record.js";
import { decide } from "../governance/index.js";
import type { Journal } from "../storage/journal.js";

// `mission summary` of this journal in at most this many bytes. The command that
// starts the service passes it, so nothing here depends on the extraction.
export type SummaryReader = (
  mission: string,
  size: "usual" | "most",
) => { summary?: MissionSummary } & Data;

// Only these two forms. The name is the one that the journal accepts.
const form =
  /^\/api\/summary\?mission=([A-Za-z0-9][A-Za-z0-9_.-]{0,79})(&size=max)?$/;
export const summaryAddress = (url: string) => {
  const [, mission, most] = form.exec(url) ?? [];
  return mission
    ? { mission, size: most ? ("most" as const) : ("usual" as const) }
    : null;
};
type Address = NonNullable<ReturnType<typeof summaryAddress>>;

// Answers for one page at a time. Only the last extraction is kept, in memory,
// and every answer needs the permission again.
export class SummaryRoute {
  private last?: { key: string; result: ReturnType<SummaryReader> };
  constructor(
    private readonly db: Journal,
    private readonly read: SummaryReader,
  ) {}
  answer(
    { mission, size }: Address,
    binding: { policyHash: string; project: string },
  ): { status: number; body: Data } {
    const { db } = this;
    // Use a fresh view even when the caller groups other policy reads.
    const access = () =>
      decide(
        { root: db.root, records: db.records },
        "mission.inspect",
        mission,
        {
          mission,
        },
      );
    const { decision, policyHash, project } = access();
    if (
      decision !== "ALLOW" ||
      binding.project !== project ||
      binding.policyHash !== policyHash
    )
      return { status: 403, body: { error: "Restricted by policy" } };
    if (
      !db.records.has("missions/" + mission + "/mission.yaml") &&
      !requestOf(db.records, mission)
    )
      return { status: 404, body: { error: "Unknown mission" } };
    const head = db.events.at(-1)?.spec.digest;
    // The policy also decides which linked missions and commits are shown.
    const key = [mission, size, head, project, policyHash].join(" ");
    const result =
      this.last?.key === key ? this.last.result : this.read(mission, size);
    const current = access();
    if (
      current.decision !== "ALLOW" ||
      current.project !== project ||
      current.policyHash !== policyHash
    ) {
      this.last = undefined;
      return { status: 403, body: { error: "Restricted by policy" } };
    }
    db.current();
    if (db.events.at(-1)?.spec.digest !== head)
      return { status: 409, body: { error: "Refresh the mission summary" } };
    this.last = { key, result };
    return { status: 200, body: result };
  }
}
