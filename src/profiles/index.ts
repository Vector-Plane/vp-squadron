import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { load } from "../domain/record.js";
import { check, pkg } from "../policies/files.js";

const ajv = new Ajv({ strict: true });
const validator = (name: string) =>
  ajv.compile(
    JSON.parse(readFileSync(pkg + "schemas/" + name + ".schema.json", "utf8")),
  );
const catalogCheck = validator("profile"),
  settingsCheck = validator("setup");
export type Settings = {
  version: 1;
  profile: string;
  workspace: string;
  integration: "manual" | "repository";
  storage: "local";
  port: number;
  documentation: "offline" | "reviewed";
  retentionDays: number;
  parallel: number;
  attempts: number;
  wallMs: number;
  paid: false;
  telemetry: false;
};
type Profile = {
  id: string;
  status: "LOCAL" | "BLOCKED";
  requires: string;
  network: "disabled" | "opt-in";
  service: "loopback" | "disabled";
  parallel: number;
};
const source = load(pkg + "config/operations/profiles.yaml");
check(catalogCheck(source), "Invalid operational profile registry");
export const profiles = (source as { profiles: Profile[] }).profiles;
check(new Set(profiles.map((x) => x.id)).size === 7, "Duplicate profile");
export function profile(name: string) {
  const v = profiles.find((x) => x.id === name);
  check(v, "Unknown profile. Use profiles list.");
  return v;
}
export function validate(v: unknown): Settings {
  check(
    settingsCheck(v),
    "Invalid setup. Check schemas/setup.schema.json. Tokens, arbitrary paths and unknown settings are forbidden.",
  );
  const c = v as Settings,
    p = profile(c.profile);
  check(p.status === "LOCAL", "Unsupported profile. " + p.requires);
  check(
    (c.documentation === "offline" || p.network === "opt-in") &&
      c.parallel <= p.parallel,
    "Network or concurrency exceeds the profile ceiling",
  );
  return c;
}
export function defaults(name = "STANDALONE") {
  const base = load(pkg + "config/operations/default.yaml");
  return validate({ ...base, profile: name });
}
export function plan(c: Settings, name = c.profile) {
  const p = profile(name);
  return {
    version: 1,
    profile: name,
    status: p.status === "BLOCKED" ? "BLOCKED" : "PREVIEW",
    requires: p.requires,
    scope: "one OS account",
    storage: "product SQLite and private user directories",
    remote: "BLOCKED",
    target: p.service === "loopback" ? "127.0.0.1" : "DISABLED",
    port: p.service === "loopback" ? c.port : null,
    outbound:
      p.network === "opt-in" && c.documentation === "reviewed"
        ? "reviewed documentation with explicit request"
        : "disabled",
    authentication: "local OS access and temporary browser pairing",
    telemetry: "local-only",
    parallel: Math.min(c.parallel, p.parallel),
    paidBudget: 0,
    billing: "UNKNOWN",
    retentionReviewDays: c.retentionDays,
    prerequisites: [
      "Node 24.14+ within 24.x",
      "Private writable storage",
      "Reviewed packages and local backup",
    ],
    recovery: [
      "Verify backup digest and policy",
      "Restore to an empty target",
      "Check source fingerprint and pending effects",
    ],
    rollback:
      "Restore a compatible reviewed package and retain original history",
    authorization: "Deployment and external access require separate approval",
  };
}
export function limits(c: Settings) {
  return {
    profile: c.profile,
    maxParallel: c.parallel,
    maxAttempts: c.attempts,
    maxWallMs: c.wallMs,
    deny: [
      ...(["OFFLINE", "CI_CD"].includes(c.profile) ? ["live.share"] : []),
      ...(c.documentation === "offline" ? ["docs.refresh"] : []),
      ...(c.profile === "CI_CD"
        ? [
            "center.start",
            "host.configure",
            "git.stage",
            "git.commit",
            "plugin.activate",
          ]
        : []),
    ],
  };
}
