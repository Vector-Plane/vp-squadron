import { parseArgs } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { parseDocument, stringify } from "yaml";
import { collect, type Plan } from "./workflows.js";

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const number = (input: unknown, min: number, max: number): number => {
  const value = Number(input);
  if (!Number.isInteger(value) || value < min || value > max)
    throw Error("Out of range " + min + ".." + max);
  return value;
};
const pick = (input: unknown, choices: string[]): string => {
  if (typeof input !== "string" || !choices.includes(input))
    throw Error("Expected " + choices.join("|"));
  return input;
};
function load(file: string) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error("Unsafe input");
  const doc = parseDocument(readFileSync(file, "utf8"), {
    prettyErrors: false,
    stringKeys: true,
    uniqueKeys: true,
  });
  if (doc.errors.length || doc.warnings.length) throw Error("Invalid YAML");
  return doc.toJS({ maxAliasCount: 0 });
}
function folder(path: string) {
  if (!lstatSync(path).isDirectory()) throw Error("Expected private directory");
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      execute: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean" },
      scenario: { type: "string" },
      port: { type: "string" },
      seed: { type: "string" },
      persona: { type: "string" },
      environment: { type: "string" },
      deadline: { type: "string" },
      rate: { type: "string" },
      concurrency: { type: "string" },
      "run-id": { type: "string" },
    },
  });
  if (!positionals.length || v.help)
    return print({
      commands: "catalog plan run reproduce observe cleanup report",
      options: "See README.md. Local only. Traffic requires --execute.",
    });
  if (positionals.length !== 1) throw Error("Expected one command");
  const cmd = pick(positionals[0], [
    "catalog",
    "plan",
    "run",
    "reproduce",
    "observe",
    "report",
    "cleanup",
  ]);
  folder("config");
  const catalog = load("config/catalog.yaml");
  if (cmd === "catalog") return print(catalog);
  const input = v["run-id"] ?? randomUUID();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input))
    throw Error("Unsafe run id");
  const read = ["reproduce", "observe", "report"].includes(cmd);
  if (read && !v["run-id"]) throw Error("Missing run id");
  const id = cmd === "reproduce" ? randomUUID() : input;
  const dir = "evidence/" + id;
  if (read) {
    folder("evidence");
    folder("evidence/" + input);
  }
  const previous = read
    ? load("evidence/" + input + "/manifest.yaml")
    : undefined;
  if (
    read &&
    (previous?.version !== "http-v1" ||
      previous?.id !== input ||
      !previous?.plan)
  )
    throw Error("Invalid prior manifest");
  if (read && cmd !== "reproduce") {
    const counts: Record<string, number> = {};
    for (const kind of [
      "COLLECTED",
      "BLOCKED",
      "TIMED_OUT",
      "TRANSPORT_ERROR",
    ]) {
      const count = previous.counts?.[kind];
      if (count !== undefined) counts[kind] = number(count, 0, 20);
    }
    if (cmd === "observe")
      return print({
        run: input,
        counts,
        sha256: /^[a-f0-9]{64}$/.test(previous.sha256) ? previous.sha256 : null,
      });
    const report = {
      run: input,
      counts,
      environment: "local",
      status: "UNEVALUATED",
    };
    if (v.execute && !v["dry-run"]) {
      if (!existsSync("reports")) mkdirSync("reports", { mode: 0o700 });
      folder("reports");
      writeFileSync("reports/" + input + ".yaml", stringify(report), {
        flag: "wx",
        mode: 0o600,
      });
    }
    return print(report);
  }
  const prior = previous?.plan;
  const plan: Plan = {
    port: number(v.port ?? 4317, 1024, 65535),
    scenario:
      cmd === "cleanup"
        ? "cleanup"
        : pick(prior?.scenario ?? v.scenario ?? "all", [
            "all",
            "control",
            "session",
          ]),
    seed: number(prior?.seed ?? v.seed ?? 42, 0, 2 ** 31 - 1),
    concurrency: number(prior?.concurrency ?? v.concurrency ?? 2, 1, 2),
    rate: number(prior?.rate ?? v.rate ?? 8, 1, 20),
    deadline: number(prior?.deadline ?? v.deadline ?? 30000, 1000, 60000),
    persona: pick(prior?.persona ?? v.persona ?? "alpha", ["alpha", "beta"]),
  };
  const environment = pick(v.environment ?? "local", ["local"]);
  if (cmd === "plan" || !v.execute || v["dry-run"])
    return print({ id, plan, environment, dryRun: true });
  if (!existsSync("evidence")) mkdirSync("evidence", { mode: 0o700 });
  folder("evidence");
  mkdirSync(dir, { mode: 0o700 });
  const resource = randomUUID();
  const started = new Date().toISOString();
  const path = dir + "/observations.jsonl";
  await collect(plan, path, resource);
  const raw = readFileSync(path);
  const counts: Record<string, number> = {};
  for (const line of raw.toString().trim().split("\n")) {
    const { outcome } = JSON.parse(line);
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  const manifest = {
    version: "http-v1",
    id,
    plan,
    resource,
    started,
    ended: new Date().toISOString(),
    environment,
    counts,
    sha256: createHash("sha256").update(raw).digest("hex"),
  };
  writeFileSync(dir + "/manifest.yaml", stringify(manifest), {
    flag: "wx",
    mode: 0o600,
  });
  print(manifest);
  if (Object.keys(counts).some((k) => k !== "COLLECTED")) process.exitCode = 2;
}
main().catch((error) => {
  console.error(
    error.code ?? "Invalid command, data or workspace. See README.md.",
  );
  process.exitCode = 1;
});
