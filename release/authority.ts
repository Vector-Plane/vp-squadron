// Who may release what. This module runs in the privileged publishing job, so
// it uses only Node built-ins and system tools: no installed package and no
// compiled module. Nothing here writes a record or a signature.
// Anyone who can change this file on main can remove these checks. That is why
// the signed record is also published, so people can check it elsewhere.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const base = dirname(fileURLToPath(import.meta.url));
export const root = dirname(base);

export const requiredGates = [
  "clean-reviewed-source-revision",
  "reproducible-build-and-provenance",
  "platform-install-upgrade-rollback-removal",
  "dependency-advisory-and-license-review",
  "trusted-signatures-and-revocation",
  "independent-verification",
  "explicit-owner-authorization",
];
export const tagForm = /^v(3\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const namespace = "squadron-release";
const keyType = "sk-ssh-ed25519@openssh.com";
const owner = "owner";
const longest = 30 * 86400000;
const hash = /^[a-f0-9]{64}$/;
const person = /^[a-z0-9][a-z0-9-]{0,38}$/;

export class Refusal extends Error {}
export function need(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Refusal(reason);
}
export const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
export function readFile(file: string, limit = 1 << 20) {
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (!found) return null;
  need(found.isFile() && found.size <= limit, "Unsupported release file");
  return readFileSync(file);
}
export function readJson(file: string) {
  const bytes = readFile(file, 16 << 20);
  need(bytes, "Missing release file");
  return JSON.parse(bytes.toString());
}
const same = (value: unknown, keys: string[]) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  JSON.stringify(Object.keys(value).sort()) ===
    JSON.stringify([...keys].sort());
const date = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value);
const today = () => new Date().toISOString().slice(0, 10);

export function git(...args: string[]) {
  const result = spawnSync("/usr/bin/git", ["--no-optional-locks", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 20000,
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

// CLOSED builds unsigned development candidates. OPEN also needs a signed
// record for the exact files. Anything between the two is refused.
export function policyState(policy: any): "CLOSED" | "OPEN" {
  need(
    policy?.version === 1 &&
      policy.r2?.enabled === false &&
      policy.r2.bucket === null &&
      policy.r2.credentials === null &&
      Array.isArray(policy.gates) &&
      policy.gates.every(
        (gate: unknown) =>
          typeof gate === "string" && /^[a-z-]{5,65}$/.test(gate),
      ) &&
      new Set(policy.gates).size === policy.gates.length &&
      requiredGates.every((gate) => policy.gates.includes(gate)),
    "Remote or signed release policy unavailable",
  );
  if (
    policy.channel === "development" &&
    policy.signature === "UNSIGNED" &&
    policy.publish === false
  )
    return "CLOSED";
  need(
    policy.channel === "release" &&
      policy.signature === "ATTESTED" &&
      policy.publish === true,
    "Remote or signed release policy unavailable",
  );
  return "OPEN";
}

export interface ReleaseRecord {
  version: 1;
  tag: string;
  channel: "preview" | "stable";
  revision: string;
  artifacts: Record<string, string>;
  publishBefore: string;
  gates: {
    id: string;
    status: "PASSED";
    evidenceSha256: string;
    by: string;
    at: string;
  }[];
}
// The files whose bytes do not depend on the commit that holds the record.
export const packages = (version: string) => [
  "LICENSE.md",
  "THIRD-PARTY-NOTICES.txt",
  "sbom.cdx.json",
  "squadron-" + version + "-linux-x64.tar.gz",
  "squadron_" + version + "_amd64.deb",
  "vectorplane-squadron-" + version + ".tgz",
];

// OpenSSH allowed_signers, limited to one plain form per line. Only keys that
// live in a security device are accepted. One person is named "owner".
function reviewers() {
  const bytes = readFile(join(base, "reviewers"), 16384);
  need(bytes, "No release reviewers");
  const keys = new Map<string, string>();
  for (const line of bytes.toString().split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const found =
      /^([a-z0-9][a-z0-9-]{0,38}) namespaces="squadron-release" (sk-ssh-ed25519@openssh\.com [A-Za-z0-9+/]{40,400}={0,2})$/.exec(
        line,
      );
    need(found, "Unsupported release reviewer");
    const [, name, key] = found;
    need(
      !keys.has(name!) && ![...keys.values()].includes(key!),
      "Each release reviewer needs one name and one key",
    );
    keys.set(name!, key!);
  }
  return { names: new Set(keys.keys()), digest: sha256(bytes), bytes };
}

// ssh-keygen accepts a signature made without touching the device, so the two
// flags are read here: a person was present (1) and entered the PIN (4). The
// flags are part of what the device signs. See PROTOCOL.sshsig and PROTOCOL.u2f
// in OpenSSH.
export function confirmedByPerson(armored: string) {
  const text =
    /^-----BEGIN SSH SIGNATURE-----\n([A-Za-z0-9+/=\n]+)\n-----END SSH SIGNATURE-----\n?$/.exec(
      armored,
    )?.[1];
  if (!text) return false;
  const blob = Buffer.from(text, "base64");
  const reader = (bytes: Buffer, start = 0) => {
    let at = start;
    const take = (size: number) => {
      need(size <= bytes.length - at, "Unsupported release signature");
      return bytes.subarray(at, (at += size));
    };
    return {
      take,
      field: () => take(take(4).readUInt32BE()),
      done: () => at === bytes.length,
    };
  };
  const outer = reader(blob);
  if (
    outer.take(6).toString() !== "SSHSIG" ||
    outer.take(4).readUInt32BE() !== 1
  )
    return false;
  // Public key, namespace, reserved and hash. ssh-keygen checks the values.
  for (let i = 0; i < 4; i++) outer.field();
  const inner = reader(outer.field());
  if (!outer.done() || inner.field().toString() !== keyType) return false;
  inner.field();
  const flags = inner.take(1)[0]!;
  inner.take(4);
  return inner.done() && (flags & 1) === 1 && (flags & 4) === 4;
}

function signed(file: string, name: string) {
  const signature = file + "." + name + ".sig";
  const armored = readFile(signature, 16384);
  if (!armored || !confirmedByPerson(armored.toString())) return false;
  const result = spawnSync(
    "/usr/bin/ssh-keygen",
    [
      ...["-Y", "verify", "-f", join(base, "reviewers"), "-I", name],
      ...["-n", namespace, "-s", signature],
    ],
    { input: readFileSync(file), timeout: 20000 },
  );
  return result.status === 0;
}

function readRecord(tag: string, gates: string[]): ReleaseRecord | null {
  need(tagForm.test(tag), "Unsupported release tag");
  const file = join(base, "records", tag + ".json");
  const bytes = readFile(file, 65536);
  if (!bytes) return null;
  const record: ReleaseRecord = JSON.parse(bytes.toString());
  // One spelling only. A repeated key would show a person one value and give
  // the tools another.
  need(
    bytes.toString() === JSON.stringify(record, null, 2) + "\n",
    "The release record is not in the standard format",
  );
  const files = packages(tag.slice(1));
  need(
    same(record, [
      "version",
      "tag",
      "channel",
      "revision",
      "artifacts",
      "publishBefore",
      "gates",
    ]) &&
      record.version === 1 &&
      record.tag === tag &&
      ["preview", "stable"].includes(record.channel) &&
      /^[a-f0-9]{40}$/.test(record.revision) &&
      same(record.artifacts, files) &&
      files.every((name) => hash.test(record.artifacts[name]!)) &&
      date(record.publishBefore) &&
      Array.isArray(record.gates),
    "Invalid release record",
  );
  need(
    record.gates.length === gates.length &&
      new Set(record.gates.map((gate) => gate?.id)).size === gates.length &&
      record.gates.every(
        (gate) =>
          same(gate, ["id", "status", "evidenceSha256", "by", "at"]) &&
          gates.includes(gate.id) &&
          gate.status === "PASSED" &&
          hash.test(gate.evidenceSha256) &&
          person.test(gate.by) &&
          date(gate.at) &&
          gate.at <= today(),
      ),
    "Release record without every gate passed",
  );
  const oldest = Math.min(...record.gates.map((gate) => Date.parse(gate.at)));
  need(
    Date.parse(record.publishBefore) - oldest <= longest,
    "Release record valid for more than 30 days",
  );
  const by = (id: string) => record.gates.find((gate) => gate.id === id)!.by;
  need(
    by("explicit-owner-authorization") === owner,
    "Only the owner can authorize a release",
  );
  need(
    by("independent-verification") !== by("clean-reviewed-source-revision") &&
      by("independent-verification") !== by("explicit-owner-authorization"),
    "Independent verification needs a different person",
  );
  const { names } = reviewers();
  const people = new Set(record.gates.map((gate) => gate.by));
  need(
    [...people].every((name) => names.has(name) && signed(file, name)),
    "Every person in the release record must sign it",
  );
  return record;
}

export const withdrawnReasons = ["SECURITY", "BROKEN", "LEGAL", "MISTAKE"];
export interface Withdrawal {
  tag: string;
  reason: string;
  at: string;
  replacement: string | null;
}
export function withdrawals(
  list = readJson(join(base, "withdrawn.json")),
): Withdrawal[] {
  need(
    same(list, ["version", "releases"]) &&
      list.version === 1 &&
      Array.isArray(list.releases) &&
      list.releases.every(
        (row: Withdrawal) =>
          same(row, ["tag", "reason", "at", "replacement"]) &&
          tagForm.test(row.tag) &&
          withdrawnReasons.includes(row.reason) &&
          date(row.at) &&
          (row.replacement === null ||
            (tagForm.test(row.replacement) && row.replacement !== row.tag)),
      ) &&
      new Set(list.releases.map((row: Withdrawal) => row.tag)).size ===
        list.releases.length,
    "Invalid list of withdrawn releases",
  );
  return list.releases;
}

// The signed record for a tag, or null. A closed policy approves nothing.
export function recordFor(tag: string) {
  const policy = readJson(join(base, "policy.json"));
  return policyState(policy) === "OPEN" ? readRecord(tag, policy.gates) : null;
}

// The record, its signatures and the list of people. They are published too, so
// anyone can check them with a list of people that did not come from GitHub.
export function proof(tag: string, record: ReleaseRecord) {
  const name = tag + ".json";
  const people = [...new Set(record.gates.map((gate) => gate.by))].sort();
  return new Map(
    [name, ...people.map((person) => name + "." + person + ".sig")]
      .map((file) => [file, join(base, "records", file)])
      .concat([["reviewers", join(base, "reviewers")]])
      .map(([file, path]) => {
        const bytes = readFile(path!, 65536);
        need(bytes, "Missing release file");
        return [file!, { bytes, path: path! }];
      }),
  );
}

// A tag can wait days for a person. What main says now also counts, so closing
// the policy or withdrawing a version there stops a release that waits.
function onMain(name: string) {
  const text = git("show", "refs/remotes/origin/main:release/" + name);
  need(text, "The main branch is unavailable");
  return JSON.parse(text);
}

// Every reason that keeps a tag from being published. Empty means authorized.
export function blockers(tag: string, built?: Record<string, string>) {
  const reasons: string[] = [];
  const policy = readJson(join(base, "policy.json"));
  if ([policy, onMain("policy.json")].some((p) => policyState(p) === "CLOSED"))
    reasons.push("POLICY_CLOSED");
  const withdrawn = [
    ...withdrawals(),
    ...withdrawals(onMain("withdrawn.json")),
  ];
  if (withdrawn.some((row) => row.tag === tag)) reasons.push("WITHDRAWN");
  const record = readRecord(tag, policy.gates);
  if (!record) reasons.push("RECORD_MISSING");
  else {
    if (record.publishBefore < today()) reasons.push("RECORD_EXPIRED");
    // Only the record and its signatures may come after the reviewed commit.
    const changed =
      git("merge-base", "--is-ancestor", record.revision, "HEAD") === null
        ? null
        : git(
            ...["diff", "--no-ext-diff", "--no-renames", "--name-only"],
            ...[record.revision, "HEAD", "--"],
          );
    const own = "release/records/" + tag + ".json";
    if (
      changed === null ||
      changed
        .split("\n")
        .some((name) => name && name !== own && !name.startsWith(own + "."))
    )
      reasons.push("SOURCE_NOT_APPROVED");
    if (
      built &&
      Object.entries(record.artifacts).some(
        ([name, sha]) => built[name] !== sha,
      )
    )
      reasons.push("FILES_NOT_APPROVED");
  }
  return { reasons, record };
}

// The digest of the reviewer list is also kept in the GitHub environment. It
// catches a list that changed by mistake or in a commit alone. It does not stop
// a person or an agent who can also change the settings of the repository.
export function anchored(expected: string | undefined) {
  need(
    expected && hash.test(expected) && reviewers().digest === expected,
    "The reviewer list differs from the protected environment",
  );
}

export async function run(action: () => unknown) {
  try {
    console.log(JSON.stringify(await action(), null, 2));
  } catch (error) {
    // Only messages written here are shown. Others can carry private detail.
    const reason =
      error instanceof Refusal
        ? error.message
        : "Check arguments, files and network access";
    console.log(JSON.stringify({ status: "BLOCKED", reason }));
    process.exitCode = 2;
  }
}
