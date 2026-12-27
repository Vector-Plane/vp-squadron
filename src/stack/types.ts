import type { discover } from "../discovery/index.js";
export type Snapshot = ReturnType<typeof discover>;
export type Scope =
  | "runtime"
  | "development"
  | "peer"
  | "optional"
  | "transitive"
  | "platform"
  | "toolchain"
  | "unknown";
export interface Evidence {
  path: string;
  sha256: string;
  role: string;
}
export interface Technology {
  id: string;
  component: string;
  ecosystem: string;
  name: string;
  identity: string;
  kind: string;
  slot: string;
  scope: Scope;
  declared: string | null;
  resolved: string | null;
  observed: string | null;
  resolution: "EXACT" | "RANGE_ONLY" | "UNKNOWN";
  usage: "IMPORTED" | "UNVERIFIED";
  evidence: Evidence[];
}
export interface Edge {
  from: string;
  to: string;
  relation: string;
  constraint: string | null;
  status: "SATISFIES_RANGE" | "MISMATCH" | "UNKNOWN";
  source: string;
}
export interface Finding {
  type: string;
  component: string;
  technologyId: string;
  source: string;
  severity: "medium" | "high";
  confidence: string;
  probability: string;
  recommendation: string;
}
export interface Claim {
  ecosystem: string;
  name: string;
  kind?: string;
  scope?: Scope;
  component?: string;
  slot?: string;
  declared?: unknown;
  resolved?: unknown;
  observed?: string;
  lock?: boolean;
  requires?: {
    name: string;
    constraint: unknown;
    relation: string;
    slot?: string;
  }[];
}
export interface Input {
  path: string;
  file: string;
  text: string;
  component: string;
  directory: string;
  emit: (claim: Claim) => void;
  gap: (reason: string) => void;
}
export interface Detector {
  id: string;
  accepts: (path: string, file: string) => boolean;
  scan: (input: Input) => void;
}
