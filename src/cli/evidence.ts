import { enforce } from "../governance/index.js";
import { verifyCenter } from "../evidence/center.js";
import { verifyFoundry } from "../evidence/foundry.js";
import { trace } from "../specs/index.js";
import { verify } from "../evidence/index.js";
import { check, id, safe, digest } from "../policies/files.js";
import type { JournalWriter } from "../domain/journal.js";
import type { Entry } from "../domain/record.js";

export function verifyRun(
  db: JournalWriter,
  records: Entry[],
  sibling: string,
  runId: string,
  contract?: string,
) {
  enforce(db, "harness.read", "evidence");
  enforce(db, "conformance.read", "evidence");
  const run = id(runId),
    directory = safe(sibling, "evidence/" + run);
  check(
    !contract || contract === "foundry" || contract === "center",
    "Unknown contract",
  );
  const result =
    contract === "center"
      ? verifyCenter(directory)
      : contract === "foundry"
        ? verifyFoundry(
            directory,
            db.records.get("architecture/scaffold-manifest.yaml")?.spec,
          )
        : verify(directory);
  const path = "quality/evidence/" + run + ".yaml";
  const previous = db.records.get(path);
  const payload = {
    ...result,
    method: result.rules,
    run,
    digest: "sha256" in result ? result.sha256 : digest(JSON.stringify(result)),
    environment: "loopback",
    provenance: "UNATTESTED",
    scenarioIds:
      contract === "center"
        ? ["center"]
        : contract === "foundry"
          ? ["foundry-http-v1"]
          : "scenario" in result && result.scenario === "all"
            ? ["control", "session"]
            : (previous?.spec.scenarioIds ?? []),
    evaluationProject: records.find((r) => r.kind === "Manifest")!.spec.project,
  };
  if (!previous || JSON.stringify(previous.spec) !== JSON.stringify(payload)) {
    const change = db.change(
      path,
      "Evidence",
      "http-" + run,
      payload,
      "GATE_EVALUATED",
    );
    trace([...records.filter((r) => r !== previous), change.record]);
    db.commit([change]);
  }
  return result;
}
