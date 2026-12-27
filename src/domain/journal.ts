import type { Data, Entry } from "./record.js";

export type Change = { path: string; record: Entry; action?: string };
export type Lease = { owner: string; fence: number; ttl: number };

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
  commit(changes: Change[], lease?: Lease): void;
}

// The orchestrator may check an existing projection. Repair, SQL access,
// restore and closing the database belong to other application paths.
export interface MissionJournal extends JournalWriter {
  readonly events: readonly Entry[];
  project(): void;
  current(): void;
  lease(owner: string, ttl?: number): Lease;
  heartbeat(lease: Lease, ttl?: number): void;
  release(lease: Lease): void;
}
