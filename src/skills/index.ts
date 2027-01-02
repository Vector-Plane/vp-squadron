import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { check, digest, id, safe } from "../policies/files.js";
import { load, type Data } from "../domain/record.js";
import { audit, decide } from "../governance/index.js";
import {
  missionSource,
  requireSource,
  SourceDenied,
} from "../maestro/source.js";
import type { Journal, Change } from "../storage/journal.js";
import {
  collect,
  consultation,
  select,
  settings,
  packChange,
  commit,
} from "../intelligence/registry.js";
import {
  inventory,
  dependencies,
  localPolicy,
  view,
  external,
  discoverExtras,
  resolve,
  skillPin,
} from "./registry.js";
import { gitAccess, inspectGit } from "./git.js";
import { evaluate } from "./evaluation.js";
export { skillPin, resolve, dependencies } from "./registry.js";
export { validateMessage } from "./git.js";

const operations: Record<string, string> = {
  "skills list": "skill.read",
  "skills inspect": "skill.read",
  "skills discover": "skill.read",
  "skills validate": "skill.read",
  "skills resolve": "skill.read",
  "skills lock": "skill.lock",
  "skills run": "skill.lock",
  "skills resume": "skill.lock",
  "skills revoke": "skill.revoke",
  "skills deprecate": "skill.revoke",
  "skills propose": "skill.lock",
  "skills install": "skill.quarantine",
  "skills approve": "skill.approve",
  "skills evaluate": "skill.evaluate",
  "skills plan-update": "skill.read",
  "skills export": "skill.export",
  "git status": "git.read",
  "git commit-message": "git.read",
  "git commit": "git.read",
  "git validate-message": "git.validate",
  "runbook skills": "skill.read",
};
const hash = (x: unknown) => digest(JSON.stringify(x));
function noContext(pack: Data) {
  const summary = { ...pack };
  delete summary.context;
  return summary;
}
type Lease = ReturnType<Journal["lease"]>;
type Action = {
  intent: string;
  task: string;
  mission: string;
  component: string;
  invocation: string;
};
export interface SkillAdapter {
  resolve(db: Journal, a: Action): Data;
  prepare(db: Journal, a: Action): Data;
  authorize(db: Journal, a: Action): ReturnType<typeof decide>;
  invoke(db: Journal, a: Action, pin: Data, source: SourceRead): Data;
  validate(result: Data): boolean;
  record(db: Journal, a: Action, result: Data): Change;
  resume(db: Journal, a: Action, lock: Data): Data;
}
// Inventory is project-wide even when the skill has a named task. A caller's
// mission label cannot narrow the permission check for the complete scan.
function sourceRead(db: Journal, decision: ReturnType<typeof decide>) {
  const binding = requireSource(db, {}, decision);
  const authorize = () => requireSource(db, {}, binding);
  const scan = () => {
    const prior = db.records.get("discovery/inventory.yaml")?.spec;
    const snapshot = missionSource(
      db,
      {},
      prior as ReturnType<typeof missionSource> | undefined,
      binding,
    );
    const collection = collect(db.root, db.records, snapshot);
    authorize();
    return collection;
  };
  return { authorize, scan };
}
type SourceRead = ReturnType<typeof sourceRead>;

const observer: SkillAdapter = {
  resolve: (db, a) => skillPin(db, a.intent, a),
  prepare: (db, a) => ({
    scope: hash([a.component, a.mission, a.task]),
    base: db.records.get("discovery/inventory.yaml")?.spec.fingerprint ?? null,
  }),
  authorize: (db, a) => decide(db, "skill.read", "project", a),
  invoke(db, a, pin, source) {
    check(
      pin.status === "RESOLVED" &&
        observer.resolve(db, a).digest === pin.digest &&
        observer.authorize(db, a).decision === "ALLOW",
      "Skill changed before invocation",
    );
    check(
      pin.selected === "squadron.discovery.inventory",
      "This skill requires its dedicated command or a qualified operator",
    );
    check(
      decide(db, "inventory", "project", a).decision === "ALLOW" &&
        !localPolicy(db, a).deny.has("inventory"),
      "Inventory denied before invocation",
    );
    const current = source.scan().current;
    return {
      status:
        current.fingerprint === observer.prepare(db, a).base
          ? "OBSERVED"
          : "BLOCKED",
      eligible: current.files.length,
      fingerprint: current.fingerprint,
    };
  },
  validate: (r) =>
    r.status === "OBSERVED" &&
    Number.isInteger(r.eligible) &&
    /^[0-9a-f]{64}$/.test(r.fingerprint),
  record(db, a, r) {
    return db.change(
      "skills/usage/" + a.invocation + ".yaml",
      "SkillRecord",
      "usage-" + a.invocation,
      { category: "usage", ...r },
      "SKILL_ATTEMPT",
    );
  },
  resume(db, a, lock) {
    const next = observer.resolve(db, a);
    check(
      next.status === "RESOLVED" && next.digest === lock.digest,
      "Missing, changed or revoked skill lock. Replan.",
    );
    return next;
  },
};
export function statusRecord(db: Journal) {
  const records = [...db.records.values()].filter(
    (r) => r.kind === "SkillRecord",
  );
  return {
    records: records.length,
    entries: records.map((r) => ({
      id: r.metadata.id,
      category: r.spec.category,
      status: r.spec.status,
      at: r.metadata.createdAt,
    })),
  };
}
export async function skillsCommand(
  db: Journal,
  command: string,
  o: Data,
): Promise<any> {
  const action = operations[command];
  check(action && Object.hasOwn(operations, command), "Unknown skill command");
  const dry = !!o.dry || !!o["dry-run"];
  const execute = !!o.execute && !dry;
  const git = command.startsWith("git ");
  const task = id(o.task ?? "default"),
    mission = id(o.mission ?? "manual");
  const component = o.component ?? ".";
  check(
    typeof component === "string" &&
      component.length <= 120 &&
      (component === "." ||
        component.split("/").every((x) => /^[\w-]+$/.test(x))),
    "Invalid component",
  );
  const early = decide(db, action, "project");
  const persist =
    !dry &&
    ![
      "skills list",
      "skills inspect",
      "skills validate",
      "runbook skills",
      "skills plan-update",
    ].includes(command) &&
    (![
      "skills install",
      "skills run",
      "skills resume",
      "skills revoke",
      "skills deprecate",
      "skills propose",
      "skills export",
    ].includes(command) ||
      execute);
  const lease = persist ? db.lease(randomUUID(), 30000) : undefined;
  const startedAt = db.seq;
  const batch: Change[] = [];
  let source: SourceRead | undefined;
  let gitAllowed: (() => boolean) | undefined;
  const finish = (result: Data) => {
    const authorize = () => {
      source?.authorize();
      if (gitAllowed && !gitAllowed())
        throw new SourceDenied("Git access changed");
    };
    if (lease) {
      db.heartbeat(lease);
      const decision = decide(db, action, "project");
      check(
        decision.decision === early.decision &&
          decision.policyHash === early.policyHash,
        "Policy changed during skill action",
      );
      commit(db, [audit(db, early), ...batch], lease, authorize);
      if (gitAllowed && !gitAllowed())
        return { status: "RECORDED", sequence: db.seq, withheld: true };
    } else authorize();
    return result;
  };
  const step = (
    section: string,
    key: string,
    category: string,
    details: Data,
  ) => {
    const uid = "skill-" + digest(section + "/" + key).slice(0, 32);
    batch.push(
      db.change(
        "skills/" + section + "/" + key + ".yaml",
        "SkillRecord",
        uid,
        { category, ...details },
        "SKILL_" + category.toUpperCase(),
      ),
    );
  };
  try {
    // Only a reading may follow what other processes recorded meanwhile.
    if (db.readOnly) db.snapshot(() => undefined);
    else db.current();
    if (early.decision !== "ALLOW")
      return finish({
        status: "BLOCKED",
        decision: early,
        reason: "No trusted authorization or policy denies this action",
      });
    if (command === "runbook skills") return statusRecord(db);
    const p = localPolicy(db, { mission, task, component });
    check(
      !p.deny.has(action) &&
        !p.deny.has("*") &&
        !p.deny.has("skill.read") &&
        decide(db, "skill.read", "project").decision === "ALLOW",
      "Denied by skill policy",
    );
    const entries = inventory(db);
    const find = () => {
      const v = entries.find(
        (e) => e.id === o.id && (!o.version || o.version === e.version),
      );
      check(v, "Choose a bundled --id and compatible --version");
      return v;
    };
    if (command === "skills list") return entries.map(view);
    if (command === "skills inspect") {
      const v = find();
      return { ...view(v), metadata: v.metadata, spec: v.spec };
    }
    if (
      [
        "skills install",
        "skills validate",
        "skills discover",
        "skills plan-update",
      ].includes(command)
    ) {
      const extra = o.file
        ? [external(db.root, o.file)]
        : discoverExtras(db.root);
      if (["skills install", "skills plan-update"].includes(command))
        check(o.file, "Specify the reviewed package folder with --file");
      const combined = [...entries, ...extra];
      dependencies(
        combined,
        combined.map((e) => e.id),
      );
      const all = combined.map(view);
      const extraViews = extra.map(view);
      if (command === "skills validate")
        return {
          status: "VALID",
          packages: all.length,
          quarantined: extraViews,
          integrity: "Only pinned bundled files are trusted",
        };
      if (command === "skills plan-update")
        return {
          status: "REVIEW_REQUIRED",
          candidates: extraViews,
          effects: [],
          reason:
            "Review identity, license, compatibility and digest before package promotion",
        };
      if (command === "skills install") {
        const item = extra[0];
        if (o.expectedDigest)
          check(
            item.digest === o.expectedDigest,
            "Skill digest changed since review",
          );
        check(
          !item.metadata.namespace.startsWith("squadron."),
          "Protected publisher namespace",
        );
        const k = digest(item.id + "@" + item.version);
        const previous = db.records.get(
          "skills/provenance/" + k + ".yaml",
        )?.spec;
        check(
          !previous || previous.digest === item.digest,
          "Mutable version denied. Use a new reviewed version.",
        );
        const receipt = {
          ...view(item),
          category: "quarantine",
          status: "QUARANTINED",
          permissionCount: item.spec.capabilities.requestedPermissions.length,
          reason:
            "Metadata receipt only. No extraction, installation hooks or activation.",
        };
        if (execute && !previous) step("provenance", k, "quarantine", receipt);
        return finish({ ...receipt, dry: !execute });
      }
      step("registry", "index", "registry", {
        status: "DISCOVERED",
        packages: all,
        policyHash: p.hash,
      });
      return finish({ status: "DISCOVERED", packages: all });
    }
    if (["skills deprecate", "skills revoke"].includes(command)) {
      const v = find();
      check(
        v.state !== "REVOKED" || command === "skills revoke",
        "A revocation cannot be weakened",
      );
      const status = command === "skills revoke" ? "REVOKED" : "DEPRECATED";
      const affected = [...db.records.values()]
        .filter((r) =>
          (r.spec.locks ?? r.spec.skill?.locks ?? []).some?.(
            (l: Data) => l.id === v.id && l.version === v.version,
          ),
        )
        .map((r) => r.metadata.id);
      if (execute && v.state !== status)
        step(
          "changes",
          "state-" + digest(v.id + "@" + v.version),
          "lifecycle",
          { ...view(v), status, affected },
        );
      return finish({
        status: execute ? status : "DRY_RUN",
        proposed: status,
        affected,
        skill: view(v),
      });
    }
    if (command === "skills evaluate") {
      const guard = entries.find(
        (e) => e.id === "squadron.git.message-validation",
      )!;
      if (o.file)
        check(
          resolve(db, "validate-message", {}, entries).status === "RESOLVED",
          "Guard unavailable",
        );
      const previous = [...db.records.values()].findLast(
        (r) =>
          r.kind === "SkillRecord" &&
          r.spec.category === "evaluation" &&
          r.spec.dataset,
      );
      const result = evaluate(db, entries, o.file, previous?.spec);
      step("evaluations", randomUUID(), "evaluation", {
        ...result,
        guard: view(guard),
      });
      return finish(result);
    }
    if (command === "skills propose") {
      const v = find(),
        ref = db.records.get("skills/evaluations/" + id(o.task) + ".yaml");
      check(
        ref?.spec.guard?.digest === v.digest && ref.spec.samples > 0,
        "Identify a measured evaluation UUID with --task",
      );
      const proposal = {
        status: "REVIEW_REQUIRED",
        source: ref.metadata.id,
        digest: v.digest,
        issue:
          ref.spec.falseRejections + ref.spec.falseAcceptances
            ? "validator disagreement"
            : "no regression observed",
        next: "Compare a new version on identical inputs. Require independent owner review before pinning or rollback.",
      };
      if (execute) step("changes", randomUUID(), "proposal", proposal);
      return finish(proposal);
    }
    const pathKey = digest(JSON.stringify([mission, task, component]));
    const prior = db.records.get("skills/locks/" + pathKey + ".yaml")?.spec;
    const previous = db.records.get(
      "skills/checkpoints/" + pathKey + ".yaml",
    )?.spec;
    const taskSpec = db.records.get(
      "missions/" + mission + "/tasks/" + task + ".yaml",
    )?.spec;
    const goal = db.records
      .get("missions/" + mission + "/dag.yaml")
      ?.spec.tasks.find((v: Data) => v.id === task);
    const intent = git
      ? command.slice(4)
      : (o.intent ?? goal?.action ?? prior?.intent ?? task);
    check(/^[a-z0-9][a-z0-9-]{0,63}$/.test(intent), "Invalid intent");
    const invocation = randomUUID();
    const a: Action = { intent, invocation, component, mission, task };
    const pin = resolve(
      db,
      intent,
      { ...a, ...(!git ? { id: o.id, version: o.version } : {}) },
      entries,
    );
    const summary = noContext(pin);
    const locked = {
      ...summary,
      intent,
      mission,
      task,
      component,
      taskRef: taskSpec ? mission + "-tasks-" + task : null,
    };
    const conflict =
      !git && prior && (prior.digest !== pin.digest || prior.intent !== intent);
    if (pin.status !== "RESOLVED" || conflict) {
      const outcome = {
        ...locked,
        status: "BLOCKED",
        reason: conflict
          ? "Stale task lock. Replan with a new task ID."
          : pin.blocked.join(", "),
      };
      step("conflicts", invocation, "conflict", outcome);
      return finish(outcome);
    }
    if (command === "skills export") {
      const v = find();
      return finish({
        status: "PORTABLE",
        enforcement: "NONE outside Squadron",
        lock: summary,
        manifest: load(safe(v.path, "skill.yaml")),
        instructions: readFileSync(safe(v.path, "SKILL.md"), "utf8"),
        dependencies: pin.context,
      });
    }
    if (git) {
      const permitted = gitAccess(db, command, early);
      gitAllowed = () => {
        if (!permitted()) return false;
        try {
          const current = localPolicy(
            { root: db.root, records: db.records },
            a,
          );
          return current.hash === p.hash && current.hash === pin.policyHash;
        } catch {
          return false;
        }
      };
      const gitPlan = inspectGit(db, command, o, p.git, gitAllowed);
      const actionResult: Data = { ...gitPlan, lock: summary };
      if (
        command === "git commit-message" &&
        gitPlan.status === "PREPARED" &&
        execute
      )
        step("git/plans", digest(task), "git-plan", {
          ...locked,
          status: "PREPARED",
          messageDigest: actionResult.messageDigest,
          stagedDigest: actionResult.stagedDigest,
          treeDigest: actionResult.treeDigest,
          policyDigest: actionResult.policyDigest,
        });
      if (command === "git commit")
        batch.push(
          audit(
            db,
            actionResult.authority ?? decide(db, "git.commit", "repository"),
          ),
        );
      step("usage", invocation, "git-guard", {
        ...locked,
        status: gitPlan.status,
        decision: early.id,
        messageDigest: actionResult.messageDigest ?? null,
        stagedDigest: actionResult.stagedDigest ?? null,
        violations: actionResult.violations ?? [],
        effects: [],
      });
      return finish(actionResult);
    }
    const inventoryDecision = decide(db, "inventory", "project", a);
    batch.push(audit(db, inventoryDecision));
    if (p.deny.has("inventory") || inventoryDecision.decision !== "ALLOW")
      return finish({
        status: "BLOCKED",
        reason: "Inventory access denied",
        decision: inventoryDecision,
      });
    const docs = decide(db, "docs.read", "project", a);
    batch.push(audit(db, docs));
    if (p.deny.has("docs.read") || docs.decision !== "ALLOW")
      return finish({
        status: "BLOCKED",
        reason: "Documentation access denied",
        decision: docs,
      });
    source = sourceRead(db, early);
    const collection = source.scan();
    if (
      previous &&
      (command === "skills run" || command === "skills resume") &&
      (previous.base !== collection.current.fingerprint ||
        previous.base !== observer.prepare(db, a).base ||
        !prior)
    ) {
      return finish({
        status: "BLOCKED",
        reason:
          "Workspace drift or missing skill lock. Reconcile and replan before replay.",
      });
    }
    const items = select(collection, {
      component,
      technology: o.technology ?? goal?.technology ?? "node",
    });
    const pack = consultation(
      mission + "/" + task,
      o.topic ?? goal?.topic ?? "runtime",
      collection.sources,
      items,
      settings(db.root).maxPackItems,
    );
    const doc = packChange(db, pack);
    batch.push(doc);
    if (
      (o.technology || goal?.technology) &&
      (pack.status !== "VERIFIED" ||
        ((o.topic || goal?.topic) && !pack.lexicalHit))
    ) {
      step("conflicts", invocation, "conflict", {
        ...locked,
        status: "BLOCKED",
        reason: "Insufficient version evidence",
        consultation: doc.record.metadata.id,
      });
      return finish({
        status: "BLOCKED",
        reason: "Insufficient version evidence",
        documentation: pack,
      });
    }
    const material = hash([
      pin.digest,
      pack.items.map((item: Data) => [
        item.sourceRef,
        item.contentHash,
        item.version,
      ]),
    ]);
    if (prior && prior.material !== material)
      return finish({
        status: "BLOCKED",
        reason: "Technology evidence changed. Replan required.",
      });
    const plan = {
      ...locked,
      material,
      consultation: doc.record.metadata.id,
      decision: early.id,
    };
    if (command === "skills resolve") {
      step("resolution", invocation, "resolution", plan);
      return finish({ ...pin, documentation: pack, decision: early });
    }
    if (!prior) step("locks", pathKey, "lock", plan);
    if (command === "skills lock" || !execute)
      return finish({
        ...plan,
        mode: command === "skills lock" ? "lock" : "PREVIEW",
      });
    return run(
      db,
      a,
      pin,
      plan,
      command,
      previous,
      prior,
      lease!,
      batch,
      early,
      source,
    );
  } catch (err) {
    if (err instanceof SourceDenied) {
      if (lease && db.seq !== startedAt)
        throw new SourceDenied(
          "Source access changed after a skill checkpoint. Review the recorded operation before continuing.",
        );
      throw err;
    }
    if (lease) {
      const key = randomUUID();
      const rejected = db.change(
        "skills/conflicts/" + key + ".yaml",
        "SkillRecord",
        "conflict-" + key,
        {
          category: "preflight",
          status: "BLOCKED",
          decision: early.id,
          operation: command,
        },
      );
      db.commit([audit(db, early), rejected], lease);
    }
    throw err;
  } finally {
    if (lease) db.release(lease);
  }
}
function run(
  db: Journal,
  a: Action,
  pin: Data,
  plan: Data,
  command: string,
  previous: Data | undefined,
  prior: Data | undefined,
  lease: Lease,
  batch: Change[],
  decision: ReturnType<typeof decide>,
  source: SourceRead,
) {
  check(
    command === "skills run" || command === "skills resume",
    "Unknown skill invocation",
  );
  if (previous) {
    check(
      previous.digest === pin.digest && previous.material === plan.material,
      "Checkpoint lock mismatch",
    );
    if (previous.status === "COMPLETED") {
      source.authorize();
      return { status: "COMPLETED", replayed: true, result: previous.result };
    }
    check(
      command === "skills resume" && prior,
      "Use resume with the original lock",
    );
    observer.resume(db, a, prior);
    check(
      previous.base === observer.prepare(db, a).base,
      "Reconcile workspace before recovery",
    );
  } else check(command === "skills run", "Missing skill checkpoint");
  const attempts = (previous?.attempts ?? 0) + 1;
  check(attempts <= 2, "Skill budget exhausted");
  const start = performance.now();
  const key = digest(JSON.stringify([a.mission, a.task, a.component]));
  const operation = {
    ...plan,
    ...observer.prepare(db, a),
    invocation: a.invocation,
    agent: "local-ast",
    adapter: "native-read-only",
    attempts,
    session: lease.owner,
    fence: lease.fence,
  };
  const checkpoint = (status: string, data: Data = {}) =>
    db.change(
      "skills/checkpoints/" + key + ".yaml",
      "SkillRecord",
      "skill-checkpoint-" + key,
      { category: "checkpoint", ...operation, status, ...data },
      "SKILL_" + status,
    );
  const states = [
    "DISCOVERED",
    "VALIDATING",
    "RESOLVED",
    "LOADED",
    "EXECUTING",
  ];
  const currentLock = decide(db, "skill.lock", "project", a);
  const active = localPolicy(db, a);
  check(
    currentLock.decision === "ALLOW" &&
      currentLock.policyHash === decision.policyHash &&
      !active.deny.has("skill.lock") &&
      active.hash === pin.policyHash,
    "Lock denied or policy changed",
  );
  commit(
    db,
    [audit(db, decision), ...batch, checkpoint("EXECUTING", { states })],
    lease,
    source.authorize,
  );
  const result = observer.invoke(db, a, pin, source);
  const ms = performance.now() - start;
  const validated = observer.validate(result) && ms <= 30000;
  const status = validated ? "COMPLETED" : "BLOCKED";
  const receipt = {
    status,
    states: [
      ...states,
      "VALIDATING_OUTPUT",
      validated ? "VERIFIED" : "BLOCKED",
      ...(validated ? ["COMPLETED"] : []),
    ],
    result,
    ms,
    evidence: hash(result),
    approval: "BLOCKED",
  };
  commit(
    db,
    [
      checkpoint(status, receipt),
      observer.record(db, a, { ...operation, ...receipt }),
    ],
    lease,
    source.authorize,
  );
  return receipt;
}
