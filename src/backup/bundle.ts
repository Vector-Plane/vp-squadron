import { lazySchema } from "../policies/schema.js";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { load, type Data, type Entry, entry } from "../domain/record.js";
import { check, digest, pkg, safe } from "../policies/files.js";
import { settings } from "../intelligence/registry.js";
import { render } from "../publication/index.js";
import { trace } from "../specs/index.js";
import { checksum, type Journal, replayImported } from "../storage/journal.js";

const schema = (name: string) =>
  JSON.parse(
    readFileSync(safe(pkg, "schemas/" + name + ".schema.json"), "utf8"),
  );
const dataPolicy = schema("data-policy");
const validate = lazySchema(schema("data-lifecycle"), {
  references: {
    "data-policy.schema.json": dataPolicy,
    "governance-policy.schema.json": schema("governance-policy"),
    "skill-policy.schema.json": schema("skill-policy"),
  },
});
const validPolicy = lazySchema(dataPolicy);
export const hash = (data: unknown) => digest(JSON.stringify(data));

export const paths = {
  governance: "policies/governance.yaml",
  skills: "policies/skills.yaml",
  documentation: "config/documentation-policy.yaml",
  foundry: "config/foundry-policy.yaml",
  data: "policies/data.yaml",
};

// Machine-bound authorization. Snapshots leave it out, so no restore brings it.
const localOnly = "policies/agent-runner.yaml";

function readPolicy(
  db: Pick<Journal, "root">,
  key: keyof typeof paths,
  fallback: string | null,
) {
  const path = safe(db.root, ".squadron/" + paths[key]);
  if (existsSync(path)) return load(path);
  if (fallback) return load(safe(pkg, fallback));
  return { version: 1, windows: {}, holds: [], requireEncryption: false };
}

export function retention(db: Pick<Journal, "root">): Data {
  const cfg: Data = readPolicy(db, "data", null);
  check(validPolicy(cfg), "Invalid data policy");
  return cfg;
}

// Check all historical revisions. Reclassifying a current record cannot clear its history.
// A restored copy is plaintext, so sealing a backup does not lift this rule.
function unrestricted(events: Entry[]) {
  check(
    events.every(
      (e) =>
        e.metadata.classification !== "RESTRICTED" &&
        e.spec.record.metadata.classification !== "RESTRICTED",
    ),
    "Restricted history needs encrypted storage",
  );
}

export function exportableHistory(
  events: Entry[],
  cfg: Data,
  encrypted: boolean,
) {
  check(
    encrypted || !cfg.requireEncryption,
    "Plaintext copies are refused by requireEncryption. Use backup create --encrypt",
  );
  unrestricted(events);
}

export function policies(db: Journal) {
  for (const name of ["config", "policies"]) {
    const dir = safe(db.root, ".squadron/" + name);
    if (existsSync(dir))
      for (const filename of readdirSync(dir)) {
        check(
          name + "/" + filename === localOnly ||
            Object.values(paths).includes(name + "/" + filename),
          "Unknown project policy. Review snapshot compatibility.",
        );
      }
  }
  return {
    governance: readPolicy(db, "governance", "config/governance/policy.yaml"),
    skills: readPolicy(db, "skills", "config/skills/defaults.yaml"),
    documentation: settings(db.root),
    foundry: readPolicy(db, "foundry", "config/policies/foundry.yaml"),
    data: retention(db),
  };
}

// The recorded catalogs and schemas must be reviewed together before any migration.
export function runtimePin() {
  return hash(
    [
      "package.json",
      "SQUADRON.md",
      "config/plugins/trust.yaml",
      "config/skills/catalog.json",
      "schemas/record.schema.json",
      "schemas/data-lifecycle.schema.json",
      "schemas/data-policy.schema.json",
      "schemas/governance-policy.schema.json",
      "schemas/skill-policy.schema.json",
    ].map((k) => checksum(safe(pkg, k))),
  );
}

export function summary(records: Entry[], scope: string) {
  check(["summary", "public"].includes(scope), "Use --scope summary or public");
  const publication = records.find(
    (r) => r.kind === "Publication" && r.metadata.classification === "PUBLIC",
  );
  if (!publication) {
    check(
      scope === "summary",
      "Review and allowlist public copies before export",
    );
    return { scope, publicCount: 0, pages: [] };
  }
  render(records);
  const ids: string[] = publication.spec.pages;
  return {
    scope,
    publicCount: ids.length,
    pages:
      scope === "summary"
        ? []
        : ids.map((id) => {
            const { metadata, spec } = records.find(
              (r) => r.metadata.id === id,
            )!;
            return {
              id,
              version: metadata.version,
              title: spec.title,
              summary: spec.summary,
            };
          }),
  };
}

export function bundle(id: string, kind: "Snapshot" | "Transfer", spec: Data) {
  const payload = {
    apiVersion: "squadron/data/v1",
    kind,
    metadata: {
      id,
      version: 1,
      owner: "local-operator",
      classification: "PRIVATE",
      provenance: "squadron-cli",
      createdAt: new Date().toISOString(),
    },
    spec,
  };
  return { ...payload, integrity: hash(payload) };
}
export function verify(
  value: ReturnType<typeof bundle>,
  id: string,
  kind: "Snapshot" | "Transfer",
  encrypted = false,
) {
  check(validate(value), "Invalid bundle schema or policy");
  const { integrity, ...payload } = value;
  const { spec, metadata } = payload;
  check(
    metadata.id === id &&
      payload.kind === kind &&
      hash(payload) === integrity &&
      new Date(metadata.createdAt).toISOString() === metadata.createdAt,
    "Bundle identity, date or integrity mismatch",
  );
  if (kind === "Transfer") {
    check(
      spec.scope === "summary"
        ? spec.pages.length === 0
        : spec.pages.length === spec.publicCount && spec.publicCount > 0,
      "Invalid public selection",
    );
    if (spec.pages.length) {
      // Reuse the publication sanitizer on transfer. Never register the imported copies as public.
      render([
        entry(
          "Publication",
          "received.transfer",
          {
            title: "Transfer",
            revision: "1",
            pages: spec.pages.map((p: Data) => p.id),
          },
          1,
          "PUBLIC",
        ),
        ...spec.pages.map((p: Data) =>
          entry(
            "Page",
            p.id,
            {
              title: p.title,
              summary: p.summary,
              section: "Transfer",
              paragraphs: [p.summary],
              revision: String(p.version),
            },
            p.version,
            "PUBLIC",
          ),
        ),
      ]);
    }
    return;
  }
  check(
    spec.runtime === runtimePin(),
    "Incompatible distribution or policy schema. Review migration.",
  );
  const events: Entry[] = spec.events;
  check(
    events.length === spec.sequence && events.at(-1)?.spec.digest === spec.head,
    "Snapshot sequence or head mismatch",
  );
  const map = replayImported(events);
  check(
    map.get("manifest.yaml")?.kind === "Manifest" &&
      map.get("manifest.yaml")?.spec.project === spec.project,
    "Wrong project",
  );
  const records = [...map.values()];
  trace(records);
  exportableHistory(events, spec.policies.data, encrypted);
  for (const r of records) {
    check(
      !(
        r.kind === "PluginRecord" &&
        r.spec.category === "activation" &&
        r.spec.status === "ACTIVE"
      ),
      "Drain active plugins before snapshot",
    );
    check(
      !(
        r.kind === "Mission" && ["RUNNING", "VERIFYING"].includes(r.spec.state)
      ) &&
        !(
          r.kind === "Session" &&
          ["ACTIVE", "RECOVERING", "RESUMED"].includes(r.spec.state)
        ),
      "Pause active work before snapshot",
    );
  }
}
