import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Data } from "../../domain/record.js";
import type { Change, Journal } from "../../storage/journal.js";
import type { Consent } from "./consent.js";
import { started } from "./sandbox.js";

const records = "operations/agent-runs/";
interface Spending {
  committedMicroUsd: number;
  // Part of the total that the operator record knows and the journal does not.
  notInJournalMicroUsd: number;
  unresolved: string[];
  runs: Map<string, number>;
}
const keyOf = (spec: Data) => String(spec.ledgerKey ?? "run:" + spec.run);

export const active = (spec: Data | undefined) =>
  spec?.status === "RESERVED" &&
  !!spec.runner?.start &&
  started(spec.runner.pid) === spec.runner.start;

// Run costs in the journal, kept in step with the operator record.
export class RunLedger {
  constructor(
    private readonly db: Journal,
    private readonly consent: Consent,
  ) {}
  find(run: string): Data | undefined {
    return this.db.records.get(records + run + ".yaml")?.spec;
  }
  // A call without a measured or declared cost keeps its reservation and blocks
  // the next one. An unreadable record is treated the same way.
  spending(): Spending {
    const known = this.consent.known(this.db);
    let recorded = 0;
    const unresolved: string[] = [];
    const runs = new Map(known);
    for (const [path, { spec }] of this.db.records) {
      if (!path.startsWith(records)) continue;
      const settled =
        ["MEASURED", "DECLARED", "NOT_STARTED"].includes(spec.costBasis) &&
        Number.isSafeInteger(spec.costMicroUsd) &&
        spec.costMicroUsd >= 0;
      if (!settled) unresolved.push(String(spec.run));
      const cost = Number(settled ? spec.costMicroUsd : spec.reservedMicroUsd);
      recorded += cost;
      runs.set(keyOf(spec), Math.max(cost, known.get(keyOf(spec)) ?? 0));
    }
    const committedMicroUsd = [...runs.values()].reduce((a, b) => a + b, 0);
    return {
      committedMicroUsd,
      notInJournalMicroUsd: committedMicroUsd - recorded,
      unresolved,
      runs,
    };
  }
  reserve(run: string, build: () => { before: Change; spec: Data }) {
    return this.#record("AGENT_RUN_RESERVED", () => {
      const { before, spec } = build();
      return { before, spec: { ...spec, run, ledgerKey: randomUUID() } };
    });
  }
  update(run: string, action: string, build: () => Data) {
    return this.#record(action, () => {
      const change = build();
      return { spec: { ...this.find(run)!, ...change } };
    });
  }
  // The lease keeps a run from reserving while the known runs are merged.
  approve(optInDigest: string) {
    return this.#leased(() =>
      this.consent.grant(this.db, optInDigest, this.spending().runs),
    );
  }
  // Every change of a run cost passes here, so the operator record follows it.
  #record(action: string, build: () => { before?: Change; spec: Data }) {
    return this.#leased((lease) => {
      const { before, spec } = build();
      const mark = randomUUID();
      const change = this.db.change(
        records + spec.run + ".yaml",
        "ToolResult",
        "agent-run-" + spec.run,
        { ...spec, ledgerMark: mark },
        action,
      );
      const microUsd = Number(spec.costMicroUsd ?? spec.reservedMicroUsd);
      this.consent.around(this.db, { key: keyOf(spec), mark, microUsd }, () =>
        this.db.commit(before ? [before, change] : [change], lease),
      );
    });
  }
  // Other local commands may hold the writer briefly.
  async #leased(work: (lease: ReturnType<Journal["lease"]>) => void) {
    for (let attempt = 0; ; attempt++) {
      let lease;
      try {
        lease = this.db.lease(randomUUID(), 5000);
      } catch (error) {
        if (attempt >= 60) throw error;
        await wait(500);
        continue;
      }
      try {
        this.db.refreshIfStale();
        return work(lease);
      } finally {
        this.db.release(lease);
      }
    }
  }
}
