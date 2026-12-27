import { enforce } from "../governance/index.js";
import { gates } from "../quality/index.js";
import type { Entry } from "../domain/record.js";
import type { MissionJournal } from "../domain/journal.js";

export function report(
  db: Pick<MissionJournal, "seq" | "events" | "records" | "root">,
  records: Entry[],
  unverified: string[],
  technical: boolean,
) {
  const by = (kind: string) => records.filter((r) => r.kind === kind);
  enforce(db, "mission.inspect", "journal");
  enforce(db, "conformance.read", "quality");
  const review = gates(records, db.events);
  const progress = by("Mission").map((m) => ({
    id: m.metadata.id,
    state: m.spec.state,
  }));
  const coverage = by("Evidence").map((e) => ({
    run: e.spec.run,
    status: e.spec.status,
    observations: e.spec.observations,
  }));
  const report = {
    decision: review.status,
    progress,
    coverage,
    unverified,
  };
  return technical
    ? {
        ...report,
        gates: review.gates,
        evidence: by("Evidence"),
        findings: by("Finding"),
        latest: by("Checkpoint").at(-1),
        sequence: db.seq,
      }
    : report;
}
