import { Ajv } from "ajv";
import { createPublicKey, verify } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import semver from "semver";
import { homes } from "../config/local.js";
import { parseDocument } from "yaml";
import { check, digest, pkg, safe } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import {
  handle,
  type ExchangeIndex,
  type RegistryPort,
  type Root,
  type Target,
} from "./sdk.js";

const ajv = new Ajv({ strict: true });
export function schema<T>(kind: "trust" | "index" | "pack") {
  return ajv.compile<T>(
    JSON.parse(
      readFileSync(
        safe(pkg, "schemas/exchange-" + kind + ".schema.json"),
        "utf8",
      ),
    ),
  );
}
const trust = schema<{ version: number; registries: Root[] }>("trust"),
  index = schema<ExchangeIndex>("index");

export function bounded(path: string, max = 65536) {
  const f = statSync(path);
  check(
    f.isFile() && f.size > 0 && f.size <= max,
    "Exchange document size or type rejected",
  );
  const bytes = readFileSync(path);
  check(bytes.length <= max, "Exchange document exceeds byte limit");
  // The verifier must authenticate the very bytes the parser saw. The signed
  // envelope, roots, signature array and local packs are all closed schemas.
  const doc = parseDocument(
    new TextDecoder("utf8", { fatal: true }).decode(bytes),
    {
      uniqueKeys: true,
      stringKeys: true,
      prettyErrors: false,
      resolveKnownTags: false,
    },
  );
  check(
    !doc.errors.length && !doc.warnings.length,
    "Unsafe or invalid Exchange YAML (duplicate key, tag or syntax)",
  );
  const value: unknown = doc.toJS({ maxAliasCount: 0 });
  return { bytes, value };
}

export function roots() {
  const path = safe(homes().config, "exchange.yaml");
  if (!existsSync(path)) return [];
  const s = statSync(path);
  check(
    process.getuid && s.uid === process.getuid() && !(s.mode & 0o077),
    "Operator-owned 0600 trust file required",
  );
  const { value } = bounded(path);
  check(trust(value), "Invalid Exchange trust configuration");
  const names = new Set([
    "squadron",
    "vectorplane",
    "official",
    "local",
    "bundled",
    "packs",
  ]);
  const reserved = new Set(names);
  for (const root of value.registries) {
    check(
      root.keys.length >= root.threshold && !reserved.has(root.origin),
      "Invalid threshold or reserved origin",
    );
    check(
      value.registries.filter((r) => r.origin === root.origin).length === 1,
      "Duplicate origin",
    );
    for (const n of root.namespaces) {
      check(!names.has(n), "Duplicate or reserved namespace");
      names.add(n);
    }
  }
  return value.registries;
}

export class FileRegistry implements RegistryPort {
  constructor(private readonly project: string) {}
  read(root: Root) {
    const dir = safe(this.project, ".squadron/exchange/" + root.origin);
    const { bytes, value } = bounded(safe(dir, "targets.yaml"), 131072);
    const { value: signatures } = bounded(safe(dir, "signatures.yaml"), 2048);
    check(
      Array.isArray(signatures) && signatures.length === root.keys.length,
      "Expected detached signatures in pinned key order",
    );
    let signers = 0;
    for (const [i, encoded] of root.keys.entries()) {
      const key = createPublicKey({
        key: Buffer.from(encoded, "base64"),
        type: "spki",
        format: "der",
      });
      check(
        key.asymmetricKeyType === "ed25519" &&
          key.export({ type: "spki", format: "der" }).toString("base64") ===
            encoded,
        "Noncanonical trust key",
      );
      const sig = signatures[i];
      if (sig === null) continue;
      check(
        typeof sig === "string" && /^[A-Za-z0-9+/]{86}==$/.test(sig),
        "Invalid signature encoding",
      );
      const decoded = Buffer.from(sig, "base64");
      if (
        decoded.toString("base64") === sig &&
        verify(null, bytes, key, decoded)
      )
        signers++;
    }
    check(signers >= root.threshold, "Registry signature threshold failed");
    check(
      index(value) && value.origin === root.origin,
      "Invalid signed release schema or origin",
    );
    const expires = Date.parse(value.expires);
    check(
      expires > Date.now() &&
        expires - Date.now() <= 31 * 86400000 &&
        new Date(expires).toISOString() ===
          value.expires.replace(/:(\d{2})Z$/, ":$1.000Z"),
      "Expired snapshot or validity window exceeds 31 days",
    );
    const seen = new Set<string>();
    for (const p of value.releases) {
      check(
        root.namespaces.includes(p.id.split(".")[0]),
        "Namespace not delegated to this registry",
      );
      check(
        semver.valid(p.version) === p.version &&
          (!semver.prerelease(p.version) || p.channel !== "stable"),
        "Invalid version or prerelease on stable channel",
      );
      check(!seen.has(handle(p)), "Duplicate release identity");
      seen.add(handle(p));
    }
    return { index: value, digest: digest(bytes), signers };
  }
}

export const catalogPath = (origin: string) =>
  "exchange/catalog/" + origin + ".yaml";
export interface Receipt {
  origin: string;
  sequence: number;
  expires: string;
  digest: string;
  signers: number;
  rootHash: string;
  namespaces: string[];
  revoked: string[];
  targets: Target[];
  history: Target[];
}
export function receipts(db: Journal) {
  const rows: Receipt[] = [];
  for (const [path, r] of db.records) {
    if (!path.startsWith("exchange/catalog/")) continue;
    check(
      r.kind === "Operation" &&
        path === catalogPath(r.spec.origin) &&
        Array.isArray(r.spec.history) &&
        Array.isArray(r.spec.revoked),
      "Invalid Exchange receipt",
    );
    rows.push(r.spec as Receipt);
  }
  return rows;
}

export function preview(
  db: Journal,
  root: Root,
  port: RegistryPort = new FileRegistry(db.root),
): Receipt {
  const next = port.read(root),
    { origin, sequence, expires, releases, revoked } = next.index;
  const all = receipts(db),
    prior = all.find((row) => row.origin === origin);
  check(!prior || sequence >= prior.sequence, "Registry sequence rollback");
  check(
    !prior || sequence > prior.sequence || next.digest === prior.digest,
    "Registry sequence equivocation",
  );
  const history = new Map((prior?.history ?? []).map((t) => [handle(t), t]));
  for (const r of all)
    if (r.origin !== origin)
      check(
        !r.namespaces.some((n) => root.namespaces.includes(n)),
        "Namespace transfer requires independent review",
      );
  for (const t of releases) {
    const prev = history.get(handle(t));
    check(
      !prev || (prev.digest === t.digest && prev.size === t.size),
      "Immutable digest or size conflict",
    );
    history.set(handle(t), t);
  }
  // A delegation can only retire its own previously identified targets.
  const known = new Set([...history.values()].map((t) => t.digest));
  check(
    revoked.every((d) => known.has(d)),
    "Revocation outside previously identified releases",
  );
  const retired = Array.from(
    new Set([...(prior?.revoked ?? []), ...revoked]),
  ).sort();
  check(
    history.size <= 2048 && retired.length <= 2048,
    "Registry history limit needs a reviewed migration",
  );
  return {
    origin,
    sequence,
    expires,
    digest: next.digest,
    signers: next.signers,
    rootHash: digest(JSON.stringify(root)),
    namespaces: Array.from(
      new Set([...(prior?.namespaces ?? []), ...root.namespaces]),
    ).sort(),
    targets: releases,
    history: [...history.values()],
    revoked: retired,
  };
}
