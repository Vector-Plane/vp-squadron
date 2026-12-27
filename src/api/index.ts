import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";

interface Trial {
  expires: number;
  tenant: "alpha" | "beta";
  item?: { id: string; value: number };
}

async function payload(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw Error();
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1024) throw Error();
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
  return data;
}

/** The only writable routes are an isolated, memory-only demonstration. */
export function serve(port: number, status: () => unknown) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Port must be 1024..65535");
  const sessions = new Map<string, Trial>();
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 4000, maxHeaderSize: 4096 },
    async (req, res) => {
      const reply = (code: number, body?: object) => {
        res.writeHead(code, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'",
        });
        res.end(body ? JSON.stringify(body) : undefined);
      };
      const { method, url, headers } = req;
      if (
        headers.host !== "127.0.0.1:" + port ||
        headers.origin !== undefined ||
        headers["x-squadron-client"] !== "local-v1"
      )
        return reply(403);
      const correlation = headers["x-correlation-id"];
      if (
        typeof correlation === "string" &&
        /^[a-z0-9-]{1,96}$/i.test(correlation)
      ) {
        res.setHeader("X-Correlation-ID", correlation);
      }
      if (url === "/v1/status") {
        if (method !== "GET") return reply(405);
        try {
          const record = status() as { state?: unknown } | null;
          const state = record?.state;
          const allowed = [
            "PLANNING",
            "RUNNING",
            "SUSPENDED",
            "VERIFYING",
            "FINISHED",
            "BLOCKED",
            "CANCELLED",
          ];
          return reply(200, {
            api: "squadron/v1",
            state:
              typeof state === "string" && allowed.includes(state)
                ? state
                : "UNKNOWN",
          });
        } catch {
          return reply(503, { error: "unavailable" });
        }
      }
      if (
        url !== "/demo/session" &&
        url !== "/demo/expired" &&
        !url?.startsWith("/demo/items/")
      )
        return reply(404);
      let body: Record<string, unknown> = {};
      if (method === "POST") {
        try {
          body = await payload(req);
        } catch {
          return reply(400);
        }
      }
      for (const [token, session] of sessions) {
        if (Date.now() >= session.expires) sessions.delete(token);
      }
      if (url === "/demo/expired")
        return reply(method === "DELETE" ? 204 : 405);
      if (url === "/demo/session" && method === "POST") {
        const tenant = body.tenant;
        if (tenant !== "alpha" && tenant !== "beta") return reply(400);
        if (sessions.size >= 32) return reply(429);
        const token = randomUUID();
        sessions.set("Bearer " + token, {
          tenant,
          expires: Date.now() + 120000,
        });
        return reply(201, { token, tenant });
      }
      const auth = headers.authorization ?? "";
      const session = sessions.get(auth);
      if (!session) return reply(401);
      if (url === "/demo/session") {
        if (method !== "DELETE") return reply(405);
        sessions.delete(auth);
        return reply(204);
      }
      const id = url?.split("/")[3];
      if (!id || !/^[a-f0-9-]{36}$/.test(id) || url !== "/demo/items/" + id)
        return reply(400);
      if (method === "POST") {
        const value = body.value;
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > 100
        )
          return reply(422);
        if (session.item) {
          if (session.item.id !== id || session.item.value !== value)
            return reply(409);
          return reply(200, session.item);
        }
        session.item = { id, value };
        return reply(201, session.item);
      }
      if (session.item?.id !== id) return reply(404);
      if (method === "GET") return reply(200, session.item);
      if (method !== "DELETE") return reply(405);
      delete session.item;
      return reply(204);
    },
  );
  server.maxConnections = 32;
  server.setTimeout(6000, (socket) => socket.destroy());
  server.listen(port, "127.0.0.1", () =>
    console.log(JSON.stringify({ listening: "127.0.0.1", port })),
  );
  return server;
}
