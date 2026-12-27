import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { dirname } from "node:path";
import { check, safe, pkg } from "../policies/files.js";
import { load, yaml } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";
import { canonical, names, inspect, projectPath } from "./registry.js";
import type { Origin } from "./sdk.js";
import { digest } from "../policies/files.js";

const templatePin =
  "c9e5986e2c7ef0fd9c5c3ece4ae3104d67a3491e508fe9fa374914eb630bdb44";
export function candidate(db: Journal, source: string) {
  const path = projectPath(db, source);
  return inspect(path, source.split("/")[2] as Origin, false);
}
type Inputs = Record<string, Buffer>;
export function scaffold(db: Journal, id: string) {
  check(
    canonical.test(id) && !id.startsWith("squadron.") && id.length <= 64,
    "Choose a private namespace and short lowercase identifier",
  );
  const template = safe(pkg, "templates/plugin");
  const base = inspect(template, "local", false);
  check(templatePin === base.digest, "Scaffold template digest changed");
  const manifest = base.manifest;
  manifest.metadata.id = id;
  manifest.metadata.owner = id.split(".")[0];
  const ops = load(safe(template, "operators.yaml"));
  ops.extensions[0].capability = id;
  manifest.spec.extensions = ops.extensions;
  const bytes = Buffer.from(yaml(ops));
  manifest.spec.operatorHash = digest(bytes);
  const files: Inputs = {
    "operators.yaml": bytes,
    "plugin.yaml": Buffer.from(yaml(manifest)),
  };
  for (const name of names.filter((n) => n.endsWith(".md")))
    files[name] = readFileSync(safe(template, name));
  const source = ".squadron/plugins/local/" + id;
  return {
    files,
    origin: "local" as const,
    source,
    path: projectPath(db, source),
  };
}
export function copyPlan(
  db: Journal,
  p: ReturnType<typeof inspect>,
  exporting: boolean,
) {
  const source = exporting
    ? ".squadron/plugins/exports/" + p.digest
    : ".squadron/plugins/store/" + p.origin + "/" + p.digest;
  const files: Inputs = {};
  for (const name of names) files[name] = readFileSync(safe(p.path, name));
  return { files, source, path: safe(db.root, source), origin: p.origin };
}
export function integrate(
  db: Journal,
  plan: ReturnType<typeof copyPlan>,
  digest: string | undefined,
  guard: () => void,
) {
  check(!existsSync(plan.path), "Destination exists. Preserve it and rescan");
  const stage = mkdtempSync(safe(db.root, ".squadron/stage-plugin-"));
  try {
    for (const file of names)
      writeFileSync(safe(stage, file), plan.files[file], {
        flag: "wx",
        flush: true,
        mode: 0o600,
      });
    const candidate = inspect(stage, plan.origin, false);
    check(!digest || candidate.digest === digest, "Staged package changed");
    guard();
    const dest = safe(db.root, plan.source);
    check(dest === plan.path && !existsSync(dest), "Destination changed");
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    renameSync(stage, dest);
    check(
      inspect(dest, plan.origin, false).digest === candidate.digest,
      "Integrated package requires reconciliation",
    );
    return candidate.digest;
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
  }
}
