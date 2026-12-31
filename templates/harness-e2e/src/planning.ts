// Local operator only. Use a NEW disposable Squadron project for every campaign.
import axios from "axios";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, lstatSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
  options: {
    port: { type: "string" },
    execute: { type: "boolean" },
    "run-id": { type: "string" },
  },
});
const port = Number(opts.port),
  run = opts["run-id"];
if (!opts.execute) {
  console.log(
    JSON.stringify({
      campaign: "planning-v1",
      scope: "Fresh synthetic loopback project only",
      effects: [
        "Temporary local browser pairing",
        "Creates a sprint, work items and planning receipts",
        "No mission execution",
      ],
      usage:
        "--port 4359 --run-id NAME --execute < disposable/.squadron/workbench.key",
    }),
  );
  process.exit(0);
}
if (
  !run ||
  !/^[a-z0-9-]{1,48}$/.test(run) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
)
  throw Error("Invalid disposable scope");
process.umask(0o077);
mkdirSync("evidence", { recursive: true });
if (!lstatSync("evidence").isDirectory()) throw Error("Unsafe evidence path");
const folder = "evidence/" + run;
mkdirSync(folder);
const origin = "http://127.0.0.1:" + port;
const http = axios.create({
  baseURL: origin,
  maxRedirects: 0,
  maxContentLength: 1048576,
  proxy: false,
  timeout: 20000,
  validateStatus: () => true,
});
const start = new Date().toISOString(),
  rows: unknown[] = [];
let sequence = 0,
  session = "";
type Json = Record<string, unknown>;
async function observe(
  name: string,
  expected: Json,
  body?: Json,
  path = "/api/planning",
) {
  const correlation = randomUUID(),
    at = new Date().toISOString(),
    t = performance.now();
  try {
    const { data, status, headers } = await http.request({
      url: path,
      method: body ? "POST" : "GET",
      data: body,
      headers: {
        "X-Request-Id": correlation,
        Origin: origin,
        "X-Squadron": "1",
        ...(session ? { Authorization: "Bearer " + session } : {}),
      },
    });
    if (typeof data?.sequence === "number")
      sequence = Math.max(sequence, data.sequence);
    rows.push({
      name,
      at,
      correlation,
      ms: Math.round(performance.now() - t),
      expected,
      observed: {
        http: status,
        noStore: headers["cache-control"] === "no-store",
        sequence: data?.sequence ?? null,
        replayed: data?.replayed ?? null,
        items: data?.items?.length ?? null,
        sprints: data?.sprints?.length ?? null,
        points: data?.metrics?.points ?? null,
        ready:
          data?.items?.filter((v: Json) => v.state === "ready").length ?? null,
        events: data?.history?.length ?? null,
      },
    });
    return data;
  } catch {
    rows.push({
      name,
      at,
      correlation,
      ms: Math.round(performance.now() - t),
      expected,
      observed: { transport: "ERROR" },
    });
    return null;
  }
}
const send = (name: string, http: number, args: Json) =>
  observe(
    name,
    { http, noStore: true },
    { sequence, id: randomUUID(), ...args },
  );
await observe("P01-anonymous", { http: 401 });
const key = readFileSync(0, "utf8").trim();
if (!/^[a-f0-9]{64}$/.test(key))
  throw Error(
    "Use only the ephemeral pairing file from the disposable target.",
  );
const pair = await observe("P02-pair", { http: 200 }, { key }, "/api/pair");
session = pair?.session ?? "";
await observe("P03-initial", {
  http: 200,
  items: 0,
  sprints: 0,
  noStore: true,
});
const stale = sequence;
const sprint = {
  action: "sprint",
  key: "SP-1",
  title: "First sprint",
  start: "2026-12-20",
  end: "2026-12-31",
  capacity: 8,
  method: "scrum",
  id: randomUUID(),
  sequence,
};
await observe("P04-sprint", { http: 200, replayed: false }, sprint);
await observe("P05-replay", { http: 200, replayed: true, sequence }, sprint);
await observe(
  "P06-collision",
  { http: 409, sequence },
  { ...sprint, capacity: 9 },
);
const parent = {
  action: "create",
  key: "API",
  type: "feature",
  title: "List parcels",
  points: 3,
  sprint: "SP-1",
  depends: [],
};
await send("P07-stale", 409, { ...parent, sequence: stale });
await send("P08-writer", 200, parent);
await send("P09-missing", 409, { ...parent, key: "WEB", depends: ["NOPE"] });
await send("P10-cycle", 409, { ...parent, key: "WEB", depends: ["WEB"] });
await send("P11-subtask", 200, {
  ...parent,
  key: "WEB",
  parent: "API",
  depends: ["API"],
});
await send("P12-gate", 409, { action: "move", key: "API", to: "done" });
await send("P13-self-grade", 400, {
  action: "move",
  key: "API",
  to: "specification",
  approved: true,
});
for (const item of ["API", "WEB"])
  for (const to of ["specification", "planning", "ready"])
    await send("P14-" + item + "-" + to, 200, {
      action: "move",
      key: item,
      to,
    });
await send("P15-dependency", 409, {
  action: "move",
  key: "WEB",
  to: "in_progress",
});
await send("P16-start", 200, { action: "move", key: "API", to: "in_progress" });
await send("P17-review", 200, { action: "move", key: "API", to: "review" });
await send("P18-unqualified", 409, {
  action: "move",
  key: "API",
  to: "verification",
});
await send("P19-retro", 200, {
  action: "retro",
  key: "SP-1",
  note: "Review dependencies earlier",
});
await observe("P20-readback", {
  http: 200,
  points: 6,
  ready: 1,
  items: 2,
  sprints: 1,
  noStore: true,
});
const base = sequence;
await Promise.all(
  ["ONE", "TWO"].map((key) =>
    observe(
      "P21-race-" + key,
      { oneOf: [200, 409], group: "one mutation and one stale conflict" },
      { ...parent, key, sequence: base, id: randomUUID() },
    ),
  ),
);
await observe("P22-race-readback", {
  http: 200,
  items: 3,
  points: 9,
  noStore: true,
});
await observe("P23-logout", { http: 200 }, {}, "/api/logout");
await observe("P24-no-session", { http: 401 });
const envelope = {
  version: "planning-v1",
  environment: "disposable-loopback",
  node: process.version,
  start,
  end: new Date().toISOString(),
  rows,
};
writeFileSync(folder + "/planning.json", JSON.stringify(envelope, null, 2), {
  flag: "wx",
});
console.log(JSON.stringify({ run, count: rows.length }));
