import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseDocument } from "yaml";

const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const uuid = (v: unknown) =>
  typeof v === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);

function input(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)
    throw Error("Invalid artifact");
  return readFileSync(path);
}

interface Observation {
  at: string;
  method: string;
  path: string;
  step: string;
  actor: string;
  data?: { value?: number; tenant?: string };
  correlation: string;
  ms: number;
  echo: string;
  outcome: string;
  status: number;
  cache: string;
  media: string;
  body: {
    state?: string;
    api?: string;
    idHash?: string;
    value?: number;
    tenant?: string;
  };
}

/** Independent, versioned oracle. No harness code, executing payloads or live requests. */
export function verify(directory: string) {
  const rules = "http-v1";
  try {
    if (realpathSync(directory) !== resolve(directory))
      throw Error("Unsafe path");
    const manifest = input(join(directory, "manifest.yaml"));
    const doc = parseDocument(manifest.toString(), {
      prettyErrors: false,
      uniqueKeys: true,
      resolveKnownTags: false,
      stringKeys: true,
    });
    if (doc.errors.length || doc.warnings.length)
      throw Error("Invalid manifest");
    const m = doc.toJS({ maxAliasCount: 0 });
    const data = input(join(directory, "observations.jsonl"));
    const sha256 = digest(data);
    if (
      m.version !== rules ||
      m.id !== basename(directory) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(m.id) ||
      m.environment !== "local" ||
      !uuid(m.resource) ||
      sha256 !== m.sha256 ||
      !(Date.parse(m.started) <= Date.parse(m.ended))
    )
      throw Error("Evidence mismatch");
    const { seed, persona, scenario, concurrency } = m.plan;
    if (
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 2147483647 ||
      !["alpha", "beta"].includes(persona) ||
      !["control", "session", "all"].includes(scenario) ||
      ![1, 2].includes(concurrency)
    )
      throw Error("Invalid plan");
    if (!m.counts || typeof m.counts !== "object" || Array.isArray(m.counts))
      throw Error("Invalid counts");
    const details = {
      rules,
      sha256,
      manifestHash: digest(manifest),
      run: m.id as string,
      scenario: scenario as string,
    };
    const lines: Observation[] = data
      .toString()
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row));
    const faults: string[] = [];
    const missing: string[] = [];
    const byOutcome = new Map<string, number>();
    for (const row of lines)
      byOutcome.set(row.outcome, (byOutcome.get(row.outcome) ?? 0) + 1);
    if (
      Object.keys(m.counts).length !== byOutcome.size ||
      [...byOutcome].some(([type, n]) => m.counts[type] !== n)
    )
      throw Error("Evidence counts inconsistent");
    const unique = new Set<string>();
    const item = "/demo/items/" + m.resource;
    const session = "/demo/session";
    const control = "/v1/status";
    const other = persona === "alpha" ? "beta" : "alpha";
    const value = 1 + (seed % 100);
    let offset = 0;
    const step = (
      name: string,
      method: string,
      path: string,
      code: number,
      actor = "anonymous",
      request?: string | number,
    ) => {
      const row = lines[offset++];
      if (!row || row.step !== name || row.outcome !== "COLLECTED") {
        missing.push(name);
        return;
      }
      if (
        row.actor !== actor ||
        row.method !== method ||
        row.path !== path ||
        (typeof request === "number" && row.data?.value !== request) ||
        (typeof request === "string" && row.data?.tenant !== request)
      )
        missing.push(name + ".request");
      if (
        !uuid(row.correlation) ||
        unique.has(row.correlation) ||
        !(
          Date.parse(m.started) <= Date.parse(row.at) &&
          Date.parse(row.at) <= Date.parse(m.ended)
        ) ||
        !Number.isFinite(row.ms) ||
        row.ms < 0
      )
        missing.push(name + ".metadata");
      unique.add(row.correlation);
      if (!Number.isInteger(row.status) || (code && row.status !== code))
        faults.push(name + ".status");
      if (
        row.cache !== "no-store" ||
        row.media !== "application/json" ||
        row.echo !== digest(row.correlation)
      )
        faults.push(name + ".headers");
      if (typeof request === "string" && row.body.tenant !== request)
        faults.push(name + ".tenant");
      if (
        ["createA", "createB", "read"].includes(name) &&
        (row.body.idHash !== digest(m.resource) || row.body.value !== value)
      )
        faults.push(name + ".item");
      return row;
    };
    if (scenario !== "session") {
      const live = step("status", "GET", control, 200);
      if (
        live &&
        (live.body.api !== "squadron/v1" ||
          ![
            "PLANNING",
            "RUNNING",
            "SUSPENDED",
            "VERIFYING",
            "FINISHED",
            "BLOCKED",
            "CANCELLED",
            "UNKNOWN",
          ].includes(live.body.state ?? ""))
      )
        faults.push("status.contract");
      step("method", "POST", control, 405);
      step("missing", "GET", "/v1/missing", 404);
    }
    if (scenario !== "control") {
      step("anonymous", "GET", item, 401);
      step("loginA", "POST", session, 201, persona, persona);
      step("loginB", "POST", session, 201, other, other);
      step("lower", "POST", item, 422, persona, 0);
      step("upper", "POST", item, 422, persona, 101);
      const reverse = lines[offset]?.step === "createB";
      const a = step(
        reverse ? "createB" : "createA",
        "POST",
        item,
        0,
        persona,
        value,
      );
      const b = step(
        reverse ? "createA" : "createB",
        "POST",
        item,
        0,
        persona,
        value,
      );
      if (a && b && [a.status, b.status].sort().join() !== "200,201")
        faults.push("create.idempotency");
      step("conflict", "POST", item, 409, persona, 1 + (value % 100));
      step("read", "GET", item, 200, persona);
      step("isolated", "GET", item, 404, other);
      step("remove", "DELETE", item, 204, persona);
      step("absent", "GET", item, 404, persona);
      step("logoutA", "DELETE", session, 204, persona);
      step("logoutB", "DELETE", session, 204, other);
      step("revoked", "GET", item, 401, persona);
      step("renew", "POST", session, 201, "renewed", persona);
      step("endRenewed", "DELETE", session, 204, "renewed");
    }
    if (lines.length !== offset) missing.push("observation-count");
    if (scenario !== "all")
      missing.push(scenario === "control" ? "session" : "control");
    const status = faults.length
      ? "VIOLATED"
      : missing.length
        ? "INCONCLUSIVE"
        : "VERIFIED";
    return { ...details, status, faults, missing, observations: lines.length };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { rules, status: "NOT_EXECUTED", reason: "Missing evidence" };
    return {
      rules,
      status: "BLOCKED",
      reason: "Invalid evidence path, format, version or digest",
    };
  }
}
