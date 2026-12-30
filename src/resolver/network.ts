import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { setTimeout as wait } from "node:timers/promises";
import type { IncomingHttpHeaders } from "node:http";
import ip from "ipaddr.js";
import { permitted } from "./catalog.js";

export class Blocked extends Error {}
export class Temporary extends Error {}
const delay = 500;
const limit = 2_000_000;
// Generic on purpose. A lookup must not name the product or the project.
const agent = "DocsResolver";
// Never echo an arbitrary ETag supplied in a handoff. A fresh process
// can use a parsed modification date, then learn the validator directly.
const observedTags = new Map<string, string>();
const robots = new Map<string, { body: string; until: number }>();
const next = new Map<string, number>();
type Response = { body: string; code: number; headers: IncomingHttpHeaders };

// Resolve A only. Pin one validated IPv4 address for the connection and keep
// the original TLS server name and Host. Reject mixed or mapped answers.
export function publicAddress(address: string) {
  return (
    ip.IPv4.isValidFourPartDecimal(address) &&
    ip.IPv4.parse(address).range() === "unicast"
  );
}
async function receive(
  url: URL,
  headers: Record<string, string> = {},
): Promise<Response> {
  const now = Date.now();
  await wait(Math.max(0, (next.get(url.hostname) ?? now) - now));
  const dns = new Resolver({ tries: 1, timeout: 2000 });
  const addresses = await dns.resolve4(url.hostname);
  if (!addresses.length || !addresses.every(publicAddress))
    throw new Blocked("Public IPv4 required");
  next.set(url.hostname, Date.now() + delay);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: addresses[0],
        port: 443,
        path: url.pathname,
        method: "GET",
        servername: url.hostname,
        agent: false,
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(6000),
        maxHeaderSize: 32768,
        headers: {
          Host: url.hostname,
          "User-Agent": agent + "/1.0",
          "Accept-Encoding": "identity",
          ...headers,
        },
      },
      (res) => {
        const code = res.statusCode ?? 0;
        res.once("error", reject);
        // RFC 9309 §2.3.1.3. A missing robots file has no directives.
        // Authentication errors and throttling still fail closed.
        if (url.pathname === "/robots.txt" && code === 404) {
          res.destroy();
          resolve({
            code: 200,
            body: "",
            headers: { "content-type": "text/plain" },
          });
          return;
        }
        if (code === 304) {
          res.resume();
          resolve({ code, body: "", headers: res.headers });
          return;
        }
        if (code !== 200) {
          res.destroy();
          reject(
            code >= 500 && !res.headers["retry-after"]
              ? new Temporary("Service unavailable")
              : new Blocked(
                  "HTTP " + code + " refused, no redirects or credentials",
                ),
          );
          return;
        }
        if (
          (res.headers["content-encoding"] ?? "identity") !== "identity" ||
          !/^text\/(?:plain|html)(?:;|$)/i.test(
            res.headers["content-type"] ?? "",
          )
        ) {
          res.destroy();
          reject(new Blocked("Disallowed content encoding or media type"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (data: Buffer) => {
          size += data.length;
          if (size > limit) {
            reject(new Blocked("Resource exceeds byte budget"));
            res.destroy();
            return;
          }
          chunks.push(data);
        });
        res.on("end", () => {
          if (!res.complete) return reject(new Temporary("Truncated response"));
          try {
            resolve({
              body: new TextDecoder("utf-8", { fatal: true }).decode(
                Buffer.concat(chunks),
              ),
              headers: res.headers,
              code,
            });
          } catch {
            reject(new Blocked("Invalid text encoding"));
          }
        });
      },
    );
    req.once("error", reject);
    req.end();
  });
}
// Conservative subset: honor every relevant disallow (even if an Allow
// directive is more specific), reject unsupported path syntax and delays.
export function robotAllows(body: string, path: string) {
  let group: string[] = [],
    seenRule = false;
  for (const line of body.split(/\r\n?|\n/)) {
    const raw = line.split("#")[0].trim();
    if (!raw) continue;
    const i = raw.indexOf(":");
    if (i <= 0) return false;
    const key = raw.slice(0, i).toLowerCase().trim(),
      v = raw.slice(i + 1).trim();
    if (key === "user-agent") {
      if (seenRule) group = [];
      seenRule = false;
      group.push(v.toLowerCase());
      continue;
    }
    seenRule = true;
    if (!group.some((g) => g === "*" || agent.toLowerCase().includes(g)))
      continue;
    if (key === "crawl-delay" && !(Number(v) <= delay / 1000)) return false;
    if (
      key === "disallow" &&
      v &&
      (v.includes("%") || path.startsWith(v.split(/[*$]/)[0]))
    )
      return false;
  }
  return true;
}
export interface Validation {
  etag?: string;
  modified?: string;
}
export function validators(headers: IncomingHttpHeaders): Validation {
  const etag = headers.etag,
    last = headers["last-modified"];
  return {
    ...(typeof etag === "string" && /^(?:W\/)?"[a-fA-F0-9-]{1,80}"$/.test(etag)
      ? { etag }
      : {}),
    ...(typeof last === "string" &&
    Number.isFinite(Date.parse(last)) &&
    new Date(last).toUTCString() === last
      ? { modified: last }
      : {}),
  };
}
// Conservative shared-cache lifetime, bounded by the smaller local limit.
// A 304 carries forward the prior lifetime only if no new cache policy is sent.
export function lifetime(headers: IncomingHttpHeaders, fallback = 86400) {
  const directives = headers["cache-control"] ?? "";
  if (/no-cache|no-store|private/i.test(directives)) return 0;
  const ages = directives
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^max-age\b/i.test(x));
  if (ages.length > 1) return 0;
  const value = ages.length
    ? /^max-age\s*=\s*(?:"(\d+)"|(\d+))$/i.exec(ages[0])
    : null;
  if (ages.length && !value) return 0;
  let ttl = value ? Number(value[1] ?? value[2]) : fallback;
  const age = headers.age ?? "0";
  if (!/^\d+$/.test(age)) return 0;
  const apparent = headers.date
    ? Math.max(0, (Date.now() - Date.parse(headers.date)) / 1000)
    : 0;
  if (headers.expires && !value)
    ttl = Math.min(
      ttl,
      (Date.parse(headers.expires) -
        (headers.date ? Date.parse(headers.date) : Date.now())) /
        1000,
    );
  const result = Math.floor(
    Math.min(86400, ttl) - Math.max(Number(age), apparent),
  );
  return Number.isFinite(result) ? Math.max(0, result) : 0;
}
export function restricted(body: string) {
  return (
    /<meta\b[^>]*(?:noarchive|noindex|nosnippet)/i.test(body) ||
    [...body.matchAll(/<meta\b[^>]*>/gi)].some(
      ([tag]) =>
        /\bname\s*=\s*["']?robots\b/i.test(tag) && /\bnone\b/i.test(tag),
    )
  );
}
async function fetchResource(ref: string, prior?: Validation) {
  if (!permitted(ref)) throw new Blocked("Unapproved source");
  const url = new URL(ref),
    rules = robots.get(url.origin);
  let body = rules?.body;
  if (!rules || rules.until < Date.now()) {
    const policy = await receive(new URL("/robots.txt", url));
    if (
      policy.code !== 200 ||
      !/^text\/plain/i.test(policy.headers["content-type"] ?? "")
    )
      throw new Blocked("Cannot verify robots policy");
    body = policy.body;
    if (
      !/no-store|no-cache|private/i.test(policy.headers["cache-control"] ?? "")
    )
      robots.set(url.origin, {
        body,
        until: Date.now() + Math.min(60, lifetime(policy.headers)) * 1000,
      });
  }
  if (!robotAllows(body ?? "", url.pathname))
    throw new Blocked("Robots policy or crawl delay");
  const condition = validators({
    etag: prior?.etag === observedTags.get(ref) ? prior?.etag : undefined,
    "last-modified": prior?.modified,
  });
  const response = await receive(
    url,
    condition.etag
      ? { "If-None-Match": condition.etag }
      : condition.modified
        ? { "If-Modified-Since": condition.modified }
        : {},
  );
  if (response.code === 304 && !condition.etag && !condition.modified)
    throw new Blocked("Unsolicited conditional response");
  if (
    /no-store|private/i.test(response.headers["cache-control"] ?? "") ||
    /noindex|noarchive|nosnippet|none/i.test(
      String(response.headers["x-robots-tag"] ?? ""),
    ) ||
    restricted(response.body)
  )
    throw new Blocked("Retention restricted");
  const tag = validators(response.headers).etag;
  if (tag) observedTags.set(ref, tag);
  return response;
}
// Single bounded lane across domains. No concurrent crawls or automatic
// credential prompts. Cross-process coordination belongs to the Maestro.
let lane: Promise<unknown> = Promise.resolve();
export function fetchOfficial(
  url: string,
  prior?: Validation,
): Promise<Response> {
  const task = lane.then(async () => {
    try {
      return await fetchResource(url, prior);
    } catch (error) {
      if (!(error instanceof Temporary)) throw error;
      await wait(1000);
      return fetchResource(url, prior);
    }
  });
  lane = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}
