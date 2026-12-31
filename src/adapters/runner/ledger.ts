import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { agents } from "../../agents/index.js";
import { isGuided } from "../../domain/chat.js";
import { leakedLogin } from "../../domain/execution.js";
import type { Data } from "../../domain/record.js";
import { check } from "../../policies/files.js";
import type { Change, Journal } from "../../storage/journal.js";
import { genesis, unnamed, type Consent } from "./consent.js";
import { started } from "./sandbox.js";
import {
  entryOf,
  isActive,
  isUnresolved,
  newer,
  notMetered,
  runRecords as records,
  sum,
  type Entries,
  type Entry,
} from "./usage.js";

type Lease = ReturnType<Journal["lease"]>;

export const alive = ({ owner }: Entry) =>
  !!owner && started(owner.pid) === owner.start;
export const active = (entry: Entry) => isActive(entry, alive);
export const unresolved = (entry: Entry) => isUnresolved(entry, alive);

const taskClasses = ["fix", "feature", "refactor", "docs", "investigation"];
const efforts = ["LOW", "MEDIUM", "HIGH", "XHIGH", "MAX"];
// What the later results view groups by. Absent stays null, never a guess.
export function labels(options: Data) {
  const { taskClass = null, role = null, effort = null } = options;
  check(
    taskClass === null || taskClasses.includes(taskClass),
    "Unknown task class",
  );
  check(
    role === null || agents().some((profile) => profile.role === role),
    "Unknown role",
  );
  check(effort === null || efforts.includes(effort), "Unknown effort");
  // The program is not told the effort and gives no proof of one.
  return { taskClass, role, effort, effortApplied: "UNKNOWN" };
}

// How long to wait for the journal writer, and what to say about it.
interface Patience {
  ms: number;
  notify?: (text: string) => void;
  notice?: string;
  advice?: string;
}
// Other local commands may hold the writer briefly. A mission keeps it until it
// ends or is paused.
const briefly: Patience = { ms: 30_000 };
const missionMs = 30 * 60_000;

// For a result that cannot be recorded yet.
function delayed(run: string, result: Data) {
  const { status, reason, costMicroUsd } = result;
  const cost = Number.isSafeInteger(costMicroUsd)
    ? (costMicroUsd / 1e6).toFixed(6)
    : null;
  const ended = [
    `Agent run ${run} ended as ${status}, ${reason}.`,
    cost === null ? "Its cost is unknown." : `Its cost was US$ ${cost}.`,
    ...(leakedLogin(result)
      ? [
          "The login was exposed. Replace it at its provider before agents allow.",
        ]
      : []),
  ].join(" ");
  return {
    notice:
      ended +
      " Another command keeps the journal. Waiting up to 30 minutes to record the result. Leave this command running.",
    advice:
      ended +
      " Another command kept the journal, so the result was not recorded. The program is not running. " +
      (cost === null ? "Read its cost at the provider. " : "") +
      `When the other command has ended, use agents settle --id ${run} --budget ${cost ?? "USD"} --execute`,
  };
}

// Run costs in the journal, kept in step with the operator record.
export class RunLedger {
  constructor(
    private readonly db: Journal,
    private readonly root: string,
    private readonly consent: Consent,
  ) {}
  find(run: string): Data | undefined {
    return this.db.records.get(records + run + ".yaml")?.spec;
  }
  #keyOf(spec: Data) {
    return String(
      spec.ledgerKey ?? unnamed(genesis(this.db), String(spec.run)),
    );
  }
  // Journal values, without what the operator record knows better.
  recorded(): Entries {
    const first = new Map<string, string>();
    for (const { spec } of this.db.events)
      if (spec.path.startsWith(records) && !first.has(spec.path))
        first.set(spec.path, spec.record.metadata.createdAt);
    return new Map(
      this.specs().map((spec) => [
        this.#keyOf(spec),
        entryOf(
          spec,
          genesis(this.db),
          first.get(records + spec.run + ".yaml") ?? null,
        ),
      ]),
    );
  }
  specs(): Data[] {
    return [...this.db.records]
      .filter(([path]) => path.startsWith(records))
      .map(([, record]) => record.spec);
  }
  // The project total counts every run of this project once, whether the
  // journal, the operator record or both know it. The operator total adds the
  // other projects and the costs declared outside of them.
  spending() {
    const book = this.consent.book();
    const recorded = this.recorded();
    const entries = book.project(this.root, genesis(this.db));
    for (const [key, entry] of recorded)
      // Only the journal knows the work of an editor chat. An earlier build can
      // have left its own reading of it in the private record.
      entries.set(
        key,
        entry.basis === notMetered
          ? entry
          : newer(book.entries.get(key), entry),
      );
    const everywhere = new Map([...book.entries, ...entries]);
    let notInJournalMicroUsd = 0;
    for (const [key, { microUsd }] of entries)
      notInJournalMicroUsd += Math.max(
        0,
        microUsd - (recorded.get(key)?.microUsd ?? 0),
      );
    const open = [...entries].filter(([, entry]) => unresolved(entry));
    return {
      entries,
      recorded,
      everywhere,
      quotas: book.limit.quotas,
      committedMicroUsd: sum(entries.values()),
      notInJournalMicroUsd,
      unresolved: open.map(([key, entry]) => entry.run ?? key),
      operatorLimitMicroUsd: book.limitMicroUsd,
      operatorCommittedMicroUsd: sum(everywhere.values()),
      // A program that cannot stop itself needs the account for itself.
      uncappedOpen: [...everywhere.values()].some(
        (e) => !e.capped && (active(e) || unresolved(e)),
      ),
      inFlight: [...everywhere.values()].filter(active).length,
    };
  }
  // By run ID or by key. The journal comes first. A lost run can share its ID.
  matching(name: string) {
    const { entries, recorded } = this.spending();
    const found = [...entries]
      .filter(([key, entry]) => key === name || entry.run === name)
      .map(([key, entry]) => ({ key, entry, lost: !recorded.has(key) }));
    const kept = found.filter(({ key, lost }) => !lost || key === name);
    return kept.length ? kept : found;
  }
  // A caller that already holds the writer lease passes it. `build` runs under
  // the lease and the operator lock, so its checks stay true for the commit.
  reserve(
    run: string,
    build: () => { with: Change[]; spec: Data },
    lease?: Lease,
  ) {
    return this.#record(
      "AGENT_RUN_RESERVED",
      () => {
        const built = build();
        const reservedAt = new Date().toISOString();
        return {
          with: built.with,
          spec: { ...built.spec, run, reservedAt, ledgerKey: randomUUID() },
        };
      },
      lease,
    );
  }
  // Records the result of a call, which may already have been paid. Outside a
  // mission it waits for one that is running in the same project.
  async conclude(
    run: string,
    result: Data,
    mission?: { lease: Lease; others: () => Change[] },
    notify?: (text: string) => void,
  ) {
    if (leakedLogin(result))
      try {
        // An exposed login ends the consent now, whatever happens to the record.
        await this.consent.exclusive(() => this.consent.revoke());
      } catch {
        // The record below ends it too, and reports what is wrong.
      }
    return this.update(
      run,
      "AGENT_RUN_" + result.status,
      () => ({ ...result, automaticRetry: false }),
      mission?.lease,
      mission?.others,
      { ms: missionMs, notify, ...delayed(run, result) },
    );
  }
  update(
    run: string,
    action: string,
    build: () => Data,
    lease?: Lease,
    others: () => Change[] = () => [],
    patience = briefly,
  ) {
    return this.#record(
      action,
      () => {
        const change = build();
        const spec = this.find(run);
        check(spec, "The journal lost agent run " + run + ". Review its cost");
        return { with: others(), spec: { ...spec, ...change } };
      },
      lease,
      patience,
    );
  }
  // The lease keeps a run from reserving while the known runs are merged. Any
  // refusal is returned, and then nothing was recorded.
  approve<T>(optInDigest: string, refusal: () => T | null) {
    return this.#leased(() => {
      const refused = refusal();
      if (refused === null)
        this.consent.grant(this.db, optInDigest, this.spending().entries);
      return refused;
    });
  }
  // Declares the cost of a run that only the operator record still holds.
  declareLost(key: string, microUsd: number, recheck: () => void) {
    return this.#leased(() => {
      recheck();
      const { entries } = this.spending();
      const entry = entries.get(key)!;
      this.consent.amend(this.db, entries, key, {
        ...entry,
        revision: entry.revision + 1,
        basis: "DECLARED",
        microUsd,
      });
    });
  }
  // Every change of a run cost passes here, so the operator record follows it.
  #record(
    action: string,
    build: () => { with: Change[]; spec: Data },
    held?: Lease,
    patience = briefly,
  ) {
    return this.#leased(
      (lease) => {
        const built = build();
        if (isGuided(built.spec)) return this.#guided(action, built, lease);
        const { entries } = this.spending();
        const key = this.#keyOf(built.spec);
        const mark = randomUUID();
        const spec: Data = {
          ...built.spec,
          ledgerMark: mark,
          costRevision: (entries.get(key)?.revision ?? 0) + 1,
        };
        const change = this.db.change(
          records + spec.run + ".yaml",
          "ToolResult",
          "agent-run-" + spec.run,
          spec,
          action,
        );
        const entry = entryOf(
          spec,
          genesis(this.db),
          entries.get(key)?.at ?? null,
        );
        // Only the result itself revokes. A later cost change does not.
        const revoke =
          leakedLogin(spec) && !leakedLogin(this.find(spec.run) ?? {});
        this.consent.around(
          this.db,
          entries,
          { key, mark, entry, revoke },
          () => this.db.commit([...built.with, change], lease),
        );
      },
      held,
      patience,
    );
  }
  // The work of an editor chat has no cost, so only the journal keeps it. This
  // reads no private record, because a release has to work without one.
  #guided(
    action: string,
    { with: others, spec }: { with: Change[]; spec: Data },
    lease: Lease,
  ) {
    const costRevision = (this.find(spec.run)?.costRevision ?? 0) + 1;
    const change = this.db.change(
      records + spec.run + ".yaml",
      "ToolResult",
      "agent-run-" + spec.run,
      { ...spec, costRevision },
      action,
    );
    this.db.commit([...others, change], lease);
  }
  async #leased<T>(
    work: (lease: Lease) => T,
    held?: Lease,
    patience = briefly,
  ): Promise<T> {
    if (held)
      return this.consent.exclusive(
        () => work(held),
        () => this.db.heartbeat(held),
      );
    const from = performance.now();
    // Another reason than a current writer does not deserve the longer wait.
    let busy = from;
    for (;;) {
      let lease: Lease;
      try {
        lease = this.db.lease(randomUUID(), 5000);
      } catch (error) {
        const now = performance.now();
        if (Number(this.db.writerStatus()?.expires) > Date.now()) {
          busy = now;
          if (patience.notice) patience.notify?.(patience.notice);
          // Said once.
          patience = { ...patience, notice: undefined };
        }
        if (now - busy >= briefly.ms) throw error;
        if (now - from >= patience.ms)
          throw patience.advice ? Error(patience.advice) : error;
        await wait(500);
        continue;
      }
      try {
        return await this.consent.exclusive(
          () => {
            this.db.refreshIfStale();
            return work(lease);
          },
          () => this.db.heartbeat(lease),
        );
      } finally {
        this.db.release(lease);
      }
    }
  }
}
