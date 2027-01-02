import { existsSync, lstatSync, readFileSync } from "node:fs";
import type { Data } from "../../domain/record.js";
import { audit, decide, policy, SourceDenied } from "../../governance/index.js";
import { maxPromptBytes } from "../../knowledge/context.js";
import { check, digest, safe } from "../../policies/files.js";
import { isProtected } from "../../policies/protected.js";
import type { Journal } from "../../storage/journal.js";
import { sensitive } from "../ask.js";
import type { Consent } from "./consent.js";
import { exceeded } from "./usage.js";
import type { RunLedger } from "./ledger.js";
import { inScope, micro, optIn, type OptIn } from "./opt-in.js";
import { effectiveContainment, type AgentProgram } from "./programs.js";
import { inspectHost, locate } from "./sandbox.js";

export function gitReadGrant(db: Journal, mission?: string) {
  const scope = mission ? { mission } : {};
  const grant = () => {
    // A grouped task reading may still hold the previous policy.
    const view = { root: db.root, records: db.records };
    try {
      db.current();
      const decision = decide(view, "git.read", "repository", scope);
      if (decision.decision === "ALLOW") return decision;
    } catch {
      throw new SourceDenied("Git policy unavailable");
    }
    throw new SourceDenied("Git access denied");
  };
  const binding = grant();
  const authorize = () => {
    const current = grant();
    if (
      current.project !== binding.project ||
      current.policyHash !== binding.policyHash
    )
      throw new SourceDenied("Git policy changed");
  };
  return { binding, authorize };
}

export function readOptIn(db: Journal, mission?: string) {
  try {
    const { authorize } = gitReadGrant(db, mission);
    const limits = optIn(db.root, authorize);
    authorize();
    return limits;
  } catch (error) {
    if (error instanceof SourceDenied) return "POLICY_DENY";
    throw error;
  }
}

// The base policy denies outbound access by default. The project opt-in lifts
// only that default. An explicit denial or an invalid boundary always remains.
export function authorize(db: Journal, agent: string, limits: OptIn) {
  const d = decide(db, "network.send", "agent-run/" + agent);
  const byDefault =
    d.decision === "DENY" &&
    d.rules.join() === "core.local-v1,core.default-deny";
  return byDefault
    ? {
        ...d,
        decision: "ALLOW" as const,
        rules: [...d.rules, "project.agent-opt-in"],
        obligations: [...d.obligations, "review-before-apply"],
        optInDigest: limits.digest,
      }
    : d;
}

export const amount = (text: string) =>
  /^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(text) ? micro(Number(text)) : null;

export function promptText(root: string, name: string) {
  const file = safe(root, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > maxPromptBytes) return null;
  const text = readFileSync(file, "utf8");
  return !text.trim() ||
    text.includes("\ufffd") ||
    /[^\P{Cc}\t\n\r]|[\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text) ||
    sensitive.test(text.normalize("NFKC").replace(/\p{Cf}/gu, ""))
    ? null
    : text;
}

// Null when no such file can be measured.
export function promptSize(root: string, name: string) {
  const stat = lstatSync(safe(root, name), { throwIfNoEntry: false });
  return stat?.isFile() ? stat.size : null;
}

type Refusal = [unknown, string];
// What an operator has to permit before any file goes to a provider.
export function permission(
  db: Journal,
  limits: OptIn,
  consent: Consent,
  agent: string,
): Refusal[] {
  const { profile } = policy(db) as { profile?: string };
  const unapproved = consent.problem(db, limits.digest);
  return [
    [authorize(db, agent, limits).decision !== "ALLOW", "POLICY_DENY"],
    [unapproved, String(unapproved)],
    [profile === "CI_CD", "PROFILE_CI_CD"],
    [
      limits.context.lessons &&
        decide(db, "docs.read", "lessons").decision !== "ALLOW",
      "LESSONS_DENIED",
    ],
  ];
}
export const scopeOf = (paths: string[], limits: OptIn): Refusal[] => [
  [paths.some((p) => isProtected(p, limits.protect)), "PROTECTED_PATH"],
  [paths.some((p) => !inScope(p, limits)), "PATH_NOT_IN_OPT_IN"],
];

interface Request {
  root: string;
  run: string;
  directory: string;
  program: AgentProgram;
  choice: { model: string; allowUncapped?: boolean };
  options: Data;
  // Written by Squadron. Without it, the operator names a file.
  text?: string;
}

// Decides whether one run may start: policy, opt-in, consent and ceilings.
export class Authorization {
  constructor(
    private readonly db: Journal,
    private readonly limits: OptIn,
    private readonly consent: Consent,
    private readonly ledger: RunLedger,
    private readonly mission?: string,
  ) {}
  // Collects every reason to refuse. It starts and writes nothing.
  plan(request: Request) {
    const { root, run, directory, program, choice, options } = request;
    const { db, limits, consent, ledger } = this;
    const text = request.text ?? promptText(root, String(options.file ?? ""));
    const asked =
      options.budget === undefined
        ? limits.perCallMicroUsd
        : amount(String(options.budget));
    const ceiling = asked ?? 0;
    const paths =
      options.path === undefined
        ? limits.paths
        : String(options.path).split(",");
    const wallMs = Math.min(limits.maxWallMs, policy(db).maxWallMs);
    const spent = ledger.spending();
    const over = this.#over(spent, ceiling);
    const uncapped = program.containment.spend === "NONE";
    const launch = locate(program.id, root);
    const host = inspectHost();
    const containment = effectiveContainment(program, host);

    const blockers = [
      ...permission(db, limits, consent, program.id),
      [!host.sandbox, "SANDBOX_UNAVAILABLE"],
      [!launch, "PROGRAM_NOT_FOUND"],
      [text === null, "PROMPT_UNSUPPORTED_OR_SENSITIVE"],
      [ceiling <= 0 || ceiling > limits.perCallMicroUsd, "CALL_CEILING"],
      ...scopeOf(paths, limits),
      [uncapped && !choice.allowUncapped, "CALL_CEILING_UNENFORCEABLE"],
      ...limits.require.map((name) => [
        !["ENFORCED", "CHECKED_AFTER_EXIT"].includes(containment[name]),
        "CONTAINMENT_UNENFORCEABLE:" + name,
      ]),
      [spent.unresolved.length > 0, "UNRESOLVED_COST"],
      [spent.uncappedOpen, "UNCAPPED_RUN_OPEN"],
      [uncapped && spent.inFlight > 0, "UNCAPPED_RUN_NEEDS_EXCLUSIVITY"],
      ...over.map((reason) => [true, reason]),
      [ledger.matching(run).length || existsSync(directory), "RUN_ID_USED"],
    ]
      .filter(([bad]) => bad)
      .map(([, reason]) => reason);
    const plan = {
      run,
      agent: program.id,
      model: choice.model,
      ceilingMicroUsd: ceiling,
      totalMicroUsd: limits.totalMicroUsd,
      committedMicroUsd: spent.committedMicroUsd,
      notInJournalMicroUsd: spent.notInJournalMicroUsd,
      operatorLimitMicroUsd: spent.operatorLimitMicroUsd,
      operatorCommittedMicroUsd: spent.operatorCommittedMicroUsd,
      unresolvedRuns: spent.unresolved,
      wallMs,
      paths,
      promptDigest: text === null ? null : digest(text),
      containment,
    };
    return { blockers, launch, text, plan };
  }
  // The call ceiling has its own check in plan(), which also refuses zero.
  #over(spent: ReturnType<RunLedger["spending"]>, ceiling: number) {
    return exceeded(
      [
        {
          level: "PROJECT",
          limitMicroUsd: this.limits.totalMicroUsd,
          committedMicroUsd: spent.committedMicroUsd,
        },
        {
          level: "OPERATOR",
          limitMicroUsd: spent.operatorLimitMicroUsd,
          committedMicroUsd: spent.operatorCommittedMicroUsd,
        },
      ],
      ceiling,
    );
  }
  // Everything that can change is checked again under the writer lease and the
  // operator lock. Returns the audited decision.
  confirm(root: string, run: string, program: AgentProgram, ceiling: number) {
    const { db, limits, consent, ledger } = this;
    const decision = authorize(db, program.id, limits);
    const now = ledger.spending();
    check(root === db.root, "Agent project changed");
    const again = readOptIn(db, this.mission);
    check(
      decision.decision === "ALLOW" &&
        typeof again !== "string" &&
        again.digest === limits.digest &&
        !consent.problem(db, again.digest) &&
        !ledger.matching(run).length,
      "Agent authorization changed. Review again",
    );
    check(!now.unresolved.length, "Another agent run has no settled cost");
    check(
      !now.uncappedOpen &&
        (program.containment.spend !== "NONE" || !now.inFlight),
      "A program without a cost ceiling must run alone",
    );
    const over = this.#over(now, ceiling);
    check(
      !over.includes("TOTAL_CEILING"),
      "Another agent run used the total ceiling",
    );
    check(
      !over.length,
      "Another project used the operator ceiling. Review agents limit",
    );
    return { decision: decision.id, before: audit(db, decision) };
  }
}
