import {
  copyFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { check, digest, safe } from "../policies/files.js";
import { blueprints, materialize, validated, type Intent } from "./catalog.js";
import { design, toolchain } from "./design.js";
export { blueprints, registry } from "./catalog.js";

interface Managed {
  revision: string;
  blueprint: string;
  version: string;
  inputs: Intent;
  files: { path: string; sha256: string }[];
}
interface Delta {
  path: string;
  baseline: string | null;
  current: string | null;
  proposed: string;
  action: string;
}
interface Pending {
  digest: string;
  files: Delta[];
}
const metadata =
  /^(?:\.git|\.gitignore|\.squadron|\.squadronignore|runbook|README(?:\.md)?|AGENTS\.md|LICENSE(?:\.md)?|(?:foundry|web-api|flutter|cli)\.yaml)$/;
function current(root: string, path: string) {
  const target = safe(root, path);
  if (!existsSync(target)) return null;
  const stat = lstatSync(target);
  check(
    stat.isFile() && stat.size <= 1_048_576,
    "Generated file is a directory or too large to reconcile",
  );
  return digest(readFileSync(target));
}
function allowedRoot(root: string, paths: string[]) {
  return readdirSync(root).every(
    (p) => metadata.test(p) || paths.some((path) => path.split("/")[0] === p),
  );
}
function classify(
  path: string,
  baseline: string | null,
  live: string | null,
  proposed: string,
  interrupted: boolean,
) {
  if (!baseline) {
    if (live === null) return "CREATE";
    if (interrupted && live === proposed) return "RECOVERED";
    return metadata.test(path) ? "UNMANAGED" : "CONFLICT";
  }
  if (live === proposed) return "UNCHANGED";
  if (live === baseline) return "UPDATE";
  if (proposed === baseline) return "PRESERVE";
  return "CONFLICT";
}
export function plan(
  root: string,
  lifecycle: { classification: string },
  raw: unknown,
  previousManifest?: Managed,
  pendingPlan?: Pending,
) {
  const inputs = validated(raw),
    catalog = blueprints(),
    blueprint = catalog.find(
      (b) => b.workload === inputs.workload && !b.deprecated,
    );
  check(blueprint, "No reviewed generator for this workload");
  const generation = materialize(blueprint, inputs);
  const signature = digest(
    JSON.stringify({
      inputs,
      revision: blueprint.revision,
      version: blueprint.version,
    }),
  );
  const issues: string[] = [];
  const recovering = pendingPlan?.digest === signature;
  if (pendingPlan && !recovering)
    issues.push(
      "Reconcile the existing interrupted plan before changing inputs",
    );
  if (!previousManifest) {
    const paths = recovering ? generation.map((f) => f.path) : [];
    if (
      (!recovering && lifecycle.classification !== "GREENFIELD") ||
      !allowedRoot(root, paths)
    )
      issues.push(
        "Existing or ambiguous product. Use this design only as a reference and review incremental changes.",
      );
  } else {
    // Rebuild the original baseline from reviewed templates. Never trust a
    // user-supplied digest as permission to replace a preexisting file.
    const original = catalog.find(
      (b) =>
        b.id === previousManifest.blueprint &&
        b.revision === previousManifest.revision &&
        b.version === previousManifest.version,
    );
    check(
      original,
      "Previous blueprint is unavailable. Restore its reviewed catalog entry for reconciliation.",
    );
    const baseline = materialize(original, validated(previousManifest.inputs));
    check(
      previousManifest.files.every((file) =>
        baseline.some(
          (t) => t.path === file.path && t.proposed === file.sha256,
        ),
      ),
      "Managed baseline does not match the pinned blueprint",
    );
    if (
      previousManifest.blueprint !== blueprint.id ||
      previousManifest.inputs.name !== inputs.name
    )
      issues.push(
        "A language, workload or product migration requires a separate plan",
      );
    if (
      previousManifest.files.some(
        (f) => !generation.some((t) => t.path === f.path),
      )
    )
      issues.push("Retired generated paths need owner review");
  }
  if (inputs.priorities?.includes("independent-scale"))
    issues.push(
      "Independent scaling requires a separately reviewed architecture",
    );
  if (
    lifecycle.classification === "MIGRATION" ||
    lifecycle.classification === "MONOREPO"
  )
    issues.push(
      "Select a single managed product and review migration boundaries first",
    );
  const runtime = toolchain(blueprint);
  if (runtime.missing.length)
    issues.push(
      "Missing or mismatched toolchain: " + runtime.missing.join(", "),
    );
  const files = generation.map(({ path, proposed }) => {
    const baseline =
      previousManifest?.files.find((f) => f.path === path)?.sha256 ?? null;
    const live = current(root, path);
    const prior = pendingPlan?.files.find((f) => f.path === path);
    const interrupted = !!(
      recovering &&
      prior?.proposed === proposed &&
      ["CREATE", "RECOVERED"].includes(prior.action)
    );
    const action = classify(path, baseline, live, proposed, interrupted);
    if (action === "CONFLICT") issues.push("Conflicting path: " + path);
    return { path, baseline, current: live, proposed, action };
  });
  const modified = files.some((f) =>
    ["CREATE", "UPDATE", "RECOVERED"].includes(f.action),
  );
  const status = issues.length
    ? "BLOCKED"
    : modified || recovering
      ? "PLANNED"
      : "UNCHANGED";
  return {
    status,
    blueprint: blueprint.id,
    version: blueprint.version,
    revision: blueprint.revision,
    digest: signature,
    inputs,
    files,
    issues,
    runtime,
    versions: blueprint.versions,
    commands: blueprint.commands,
    dependencies: blueprint.dependencies,
    references: blueprint.references,
    excluded: [] as string[],
    effects:
      "Stage reviewed files privately. Integrate eligible paths only. Installer, build, Git and network are never invoked.",
    ...design(blueprint, inputs),
    lifecycle: lifecycle.classification,
    update:
      "Three-way hash comparison. Preserve user modifications, escalate conflicts and never remove files.",
  };
}
export function apply(
  root: string,
  proposal: ReturnType<typeof plan>,
  previousManifest?: Managed,
  heartbeat: () => void = () => {},
) {
  check(
    proposal.status === "PLANNED",
    "Only a conflict-free plan may be integrated",
  );
  const inputs = validated(proposal.inputs),
    blueprint = blueprints().find(
      (b) =>
        b.id === proposal.blueprint &&
        b.workload === inputs.workload &&
        !b.deprecated,
    );
  check(
    blueprint &&
      blueprint.revision === proposal.revision &&
      blueprint.version === proposal.version,
    "Blueprint changed",
  );
  const generated = materialize(blueprint, inputs);
  const proposedPaths = proposal.files
    .filter((f) => f.action === "RECOVERED" || f.action === "CREATE")
    .map((f) => f.path);
  check(
    previousManifest || allowedRoot(root, proposedPaths),
    "Workspace changed before integration",
  );
  const rechecked = plan(
    root,
    { classification: proposal.lifecycle },
    inputs,
    previousManifest,
    proposal,
  );
  check(
    rechecked.status === "PLANNED" &&
      rechecked.digest === proposal.digest &&
      JSON.stringify(rechecked.files) === JSON.stringify(proposal.files),
    "Stale plan. Reconcile first.",
  );
  const staging = mkdtempSync(safe(root, ".squadron/stage-"));
  try {
    for (const f of generated) {
      const dest = safe(staging, f.path);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      writeFileSync(dest, f.text, { flag: "wx", mode: 0o600, flush: true });
      check(current(staging, f.path) === f.proposed, "Staging digest mismatch");
    }
    for (const item of proposal.files) {
      if (!["CREATE", "UPDATE"].includes(item.action)) continue;
      const stage = safe(staging, item.path),
        dest = safe(root, item.path);
      heartbeat();
      check(
        current(staging, item.path) === item.proposed &&
          current(root, item.path) === item.current,
        "Path changed while staging",
      );
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      if (item.action === "CREATE")
        copyFileSync(stage, dest, constants.COPYFILE_EXCL);
      else {
        check(
          item.baseline && item.baseline === item.current,
          "Cannot replace user edits",
        );
        renameSync(stage, dest);
      }
      check(
        current(root, item.path) === item.proposed,
        "Integrated file mismatch",
      );
    }
    const files = proposal.files
      .filter((f) => f.action !== "UNMANAGED")
      .map((f) => ({ path: f.path, sha256: f.proposed }));
    return {
      status: "APPLIED",
      blueprint: blueprint.id,
      version: blueprint.version,
      revision: blueprint.revision,
      inputs,
      digest: proposal.digest,
      versions: proposal.versions,
      files,
      update: proposal.update,
      validation: "NOT_EXECUTED",
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
