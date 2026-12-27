import { Ajv } from "ajv";
import { readFileSync } from "node:fs";
import { load } from "../domain/record.js";
import { check, digest, pkg, safe } from "../policies/files.js";

type Template = { path: string; source: string; sha256: string };
export interface Blueprint {
  id: string;
  version: string;
  workload: string;
  versions: Record<string, string>;
  dependencies: string[];
  architecture: string;
  options: string[];
  revision: string;
  templates: Template[];
  commands: string[];
  references: string[];
  constraints: string[];
  deprecated: boolean;
}
export interface Intent {
  name: string;
  workload: "cli" | "web-api" | "flutter";
  intent: string;
  users: string[];
  features: string[];
  acceptance: string[];
  constraints: string[];
  priorities?: string[];
  team?: string;
  overlay?: { title?: string; port?: number };
}
export interface BlueprintRegistry {
  blueprints: Blueprint[];
  references: {
    architecture: string;
    workloads: string[];
    status: string;
    reason: string;
  }[];
}
const ajv = new Ajv({ strict: true });
const config = (name: string) => safe(pkg, "config/blueprints/" + name);
const schemaPins = {
  catalog: "9abadd3e17060c6a21b520ff9c6e3b98a4f785e51b878b57272eb4e224ecc90c",
  intent: "ab0e7b60b1f80a9276f1e915345e41dca938469ed829c6469d1d770d4a5277ec",
};
const compile = (name: keyof typeof schemaPins) => {
  const raw = readFileSync(config(name + ".schema.json"), "utf8");
  check(digest(raw) === schemaPins[name], "Unreviewed Foundry schema");
  return ajv.compile(JSON.parse(raw));
};
const catalogSchema = compile("catalog");
const intentSchema = compile("intent");
const revision =
  "75dd5845078206d9cb972b85e05d6a266266120cddd3afa2f7d14c54d3dfa4a1";
const rejectPath =
  /(^|\/)(?:\.{1,2}|tests?|__tests__|\.git|\.squadron|runbook|node_modules)(?:\/|$)|(?:[._-](?:test|spec))\./i;
export function validatePath(path: string) {
  check(
    /^[\w.-]+(?:\/[\w.-]+)*$/.test(path) && !rejectPath.test(path),
    "Unsupported blueprint file",
  );
}
function source(template: Template) {
  validatePath(template.source);
  const body = readFileSync(
    safe(pkg, "templates/foundry/" + template.source),
    "utf8",
  );
  check(digest(body) === template.sha256, "Unreviewed template change");
  return body;
}
export function registry(): BlueprintRegistry {
  const file = config("catalog.yaml");
  const raw = readFileSync(file);
  check(digest(raw) === revision, "Unreviewed blueprint catalog");
  const catalog = load(file);
  check(catalogSchema(catalog), "Invalid blueprint registry");
  const data = catalog as BlueprintRegistry;
  const ids = new Set<string>();
  for (const b of data.blueprints) {
    check(
      !ids.has(b.id + "@" + b.version) &&
        digest(JSON.stringify(b.templates)) === b.revision,
      "Duplicate ID or invalid revision",
    );
    ids.add(b.id + "@" + b.version);
    const files = new Set<string>();
    for (const t of b.templates) {
      validatePath(t.path);
      check(!files.has(t.path.toLowerCase()), "Duplicate output path");
      files.add(t.path.toLowerCase());
      source(t);
    }
  }
  return data;
}
export const blueprints = () => registry().blueprints;
export function validated(input: unknown) {
  check(
    intentSchema(input),
    "Invalid foundry intent. Check config/blueprints/intent.schema.json and supported options",
  );
  const data = input as Intent;
  check(
    !/[\n\r\u2028\u2029]/u.test(data.name + (data.overlay?.title ?? "")),
    "Unexpected line break in input",
  );

  check(
    ![
      "flutter",
      "dart",
      "node_modules",
      "runbook",
      "build",
      "null",
      "false",
      "true",
    ].includes(data.name),
    "Reserved product name",
  );
  check(
    !/(?:bearer\s|private key|password|api[_ -]?key|secret|credential|token\b|[a-zA-Z0-9_-]{43,})/i.test(
      JSON.stringify(data),
    ),
    "Sensitive blueprint input rejected",
  );
  check(
    data.workload === "web-api" || data.overlay?.port === undefined,
    "Port only applies to web-api",
  );
  return data;
}
export function materialize(blueprint: Blueprint, inputs: Intent) {
  const variables = {
    name: inputs.name,
    title: inputs.overlay?.title ?? inputs.name.replaceAll("_", " "),
    port: String(inputs.overlay?.port ?? 4319),
  };
  return blueprint.templates.map((t) => {
    const text = source(t).replace(
      /\{\{(name|title|port)\}\}/g,
      (_, name: keyof typeof variables) => variables[name],
    );
    check(
      !text.includes("{{") && !text.includes("\0"),
      "Unrecognized template directive",
    );
    return { path: t.path, text, proposed: digest(text) };
  });
}
