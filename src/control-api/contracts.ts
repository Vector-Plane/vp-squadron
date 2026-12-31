export const uiProtocolVersion = 1 as const;
export interface Surface {
  apiVersion: "squadron/v3";
  kind: "WorkbenchSurface";
  id: string;
  version: "1.0.0";
  publisher: "vectorplane";
  route: string;
  group: "workspace" | "assurance" | "operations";
  en: string;
  pt: string;
  permission: string;
  source: string;
  activation: "on-demand";
  dependencies: string[];
  retention: "memory";
  navigation: "keyboard";
  evidence: string;
}

// The page words each code. A recorded reason can be text, so it never leaves.
export const whys = [
  "QUESTION",
  "REJECTED",
  "COST_NOT_SETTLED",
  "COST_CEILING",
  "BUDGET_USED",
  "DEADLINE",
  "ATTEMPTS_USED",
  "POLICY_DENIED",
  "LOGIN_LEAKED",
  "CONSENT_MISSING",
  "REQUEST_NOT_APPROVED",
  "AGENT_UNAVAILABLE",
  "AGENT_FAILED",
  "AGENT_LIMIT",
  "OUT_OF_SCOPE",
  "INPUT_NOT_USABLE",
  "RESULT_DIFFERS",
  "DOCS_MISSING",
  "MANUAL_STEP",
  "CHAT_OFFERED",
  "IN_EDITOR",
  "INTERRUPTED",
  "LOW_DISK",
  "PAUSING",
  "OTHER",
] as const;
export type Why = (typeof whys)[number];
// REVIEWER: a diff to read, today by the operator. MISSION: nothing holds the
// task, but its mission does not run.
export const waitsFor = [
  "OWNER",
  "REVIEWER",
  "DEPENDENCY",
  "LOCK",
  "AGENT",
  "SLOT",
  "MISSION",
] as const;
export interface Waits {
  for: (typeof waitsFor)[number];
  why?: Why;
  // Names of other tasks of the mission, at most 8.
  by?: string[];
}
export interface TaskChecks {
  // TASK: attempts with and without the expected result. DELIVERY: the checks of
  // the last delivery that holds the diff of this task, for the whole delivery.
  of: "TASK" | "DELIVERY";
  passed: number;
  failed: number;
}
// What the journal says about one task. A missing field is not known or does
// not apply. It is never a zero.
export interface TaskFacts {
  // When the task entered its state.
  since?: string;
  blocked?: Why;
  waits?: Waits;
  checks?: TaskChecks;
}
