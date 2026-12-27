import { type Entry } from "../domain/record.js";
export function gates(records: Entry[], events: readonly Entry[]) {
  const has = (kind: string) => records.some((r) => r.kind === kind);
  const gate = (name: string, status: string, reason: string) => ({
    name,
    status,
    reason,
  });
  const http = events.findLast(
    (e) =>
      e.spec.record.kind === "Evidence" &&
      e.spec.record.spec.method === "http-v1",
  )?.spec.record;
  return {
    status: "BLOCKED",
    companion: records
      .filter(
        (r) =>
          r.kind === "Gate" &&
          ["extension-gates", "governance-gates"].includes(r.metadata.id),
      )
      .map((r) => r.spec),
    gates: [
      gate(
        "scope",
        has("Spec") ? "BLOCKED" : "NOT_EXECUTED",
        "Requires approved SPEC",
      ),
      gate(
        "discovery",
        has("Discovery") ? "BLOCKED" : "NOT_EXECUTED",
        "Requires reviewed baseline",
      ),
      gate("design", "BLOCKED", "No trusted architecture approval"),
      gate(
        "implementation",
        records.some(
          (r) => r.kind === "Evidence" && r.spec.method === "local-build",
        )
          ? "BLOCKED"
          : "NOT_EXECUTED",
        "Build observations need independent review of the exact revision",
      ),
      gate("independent review", "BLOCKED", "No G3 attestations"),
      gate(
        "HTTP",
        http?.spec.status === "VIOLATED" ? "FAILED" : "BLOCKED",
        http
          ? http.metadata.id +
              " " +
              http.spec.status +
              "; target build identity unverified"
          : "No evidence",
      ),
      gate("acceptance", "BLOCKED", "Independent verifier required"),
      gate("publication", "BLOCKED", "Requires explicit release decision"),
    ],
  };
}
