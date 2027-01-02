import type { Actions } from "./actions";
import type { Service } from "./service";
import type { Surface } from "../../../src/control-api/contracts";
export type RequestPort = (path: string, payload?: unknown) => Promise<any>;
export const validRevision = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
export type Row = Record<string, unknown>;
export interface Task {
  id: string;
  activeUntil?: number | null;
  state: string;
  role: string;
  owner: string;
  // Absent in a service without a squad.
  person?: string | null;
  area?: string | null;
  program?: string;
  model?: string;
  attempt: number;
  action: string;
  effort: string;
  session: string;
  depends: string[];
  resources: number;
  documentation: string;
  // Optional facts. A missing field is not known or does not apply.
  since?: string;
  blocked?: string;
  waits?: { for: string; why?: string; by?: string[] };
  checks?: { of: string; passed: number; failed: number };
}
export interface SquadMember {
  id: string;
  name: string;
  area: string;
  title: string;
  at: { mission: string; task: string } | null;
  former: boolean;
}
export interface Squad {
  version: number;
  name: string;
  operator: { title: string };
  members: SquadMember[];
}
export interface Mission {
  id: string;
  resumeAllowed?: boolean;
  state: string;
  tasks: Task[];
  session: string;
  at: string;
  waves: number;
  parallel: number | null;
  maxAttempts: number | null;
  deadlineMs: number | null;
  failure?: {
    digest: string;
    seen: { at: string | null; reason: string | null } | null;
  } | null;
  continuity?: {
    schemaVersion: number;
    checkpoint: { status: string; sequence: number | null };
    unresolvedCommands: number;
    resumeRefusal: string | null;
    nextAction: string;
    independentAcceptance: string;
  };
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
  accessRevision?: string;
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
    members: {
      id: string;
      status: string;
      current: boolean;
      active: boolean;
    }[];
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
  squad?: Squad;
  televisions?: {
    id: string;
    code: boolean;
    startedAt: string;
    expiresAt: string;
  }[];
}
// The same view with nothing of the project in it.
export const without = ({ sequence, at, modules, sharing }: View): View => ({
  ...{ sequence, at, modules, sharing },
  project: {
    id: "",
    revision: "",
    records: 0,
    files: null,
    classification: "",
  },
  federation: { workspace: "", members: [] },
  ...{ setup: {}, platform: {}, budgets: {}, knowledge: {}, permissions: {} },
  ...{ missions: [], checkpoints: [], events: [], runtimes: [], harnesses: [] },
  ...{ agents: [], sessions: [], sources: [], quality: [], decisions: [] },
  ...{ extensions: [], evidence: [], approvals: [], specs: [], adrs: [] },
  ...{ releases: [], builds: [], acceptance: "" },
});
export type PageProps = {
  pt: boolean;
  query: string;
  state: View;
  request: RequestPort;
  refresh: () => void;
  readOnly: boolean;
  // The service answers and its data is current.
  online: boolean;
  actions: Actions;
};
export const when = (time: string, pt: boolean) =>
  new Date(time).toLocaleString(pt ? "pt-BR" : "en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
