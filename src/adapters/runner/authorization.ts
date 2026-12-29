import { existsSync, lstatSync, readFileSync } from "node:fs";
import type { Data } from "../../domain/record.js";
import { audit, decide, policy } from "../../governance/index.js";
import { check, digest, safe } from "../../policies/files.js";
import type { Journal } from "../../storage/journal.js";
import { sensitive } from "../ask.js";
import type { Consent } from "./consent.js";
import type { RunLedger } from "./ledger.js";
import { inScope, micro, optIn, type OptIn } from "./opt-in.js";
import { effectiveContainment, type AgentProgram } from "./programs.js";
import { inspectHost, locate } from "./sandbox.js";

const maxPromptBytes = 32768;
// The base policy denies outbound access by default. The project opt-in lifts
// only that default. An explicit denial or an invalid boundary always remains.
function authorize(db: Journal, agent: string, limits: OptIn) {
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

function prompt(root: string, name: string) {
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

interface Request {
  root: string;
  run: string;
  directory: string;
  program: AgentProgram;
  choice: { model: string; allowUncapped?: boolean };
  options: Data;
}

// Decides whether one run may start: policy, opt-in, consent and ceilings.
export class Authorization {
  constructor(
    private readonly db: Journal,
    private readonly limits: OptIn,
    private readonly consent: Consent,
    private readonly ledger: RunLedger,
  ) {}
  // Collects every reason to refuse. It starts and writes nothing.
  plan({ root, run, directory, program, choice, options }: Request) {
    const { db, limits, consent, ledger } = this;
    const bounds = policy(db) as ReturnType<typeof policy> & {
      profile?: string;
    };
    const text = prompt(root, String(options.file ?? ""));
    const asked =
      options.budget === undefined
        ? limits.perCallMicroUsd
        : amount(String(options.budget));
    const ceiling = asked ?? 0;
    const paths =
      options.path === undefined
        ? limits.paths
        : String(options.path).split(",");
    const wallMs = Math.min(limits.maxWallMs, bounds.maxWallMs);
    const spent = ledger.spending();
    const unapproved = consent.problem(db, limits.digest);
    const launch = locate(program.id, root);
    const host = inspectHost();
    const containment = effectiveContainment(program, host);

    const blockers = [
      [authorize(db, program.id, limits).decision !== "ALLOW", "POLICY_DENY"],
      [unapproved, unapproved],
      [bounds.profile === "CI_CD", "PROFILE_CI_CD"],
      [!host.sandbox, "SANDBOX_UNAVAILABLE"],
      [!launch, "PROGRAM_NOT_FOUND"],
      [text === null, "PROMPT_UNSUPPORTED_OR_SENSITIVE"],
      [ceiling <= 0 || ceiling > limits.perCallMicroUsd, "CALL_CEILING"],
      [paths.some((p) => !inScope(p, limits)), "PATH_NOT_IN_OPT_IN"],
      [
        program.containment.spend === "NONE" && !choice.allowUncapped,
        "CALL_CEILING_UNENFORCEABLE",
      ],
      ...limits.require.map((name) => [
        !["ENFORCED", "CHECKED_AFTER_EXIT"].includes(containment[name]),
        "CONTAINMENT_UNENFORCEABLE:" + name,
      ]),
      [spent.unresolved.length > 0, "UNRESOLVED_COST"],
      [
        spent.committedMicroUsd + ceiling > limits.totalMicroUsd,
        "TOTAL_CEILING",
      ],
      [ledger.find(run) || existsSync(directory), "RUN_ID_USED"],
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
      unresolvedRuns: spent.unresolved,
      wallMs,
      paths,
      promptDigest: text === null ? null : digest(text),
      containment,
    };
    return { blockers, launch, text, plan };
  }
  // Everything that can change is checked again under the writer lease.
  // Returns the audited decision.
  confirm(root: string, run: string, agent: string, ceiling: number) {
    const { db, limits, consent, ledger } = this;
    const decision = authorize(db, agent, limits);
    const now = ledger.spending();
    const again = optIn(root);
    check(
      decision.decision === "ALLOW" &&
        typeof again !== "string" &&
        again.digest === limits.digest &&
        !consent.problem(db, again.digest) &&
        !ledger.find(run),
      "Agent authorization changed. Review again",
    );
    check(!now.unresolved.length, "Another agent run has no settled cost");
    check(
      now.committedMicroUsd + ceiling <= limits.totalMicroUsd,
      "Another agent run used the total ceiling",
    );
    return { decision: decision.id, before: audit(db, decision) };
  }
}
