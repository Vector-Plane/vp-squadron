import axios from "axios";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, lstatSync } from "node:fs";
import { stringify } from "yaml";
async function collect() {
  const { values: o } = parseArgs({
    options: {
      port: { type: "string" },
      execute: { type: "boolean" },
      "run-id": { type: "string" },
    },
  });
  const port = Number(o.port ?? 4320),
    run = o["run-id"] ?? randomUUID();
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^[a-z0-9-]{1,48}$/i.test(run)
  )
    throw Error("Invalid scope");
  if (!o.execute) {
    console.log(
      JSON.stringify({
        status: "PLAN",
        port,
        scope: "disposable local Control Center",
        effects: [
          "temporary pairing",
          "refresh installation registry",
          "logout",
        ],
      }),
    );
    return;
  }
  process.umask(0o077);
  mkdirSync("evidence", { recursive: true });
  if (!lstatSync("evidence").isDirectory())
    throw Error("Unsafe evidence directory");
  const out = "evidence/" + run;
  mkdirSync(out);
  const origin = "http://127.0.0.1:" + port;
  const key = readFileSync(0, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(key))
    throw Error("Supply temporary disposable pairing data on stdin");
  const http = axios.create({
    baseURL: origin,
    maxRedirects: 0,
    proxy: false,
    timeout: 6000,
    maxContentLength: 1048576,
    validateStatus: () => true,
  });
  const rows: unknown[] = [];
  let session = "";
  const start = new Date().toISOString();
  const observe = async (
    name: string,
    path: string,
    data?: object,
    requestOrigin = origin,
  ) => {
    const before = performance.now(),
      at = new Date().toISOString(),
      correlation = randomUUID();
    const headers: Record<string, string> = {
      "X-Squadron": "1",
      Origin: requestOrigin,
      "X-Request-Id": correlation,
    };
    if (session) headers.Authorization = "Bearer " + session;
    try {
      const response = await http.request({
        url: path,
        method: data ? "POST" : "GET",
        headers,
        data,
      });
      const body = response.data;
      rows.push({
        name,
        at,
        correlation,
        outcome: "COLLECTED",
        ms: performance.now() - before,
        status: response.status,
        cache: response.headers["cache-control"] ?? null,
        sequence: Number.isSafeInteger(body?.sequence) ? body.sequence : null,
        events: Array.isArray(body?.events) ? body.events.length : null,
        replayed: body?.replayed === true,
        phase:
          typeof body?.status === "string" && /^[A-Z_]{1,30}$/.test(body.status)
            ? body.status
            : null,
      });
      return body;
    } catch (e) {
      rows.push({
        name,
        at,
        correlation,
        ms: performance.now() - before,
        outcome:
          axios.isAxiosError(e) && e.code === "ECONNABORTED"
            ? "TIMED_OUT"
            : "TRANSPORT_ERROR",
      });
      return null;
    }
  };
  await observe("health", "/api/health");
  await observe("anonymous", "/api/state");
  await observe("origin", "/api/pair", {}, "http://127.0.0.1:1");
  const auth = await observe("pair", "/api/pair", { key });
  if (typeof auth?.session === "string" && /^[a-f0-9]{64}$/.test(auth.session))
    session = auth.session;
  const state = await observe("snapshot", "/api/state");
  const sequence = state?.sequence ?? 0;
  const payload = { action: "refresh", sequence, id: randomUUID() };
  await observe("refresh", "/api/action", payload);
  await observe("replay", "/api/action", payload);
  await observe("stale", "/api/action", { ...payload, id: randomUUID() });
  await observe("cursor", "/api/state?after=" + sequence);
  await observe("invalid", "/api/action", {
    ...payload,
    id: randomUUID(),
    workspace: "other",
  });
  await observe("logout", "/api/logout", {});
  await observe("ended", "/api/state");
  writeFileSync(
    out + "/center.yaml",
    stringify({
      version: "center-v1",
      run,
      start,
      end: new Date().toISOString(),
      rows,
    }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  console.log(JSON.stringify({ run, observations: rows.length }));
}
collect().catch(() => {
  console.error(
    "Could not collect local observations. Check the run ID, ephemeral input and evidence path.",
  );
  process.exitCode = 1;
});
