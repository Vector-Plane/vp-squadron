import type { Data, Entry } from "./record.js";

export type Change = { path: string; record: Entry; action?: string };
export type Seal = (after: {
  records: ReadonlyMap<string, Entry>;
  sequence: number;
  head: string;
}) => Change;
export type Lease = { owner: string; fence: number; ttl: number };
export interface LeaseAdmission {
  // Runs before and after the slow comparison of the journal, without a lease.
  turn(): Promise<void>;
  // Checked inside the writer transaction, immediately before acquisition.
  validate(): void;
  // Only a completed transaction with no writer change can report contention.
  occupied(): never;
}

// Live views. A commit can replace the record map, so never capture a copy
// of these fields at construction time.
export interface ProjectView {
  readonly root: string;
  readonly records: ReadonlyMap<string, Entry>;
}

export interface ChangeBuilder {
  change(
    path: string,
    kind: string,
    id: string,
    spec: Data,
    action?: string,
  ): Change;
}

export interface JournalWriter extends ProjectView, ChangeBuilder {
  readonly seq: number;
  // A seal describes the state its own batch leaves behind, so it is built
  // inside the transaction and published with that batch or not at all.
  commit(changes: Change[], lease?: Lease, seal?: Seal): void;
}

// The orchestrator may check an existing projection. Repair, SQL access,
// restore and closing the database belong to other application paths.
export interface MissionJournal extends JournalWriter {
  readonly events: readonly Entry[];
  project(): void;
  current(): void;
  lease(owner: string, ttl?: number, admission?: LeaseAdmission): Lease;
  writerStatus(): { owner: unknown; expires: number } | undefined;
  // Supervision only. Checks the caller's fence without renewing it.
  leaseRemaining(lease: Lease): number;
  heartbeat(lease: Lease, ttl?: number): void;
  release(lease: Lease): void;
}
