export type State =
  | "backlog"
  | "specification"
  | "planning"
  | "ready"
  | "in_progress"
  | "review"
  | "verification"
  | "harness_e2e"
  | "done"
  | "blocked"
  | "failed"
  | "canceled"
  | "reopened";
export type ItemType =
  "release" | "epic" | "feature" | "story" | "task" | "bug";
export interface Item {
  key: string;
  title: string;
  type: ItemType;
  state: State;
  owner: "local-operator";
  source: "operator" | "import";
  parent: string | null;
  depends: string[];
  points: number | null;
  sprint: string | null;
  evidence: string | null;
  acceptance: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface Sprint {
  key: string;
  title: string;
  start: string;
  end: string;
  capacity: number;
  method: "scrum" | "kanban" | "scrumban";
  note: string | null;
}

export type ItemView = Item & {
  version: number;
  allowed: State[];
  editable: boolean;
  blockedBy: string[];
};
export interface Metrics {
  count: number;
  done: number;
  points: number;
  unestimated: number;
  burnup: number;
  remaining: number;
  leadMs: number | null;
  cycleMs: number | null;
  counts: Partial<Record<State, number>>;
}
interface Summary {
  id: string;
  status: string;
  at: string;
}
export interface PlanningView {
  version: 1;
  sequence: number;
  writable: boolean;
  graph: { waves: string[][]; criticalPath: string[] };
  metrics: Metrics;
  history: { key: string; at: string; state: State; sequence: number }[];
  flow: { at: string; sequence: number; metrics: Metrics }[];
  truncated: boolean;
  items: ItemView[];
  sprints: (Sprint & { metrics: Metrics })[];
  execution: { id: string; state: string; mission: string; at: string }[];
  gates: Summary[];
  approvals: Summary[];
  evidence: Summary[];
}
