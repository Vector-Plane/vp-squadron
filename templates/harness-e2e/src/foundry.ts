import axios from "axios";
import { parseArgs } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, lstatSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { stringify } from "yaml";
const hash = (body: Buffer) => createHash("sha256").update(body).digest("hex");

async function observe() {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      execute: { type: "boolean" },
      "run-id": { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });
  const id = values["run-id"] ?? randomUUID(),
    port = Number(values.port ?? 4319);
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,55}$/.test(id) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  )
    throw Error("Invalid run or port");
  const journey = [
    ["GET", "/"],
    ["GET", "/app.js"],
    ["GET", "/health"],
    ["GET", "/ready"],
    ["POST", "/ready"],
    ["GET", "/missing"],
    ["GET", "/ready"],
  ] as const;
  if (!values.execute || values["dry-run"])
    return console.log(JSON.stringify({ id, port, journey }));
  if (!lstatSync("evidence", { throwIfNoEntry: false }))
    mkdirSync("evidence", { mode: 0o700 });
  if (!lstatSync("evidence").isDirectory())
    throw Error("Unsafe evidence directory");
  const dest = "evidence/" + id;
  mkdirSync(dest, { mode: 0o700 });
  const start = new Date().toISOString(),
    signal = AbortSignal.timeout(10000);
  const rows = [];
  const client = axios.create({
    baseURL: "http://127.0.0.1:" + port,
    allowAbsoluteUrls: false,
    proxy: false,
    maxRedirects: 0,
    validateStatus: () => true,
    timeout: 1200,
    maxContentLength: 65536,
    responseType: "arraybuffer",
    signal,
  });
  for (const [method, path] of journey) {
    const correlation = randomUUID(),
      at = new Date().toISOString(),
      t = performance.now();
    const request = { method, path, correlation, at };
    try {
      const r = await client.request({
        method,
        url: path,
        headers: { "X-Correlation-ID": correlation },
      });
      const selected = (key: string) =>
        String(r.headers[key] ?? "")
          .replace(/[^a-zA-Z0-9 ./;=_-]/g, "")
          .slice(0, 80);
      rows.push({
        ...request,
        ms: performance.now() - t,
        status: r.status,
        sha256: hash(r.data),
        bytes: r.data.length,
        echo: hash(Buffer.from(selected("x-correlation-id"))),
        media: selected("content-type"),
        cache: selected("cache-control"),
        sniff: selected("x-content-type-options"),
        outcome: "COLLECTED",
      });
    } catch (e) {
      rows.push({
        ...request,
        ms: performance.now() - t,
        outcome: "TRANSPORT_ERROR",
        code: axios.isAxiosError(e) ? e.code : "UNKNOWN",
      });
    }
    if (signal.aborted) break;
    await wait(100);
  }
  const manifest = {
    version: "foundry-http-v1",
    id,
    environment: "local",
    port,
    start,
    end: new Date().toISOString(),
    rows,
  };
  writeFileSync(dest + "/foundry.yaml", stringify(manifest), {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      id,
      observations: rows.length,
      transport: rows.map((r) => r.outcome),
    }),
  );
  if (signal.aborted || rows.some((r) => r.outcome === "TRANSPORT_ERROR"))
    process.exitCode = 2;
}
observe().catch(() => {
  console.error("Observation error. Inspect options and use a fresh run ID.");
  process.exitCode = 1;
});
