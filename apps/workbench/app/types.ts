import type { Service } from "./service";
import type { Surface } from "../../../src/control-api/contracts";
export type RequestPort = (path: string, payload?: unknown) => Promise<any>;
export type Row = Record<string, unknown>;
export interface Task {
  id: string;
  activeUntil?: number | null;
  state: string;
  role: string;
  owner: string;
  attempt: number;
  action: string;
  effort: string;
  session: string;
  depends: string[];
}
export interface Mission {
  id: string;
  state: string;
  tasks: Task[];
  session: string;
  at: string;
  failure?: { seen: object | null } | null;
  continuity?: object;
}
export type EventRow = {
  sequence: number;
  kind: string;
  action: string;
  at: string;
  correlation: string;
};
export type Checkpoint = {
  mission: string;
  sequence: number;
  at: string;
  completed: number;
  pending: number;
  id: string;
};
export interface View {
  sequence: number;
  at: string;
  project: {
    id: string;
    revision: string;
    records: number;
    files: number | null;
    classification: string;
  };
  service?: Service;
  federation: {
    workspace: string;
    members: { id: string; status: string; current: boolean }[];
  };
  setup: Row;
  platform: Row;
  budgets: Row;
  modules: Surface[];
  missions: Mission[];
  checkpoints: Checkpoint[];
  events: EventRow[];
  runtimes: Row[];
  harnesses: Row[];
  agents: Row[];
  sessions: Row[];
  knowledge: Row;
  sources: Row[];
  quality: Row[];
  decisions: Row[];
  extensions: Row[];
  evidence: Row[];
  approvals: Row[];
  specs: Row[];
  adrs: Row[];
  releases: Row[];
  builds: Row[];
  acceptance: string;
  permissions: Record<string, boolean>;
  sharing: boolean;
}
export type PageProps = {
  pt: boolean;
  query: string;
  state: View;
  request: RequestPort;
  refresh: () => void;
  readOnly: boolean;
};
export const when = (time: string, pt: boolean) =>
  new Date(time).toLocaleString(pt ? "pt-BR" : "en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
