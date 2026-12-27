import axios from "axios";
import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { appendFileSync } from "node:fs";

export interface Plan {
  port: number;
  scenario: string;
  seed: number;
  concurrency: number;
  rate: number;
  deadline: number;
  persona: string;
}

const digest = (id: string) => createHash("sha256").update(id).digest("hex");
const choice = (value: unknown, allowed: string[]) =>
  typeof value === "string" && allowed.includes(value) ? value : null;

export async function collect(plan: Plan, file: string, resource: string) {
  const client = axios.create({
    baseURL: "http://127.0.0.1:" + plan.port,
    proxy: false,
    maxRedirects: 0,
    validateStatus: () => true,
    allowAbsoluteUrls: false,
    maxBodyLength: 1024,
    maxContentLength: 4096,
    headers: { "x-squadron-client": "local-v1" },
  });
  const start = performance.now();
  let nextSlot = start;
  const tokens = new Map<string, string>();
  const item = "/demo/items/" + resource;
  const session = "/demo/session";
  const at = () => new Date().toISOString();

  async function observe(
    step: string,
    method: string,
    path: string,
    actor = "anonymous",
    data?: object,
  ) {
    const slot =
      step === "createB" && plan.concurrency === 2
        ? nextSlot - 1000 / plan.rate
        : nextSlot;
    nextSlot = Math.max(performance.now(), nextSlot) + 1000 / plan.rate;
    await wait(
      Math.max(0, Math.min(start + plan.deadline, slot) - performance.now()),
    );
    const t0 = performance.now();
    const timeout = Math.min(1500, Math.floor(start + plan.deadline - t0));
    const correlation = randomUUID();
    const base = { at: at(), step, method, path, actor, data, correlation };
    const record = (result: object) =>
      appendFileSync(
        file,
        JSON.stringify({
          ...base,
          ...result,
          ms: +(performance.now() - t0).toFixed(3),
        }) + "\n",
        { mode: 0o600 },
      );
    const token = tokens.get(actor);
    const login = method === "POST" && path === session;
    if (timeout < 1 || (actor !== "anonymous" && !token && !login)) {
      return record({
        outcome: "BLOCKED",
        reason: timeout < 1 ? "deadline" : "no-session",
      });
    }
    let response;
    try {
      response = await client.request({
        method,
        url: path,
        timeout,
        signal: AbortSignal.timeout(timeout),
        headers: {
          "x-correlation-id": correlation,
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        data,
      });
    } catch (error) {
      if (!axios.isAxiosError(error)) throw error;
      const code = choice(error.code, [
        "ECONNABORTED",
        "ETIMEDOUT",
        "ECONNREFUSED",
        "ECONNRESET",
        "ERR_CANCELED",
        "ERR_BAD_RESPONSE",
      ]);
      return record({
        outcome:
          code && ["ECONNABORTED", "ETIMEDOUT", "ERR_CANCELED"].includes(code)
            ? "TIMED_OUT"
            : "TRANSPORT_ERROR",
        code,
      });
    }
    const { headers, status, data: body } = response;
    if (
      login &&
      typeof body?.token === "string" &&
      /^[a-f0-9-]{36}$/.test(body.token)
    ) {
      tokens.set(actor, body.token);
    }
    const echo = headers["x-correlation-id"];
    record({
      outcome: "COLLECTED",
      status,
      echo: typeof echo === "string" ? digest(echo) : null,
      cache: choice(headers["cache-control"], ["no-store", "no-cache"]),
      media: choice(headers["content-type"], [
        "application/json",
        "text/plain",
      ]),
      body: {
        api: choice(body?.api, ["squadron/v1"]),
        state: choice(body?.state, [
          "PLANNING",
          "RUNNING",
          "SUSPENDED",
          "VERIFYING",
          "FINISHED",
          "BLOCKED",
          "CANCELLED",
          "UNKNOWN",
        ]),
        tenant: choice(body?.tenant, ["alpha", "beta"]),
        idHash: typeof body?.id === "string" ? digest(body.id) : null,
        value: Number.isSafeInteger(body?.value) ? body.value : null,
      },
    });
  }

  if (plan.scenario === "cleanup")
    return observe("sweep", "DELETE", "/demo/expired");
  if (plan.scenario !== "session") {
    await observe("status", "GET", "/v1/status");
    await observe("method", "POST", "/v1/status");
    await observe("missing", "GET", "/v1/missing");
  }
  if (plan.scenario === "control") return;
  const first = plan.persona,
    second = first === "alpha" ? "beta" : "alpha";
  const data = { value: 1 + (plan.seed % 100) };
  await observe("anonymous", "GET", item);
  try {
    await observe("loginA", "POST", session, first, { tenant: first });
    await observe("loginB", "POST", session, second, { tenant: second });
    await observe("lower", "POST", item, first, { value: 0 });
    await observe("upper", "POST", item, first, { value: 101 });
    const submit = (name: string) => observe(name, "POST", item, first, data);
    if (plan.concurrency === 2)
      await Promise.all([submit("createA"), submit("createB")]);
    else {
      await submit("createA");
      await submit("createB");
    }
    await observe("conflict", "POST", item, first, {
      value: 1 + (data.value % 100),
    });
    await observe("read", "GET", item, first);
    await observe("isolated", "GET", item, second);
    await observe("remove", "DELETE", item, first);
    await observe("absent", "GET", item, first);
  } finally {
    await observe("logoutA", "DELETE", session, first);
    await observe("logoutB", "DELETE", session, second);
  }
  await observe("revoked", "GET", item, first);
  await observe("renew", "POST", session, "renewed", { tenant: first });
  await observe("endRenewed", "DELETE", session, "renewed");
}
