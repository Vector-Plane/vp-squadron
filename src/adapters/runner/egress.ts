import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline, type Duplex } from "node:stream";
import {
  checkHello,
  maxHelloBytes,
  type HelloRefusal,
} from "./client-hello.js";

export interface Destination {
  // Lower case, without a final dot. Compared as a whole, never by suffix.
  host: string;
  port: number;
}
export type Refusal =
  | "MALFORMED"
  | "IP_LITERAL"
  | "NOT_ALLOWED"
  | "UNRESOLVED"
  | "PRIVATE_ADDRESS"
  | "UNREACHABLE"
  | HelloRefusal;
// How the proxy reaches the outside. `connect` receives a checked address,
// never a name, so a second DNS answer cannot change the destination.
export interface Uplink {
  resolve(host: string): Promise<string[]>;
  connect(address: string, port: number): Socket;
}
const hostUplink: Uplink = {
  resolve: async (host) =>
    (await lookup(host, { all: true })).map(({ address }) => address),
  connect: (host, port) => connect({ host, port, allowHalfOpen: true }),
};

const blocks = (family: "ipv4" | "ipv6", ranges: string) => {
  const list = new BlockList();
  for (const range of ranges.split(" ")) {
    const [network, prefix] = range.split("/");
    list.addSubnet(network!, Number(prefix), family);
  }
  return list;
};
// Ranges that the IANA special-purpose registries do not route globally.
const special4 = blocks(
  "ipv4",
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4",
);
// Only global unicast is accepted. This leaves out loopback, link-local, unique
// local, IPv4-mapped and NAT64 addresses. The second list removes the tunnels
// that embed an IPv4 address, and documentation ranges.
const global6 = blocks("ipv6", "2000::/3");
const special6 = blocks("ipv6", "2001::/23 2001:db8::/32 2002::/16 3fff::/20");
export function isPublic(address: string) {
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !special4.check(address, "ipv4");
  return (
    family === 6 &&
    global6.check(address, "ipv6") &&
    !special6.check(address, "ipv6")
  );
}

// Returns the entry of the fixed list, so the text of the agent goes no further.
export function admit(
  authority: string,
  allowed: readonly Destination[],
): Destination | Refusal {
  const parts = /^(\[[^\]]*\]|[^:\s]+):([1-9]\d{0,4})$/.exec(authority);
  if (!parts) return "MALFORMED";
  const host = parts[1]!.toLowerCase().replace(/\.$/, "");
  // A numeric last label is an IPv4 address in one of its notations.
  if (host.startsWith("[") || /(?:^|\.)(?:\d+|0x[0-9a-f]*)$/.test(host))
    return "IP_LITERAL";
  const port = Number(parts[2]);
  return (
    allowed.find((d) => d.host === host && d.port === port) ?? "NOT_ALLOWED"
  );
}

const maxConnections = 64;
const connectMs = 10000;
const helloMs = 10000;

// Collects the first TLS message. Nothing has reached the destination yet.
function firstHello(client: Duplex, head: Buffer, host: string) {
  return new Promise<Buffer | HelloRefusal>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let need = 1;
    const finish = (result: Buffer | HelloRefusal) => {
      clearTimeout(timer);
      client.off("data", read).off("end", stop).off("close", stop).pause();
      resolve(result);
    };
    const stop = () => finish("TLS_INCOMPLETE");
    const read = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size < need) return;
      const data = Buffer.concat(chunks);
      const verdict = checkHello(data, host);
      if (typeof verdict !== "number") finish(verdict ?? data);
      else if (verdict > maxHelloBytes) finish("TLS_MALFORMED");
      else need = verdict;
    };
    const timer = setTimeout(stop, helloMs);
    client.on("data", read).once("end", stop).once("close", stop);
    if (head.length) read(head);
  });
}

// A CONNECT proxy on a private Unix socket: the only way out of the sandbox.
// It reads the TLS server name but never opens TLS. It keeps counts only, never
// names sent by the agent.
export class Egress {
  readonly #server: Server;
  readonly #sockets = new Set<Duplex>();
  readonly #down = new AbortController();
  readonly #connections: Record<string, number> = {};
  readonly #refused: Partial<Record<Refusal, number>> = {};

  private constructor(
    private readonly directory: string,
    private readonly allowed: readonly Destination[],
    private readonly uplink: Uplink,
  ) {
    this.#server = createServer((_, response) => {
      this.#count("MALFORMED");
      response.writeHead(405, { connection: "close" }).end();
    });
    this.#server.maxConnections = maxConnections;
    this.#server.on("connect", (request, client, head) => {
      void this.#tunnel(request, client, head);
    });
    this.#server.on("error", () => void this.close());
  }
  static async open(
    allowed: readonly Destination[],
    uplink: Uplink = hostUplink,
  ) {
    // Mode 0700. A path beyond the socket limit fails here, before any start.
    const directory = mkdtempSync(join(tmpdir(), "squadron-egress-"));
    const egress = new Egress(directory, allowed, uplink);
    try {
      egress.#server.listen(egress.socket);
      await once(egress.#server, "listening");
      return egress;
    } catch (error) {
      await egress.close();
      throw error;
    }
  }
  get socket() {
    return join(this.directory, "proxy.sock");
  }
  // Aborted when the proxy ends, whatever the reason.
  get closed() {
    return this.#down.signal;
  }
  traffic() {
    return { connections: { ...this.#connections }, refused: this.#refused };
  }
  async close() {
    if (this.closed.aborted) return;
    this.#down.abort();
    this.#server.close();
    this.#server.closeAllConnections();
    for (const socket of this.#sockets) socket.destroy();
    rmSync(this.directory, { recursive: true, force: true });
  }

  #count(reason: Refusal) {
    this.#refused[reason] = (this.#refused[reason] ?? 0) + 1;
  }
  #track(socket: Duplex) {
    this.#sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => this.#sockets.delete(socket));
    if (this.closed.aborted) socket.destroy();
  }
  async #tunnel(request: IncomingMessage, client: Duplex, head: Buffer) {
    this.#track(client);
    const target = admit(request.url ?? "", this.allowed);
    const upstream =
      typeof target === "string" ? target : await this.#dial(target);
    if (typeof upstream === "string" || typeof target === "string") {
      this.#count(upstream as Refusal);
      client.end(
        "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
      );
      return;
    }
    if (client.destroyed) return void upstream.destroy();
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    // Hosts of one delivery network share addresses, so the address that was
    // checked does not say which of them answers. The TLS name does.
    const hello = await firstHello(client, head, target.host);
    if (typeof hello === "string") {
      this.#count(hello);
      client.destroy();
      upstream.destroy();
      return;
    }
    const name = target.host + ":" + target.port;
    this.#connections[name] = (this.#connections[name] ?? 0) + 1;
    upstream.write(hello);
    // Each direction ends on its own. A failure in one destroys both sides.
    pipeline(client, upstream, () => {});
    pipeline(upstream, client, () => {});
  }
  async #dial({ host, port }: Destination): Promise<Socket | Refusal> {
    let addresses: string[];
    try {
      addresses = await this.uplink.resolve(host);
    } catch {
      return "UNRESOLVED";
    }
    if (!addresses.length) return "UNRESOLVED";
    // One private answer makes the whole answer suspect.
    if (!addresses.every(isPublic)) return "PRIVATE_ADDRESS";
    for (const address of addresses) {
      if (this.closed.aborted) break;
      const socket = this.uplink.connect(address, port);
      this.#track(socket);
      try {
        await once(socket, "connect", {
          signal: AbortSignal.timeout(connectMs),
        });
        return socket;
      } catch {
        socket.destroy();
      }
    }
    return "UNREACHABLE";
  }
}
