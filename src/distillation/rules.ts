import type { Counted } from "../domain/distillation.js";
import { answer, run } from "./calls.js";
import {
  budget,
  denial,
  drift,
  lesson,
  mode,
  schedule,
  session,
} from "./conditions.js";
import { command, commit, delivery } from "./delivery.js";
import type { Family } from "./family.js";
import { graph, lock, loop, refusedPlan } from "./limits.js";
import { mission, task } from "./progress.js";
import { adr, request, requestChange, requestDecision } from "./request.js";

export const families: readonly Family[] = [
  mission,
  task,
  run,
  answer,
  request,
  requestDecision,
  requestChange,
  adr,
  loop,
  lock,
  graph,
  refusedPlan,
  budget,
  drift,
  denial,
  mode,
  schedule,
  session,
  lesson,
  delivery,
  commit,
  command,
];

// Declared records that are counted and give no line. A record that names the
// mission and is not here is unknown.
export const counted: readonly {
  reason: Counted;
  kind: string;
  path: string;
  decision?: string;
}[] = [
  {
    reason: "REDUNDANT",
    kind: "Checkpoint",
    path: "missions/{mission}/checkpoints/{item}.yaml",
  },
  {
    reason: "ALLOWED",
    kind: "PolicyDecision",
    path: "governance/decisions/{item}.yaml",
    decision: "ALLOW",
  },
  // The first is the usual step before a commit and the second marks manual
  // work. Neither refuses anything by itself.
  ...["REQUIRE_APPROVAL", "BLOCKED"].map((decision) => ({
    reason: "ORDINARY_GATE" as const,
    kind: "PolicyDecision",
    path: "governance/decisions/{item}.yaml",
    decision,
  })),
  {
    reason: "REFERENCE",
    kind: "Plan",
    path: "missions/{mission}/plan.yaml",
  },
  {
    reason: "REFERENCE",
    kind: "Consultation",
    path: "documentation/consultations/{item}.yaml",
  },
  ...["locks", "checkpoints", "usage", "conflicts", "changes"].map((part) => ({
    reason: "REFERENCE" as const,
    kind: "SkillRecord",
    path: "skills/" + part + "/{item}.yaml",
  })),
  {
    reason: "REFERENCE",
    kind: "SkillRecord",
    path: "skills/git/{item}/{item}.yaml",
  },
  ...["invocations", "instances", "conformance"].map((part) => ({
    reason: "REFERENCE" as const,
    kind: "PluginRecord",
    path: "plugins/" + part + "/{item}.yaml",
  })),
];
