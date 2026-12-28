// Experimental SDK contract. A descriptor never grants an execution capability.
export type AssuranceCapability =
  | "assurance.validation.plan"
  | "assurance.validation.run"
  | "assurance.analysis.read"
  | "assurance.knowledge.query"
  | "assurance.entitlement.verify"
  | "assurance.evidence.read"
  | "assurance.tool.invoke";

export interface AssuranceCapabilityDescriptor {
  readonly protocol: 1;
  readonly producer: string;
  readonly version: string;
  readonly capability: AssuranceCapability;
  readonly entitlement: "NOT_REQUIRED" | "EXTERNAL_ISSUER";
}

export type AssuranceError =
  | "NOT_CONFIGURED"
  | "UNSUPPORTED"
  | "INCOMPATIBLE"
  | "AUTH_REQUIRED"
  | "ENTITLEMENT_REQUIRED"
  | "ENTITLEMENT_EXPIRED"
  | "ENTITLEMENT_UNKNOWN"
  | "POLICY_DENIED"
  | "INPUT_REJECTED"
  | "QUOTA_EXCEEDED"
  | "TIMEOUT"
  | "CANCELLED"
  | "UNKNOWN_EFFECT"
  | "INVALID_EVIDENCE"
  | "UNAVAILABLE";

// This first profile accepts aggregate facts only. No source, location,
// credential, executable action, provider URL or transferable permission.
export interface ValidationFacts {
  readonly protocol: 1;
  readonly capability: "assurance.validation.plan";
  readonly passportDigest: string;
  readonly subject: "MATCH" | "UNVERIFIED" | "STALE";
  readonly contractCount: number;
  readonly criticalPaths: number;
  readonly unsupportedFiles: number;
  readonly excludedFiles: number;
  readonly incompleteTasks: number;
  readonly checkpoints: number;
}

export interface ValidationProposal {
  readonly passportDigest: string;
  readonly checks: readonly {
    readonly category: string;
    readonly reason: string;
  }[];
}

export interface ValidationPlannerPort {
  readonly descriptor: AssuranceCapabilityDescriptor & {
    readonly capability: "assurance.validation.plan";
  };
  plan(facts: ValidationFacts): ValidationProposal;
}
