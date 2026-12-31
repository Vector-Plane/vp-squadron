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

// The commit comes from Git. The digests stay those of the whole summary, so
// that the page still sees a change.
function withoutGit(result: ReturnType<SummaryReader>) {
  const { summary } = result;
  if (!summary) return result;
  const hidden = ["commit", "base"];
  return {
    ...result,
    summary: {
      ...summary,
      mission: { ...summary.mission, revision: null },
      lines: summary.lines.map((line) => ({
        ...line,
        facts: Object.fromEntries(
          Object.entries(line.facts).map(([name, value]) => [
            name,
            hidden.includes(name) ? null : value,
          ]),
        ),
      })),
    },
  };
}

// Answers for one page at a time. Only the last extraction is kept, in memory,
// and every answer needs the permission again.
export class SummaryRoute {
  private last?: { key: string; result: ReturnType<SummaryReader> };
  constructor(
    private readonly db: Journal,
    private readonly read: SummaryReader,
  ) {}
  answer({ mission, size }: Address): { status: number; body: Data } {
    const { db } = this;
    const { decision, policyHash } = decide(db, "mission.inspect", mission, {
      mission,
    });
    if (decision !== "ALLOW")
      return { status: 403, body: { error: "Restricted by policy" } };
    if (
      !db.records.has("missions/" + mission + "/mission.yaml") &&
      !requestOf(db.records, mission)
    )
      return { status: 404, body: { error: "Unknown mission" } };
    const head = db.events.at(-1)?.spec.digest;
    // The policy also decides which linked missions are named.
    const key = [mission, size, head, policyHash].join(" ");
    if (this.last?.key !== key)
      this.last = { key, result: this.read(mission, size) };
    const { result } = this.last;
    const git = decide(db, "git.read", "repository").decision === "ALLOW";
    return { status: 200, body: git ? result : withoutGit(result) };
  }
}
