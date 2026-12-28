import nacl from "tweetnacl";
import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { createInterface } from "node:readline";
import { enforce } from "../governance/index.js";
import { check } from "../policies/files.js";
import type { Journal } from "../storage/journal.js";
import type { Data } from "../domain/record.js";

type Scope = "pipeline" | "checkpoints";
type Command =
  "preview" | "start" | "status" | "approve" | "resend" | "revoke" | "stop";
export interface LiveRequest {
  action: Command;
  scope?: Scope;
  maxViewers?: number;
  mobile?: boolean;
  ttlSeconds?: number;
  participant?: string;
}
type Peer = {
  id: string;
  key: Buffer;
  incoming: number;
  outgoing: number;
  state: "PENDING" | "CHALLENGE" | "LIVE";
  attempts: number;
  issues: number;
  issued: number;
  challenge: string;
  verifier?: Buffer;
  seen: number;
};
const hex = (n: number) => randomBytes(n).toString("hex");
function bytes(value: unknown, n: number) {
  check(
    typeof value === "string" &&
      value.length === n * 2 &&
      /^[a-f0-9]+$/.test(value),
    "Invalid channel",
  );
  return Buffer.from(value, "hex");
}
function verifyOptions(r: LiveRequest) {
  check(
    r &&
      typeof r === "object" &&
      Object.keys(r).every((k) =>
        [
          "action",
          "ttlSeconds",
          "maxViewers",
          "scope",
          "participant",
          "mobile",
        ].includes(k),
      ),
    "Invalid share options",
  );
  check(
    [
      "preview",
      "start",
      "status",
      "approve",
      "resend",
      "revoke",
      "stop",
    ].includes(r.action),
    "Unsupported share action",
  );
  const mobile = r.mobile === true;
  check(
    r.mobile === undefined ||
      (mobile && (r.action === "start" || r.action === "preview")),
    "Invalid mobile request",
  );
  const {
    ttlSeconds = 3600,
    maxViewers = mobile ? 1 : 5,
    scope = "pipeline",
  } = r;
  check(
    Number.isInteger(ttlSeconds) &&
      ttlSeconds >= 15 &&
      ttlSeconds <= 3600 &&
      Number.isInteger(maxViewers) &&
      maxViewers >= 1 &&
      maxViewers <= (mobile ? 1 : 5) &&
      ["pipeline", "checkpoints"].includes(scope),
    "Invalid lifetime, viewer count or scope",
  );
  return { scope, maxViewers, ttlSeconds, ...(mobile ? { mobile } : {}) };
}
type Settings = ReturnType<typeof verifyOptions>;
export class LiveManager {
  private room?: Room;
  private last = "OFFLINE";
  constructor(
    private readonly db: Journal,
    private readonly mayProject?: () => boolean,
  ) {}
  private authorize(scope: Scope) {
    enforce(this.db, "live.share", scope);
    enforce(this.db, "data.read", scope);
    enforce(this.db, "mission.inspect", scope);
  }
  private counts(scope: Scope) {
    check(
      !this.mayProject || this.mayProject(),
      "Sharing restricted by policy",
    );
    this.authorize(scope);
    this.db.current();
    const all = [...this.db.records.values()];
    check(
      !all.some((r) => r.metadata.classification === "RESTRICTED"),
      "Sharing restricted by classification",
    );
    if (scope === "checkpoints")
      return { checkpoints: all.filter((r) => r.kind === "Checkpoint").length };
    const tasks = all.filter((r) => r.kind === "Task");
    return {
      tasks: tasks.length,
      completed: tasks.filter((t) => t.spec.state === "COMPLETED").length,
      blocked: tasks.filter((t) => t.spec.state === "BLOCKED").length,
    };
  }
  private record(event: string, scope: Scope) {
    const path = "operations/live.yaml";
    this.db.commit([
      this.db.change(
        path,
        "Operation",
        "live-audit",
        {
          steps: [event],
          status: event,
          scope,
          transport: "loopback-development",
          role: "viewer",
        },
        "LIVE_" + event,
      ),
    ]);
  }
  async action(r: LiveRequest): Promise<Data> {
    const cfg = verifyOptions(r);
    if (r.action === "stop") {
      check(this.close(), "No active room");
      return { status: "STOPPED", participants: [] };
    }
    const current = this.room;
    if (r.action === "preview")
      return {
        status: "PREVIEW",
        ...cfg,
        role: "viewer",
        preview: this.counts(cfg.scope),
      };
    if (r.action === "start") {
      check(!current, "A room is already active");
      this.counts(cfg.scope);
      const room = new Room(
        cfg,
        () => this.counts(cfg.scope),
        (event) => this.record(event, cfg.scope),
        (reason) => {
          if (this.room === room) {
            this.room = undefined;
            this.last = reason;
          }
        },
      );
      this.room = room;
      try {
        return await room.start();
      } catch {
        room.close("OFFLINE");
        throw Error("Local relay unavailable. Check loopback port 8787.");
      }
    }
    if (!current) {
      check(r.action === "status", "No active room");
      return { status: this.last, participants: [] };
    }
    if (r.action !== "revoke") this.authorize(current.settings.scope);
    if (r.action === "status") return current.status();
    check(typeof r.participant === "string", "Participant required");
    return current.manage(r.action, r.participant);
  }
  close() {
    const room = this.room;
    room?.close("STOPPED");
    return !!room;
  }
}

class Room {
  private readonly room = hex(24);
  private readonly epoch = hex(16);
  private readonly keys = nacl.box.keyPair();
  private readonly hmac = randomBytes(32);
  private readonly expires: number;
  private readonly peers = new Map<string, Peer>();
  private readonly used = new Set<string>();
  private invitation?: Buffer;
  private claimBy = 0;
  private socket?: WebSocket;
  private timer?: NodeJS.Timeout;
  private state: "CONNECTING" | "ACTIVE" | "CLOSED" = "CONNECTING";
  private lastBeat = Date.now();
  private issues = 0;
  constructor(
    readonly settings: Settings,
    private readonly counts: () => Data,
    private readonly record: (event: string) => void,
    private readonly ended: (event: string) => void,
  ) {
    this.expires = Date.now() + settings.ttlSeconds * 1000;
  }
  private hash(value: string) {
    return createHmac("sha256", this.hmac).update(value).digest();
  }
  private frame(data: Data) {
    const s = this.socket;
    check(
      s && s.readyState === WebSocket.OPEN && s.bufferedAmount < 32768,
      "Relay congested",
    );
    s.send(JSON.stringify(data));
  }
  async start() {
    const socket = (this.socket = new WebSocket(
      "ws://127.0.0.1:8787/v1/" + this.room + "/owner",
    ));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject();
        this.close("OFFLINE");
      }, 6000);
      const end = () => {
        clearTimeout(timer);
        reject();
        this.close("OFFLINE");
      };
      socket.onerror = end;
      socket.onclose = end;
      socket.onmessage = (event) => {
        try {
          check(
            typeof event.data === "string" && event.data.length <= 12288,
            "Invalid relay envelope",
          );
          const m = JSON.parse(event.data);
          if (m.type === "ready" && this.state === "CONNECTING" && m.v === 1) {
            clearTimeout(timer);
            resolve();
            return;
          }
          if (m.type === "pong") {
            this.lastBeat = Date.now();
            return;
          }
          if (m.type === "left") {
            this.drop(m.id, "DISCONNECTED");
            return;
          }
          if (m.type === "data" && this.state === "ACTIVE") this.receive(m);
        } catch {
          this.close("PROTOCOL_ERROR");
        }
      };
    });
    check(this.state === "CONNECTING", "Connection ended");
    this.counts();
    const cap = hex(32);
    this.invitation = this.hash(cap);
    this.claimBy = this.settings.mobile
      ? Math.min(this.expires, Date.now() + 120000)
      : this.expires;
    this.state = "ACTIVE";
    this.record("STARTED");
    this.timer = setInterval(() => {
      try {
        if (Date.now() >= this.expires || Date.now() - this.lastBeat > 35000) {
          this.close("EXPIRED");
          return;
        }
        this.counts();
        this.frame({ type: "ping" });
        for (const p of this.peers.values()) {
          if (
            Date.now() - p.seen > 60000 ||
            (p.state === "PENDING" && Date.now() - p.issued > 120000) ||
            (p.state === "CHALLENGE" && Date.now() - p.issued >= 300000)
          )
            this.drop(p.id, "EXPIRED");
          else if (p.state === "LIVE")
            this.send(p, "LIVE", { counts: this.counts() });
        }
      } catch {
        this.close("BLOCKED");
      }
    }, 10000);
    const invitation = [
      Buffer.from(this.keys.publicKey).toString("hex"),
      this.epoch,
      cap,
    ].join(".");
    const route = this.settings.mobile
      ? "/mobile/#" + this.room + "."
      : "/login/?room=" + this.room + "#";
    return {
      ...this.status(),
      link: "http://127.0.0.1:8789" + route + invitation,
    };
  }
  status() {
    return {
      status: this.state,
      ...this.settings,
      role: "viewer",
      expiresAt: new Date(this.expires).toISOString(),
      participants: [...this.peers.values()].map(({ id, state }) => ({
        id,
        state,
      })),
    };
  }
  private send(p: Peer, status: string, details: Data = {}) {
    const nonce = randomBytes(24);
    const message = {
      room: this.room,
      epoch: this.epoch,
      direction: "owner",
      id: p.id,
      n: ++p.outgoing,
      v: 1,
      status,
      scope: this.settings.scope,
      expires: this.expires,
      ...details,
    };
    const cipher = nacl.box(
      Buffer.from(JSON.stringify(message)),
      nonce,
      p.key,
      this.keys.secretKey,
    );
    this.frame({
      type: "data",
      id: p.id,
      nonce: nonce.toString("hex"),
      cipher: Buffer.from(cipher).toString("hex"),
    });
  }
  private drop(id: string, reason: string) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.verifier?.fill(0);
    try {
      this.send(p, reason);
      this.frame({ type: "drop", id });
    } finally {
      this.record(reason);
    }
  }
  private receive(m: Data) {
    const id = m.id;
    check(typeof id === "string" && /^[a-f0-9]{32}$/.test(id), "Bad recipient");
    if (Date.now() >= this.expires) {
      this.close("EXPIRED");
      return;
    }
    let p = this.peers.get(id);
    let body: Data;
    let key: Buffer;
    try {
      key = bytes(m.key, 32);
      if (p) check(timingSafeEqual(p.key, key), "Recipient changed");
      else {
        // RFC 7748 section 6.1. Reject all-zero shared outputs before boxing.
        const shared = nacl.scalarMult(this.keys.secretKey, key);
        const invalid = timingSafeEqual(shared, Buffer.alloc(32));
        shared.fill(0);
        check(!invalid, "Invalid recipient");
      }
      check(
        typeof m.cipher === "string" && m.cipher.length <= 8192,
        "Frame too large",
      );
      const plain = nacl.box.open(
        bytes(m.cipher, m.cipher.length / 2),
        bytes(m.nonce, 24),
        key,
        this.keys.secretKey,
      );
      check(plain, "Invalid channel");
      body = JSON.parse(Buffer.from(plain).toString());
      check(
        body.v === 1 &&
          body.room === this.room &&
          body.epoch === this.epoch &&
          body.direction === "viewer" &&
          body.n === (p?.incoming ?? 0) + 1,
        "Bad sequence",
      );
      if (!p) {
        check(
          body.action === "join" &&
            typeof body.cap === "string" &&
            Date.now() < this.claimBy &&
            this.invitation &&
            timingSafeEqual(this.invitation, this.hash(body.cap)),
          "Bad invitation",
        );
        check(
          !this.used.has(m.key) &&
            this.used.size < 50 &&
            this.peers.size < this.settings.maxViewers,
          "Unavailable",
        );
      } else check(body.id === id, "Channel mismatch");
    } catch {
      if (p) this.drop(id, "DENIED");
      else this.frame({ type: "drop", id });
      return;
    }
    this.counts();
    if (!p) {
      if (this.settings.mobile) {
        this.invitation?.fill(0);
        this.invitation = undefined;
      }
      this.used.add(m.key);
      p = {
        id,
        key,
        incoming: 1,
        outgoing: 0,
        state: "PENDING",
        attempts: 0,
        issues: 0,
        issued: Date.now(),
        challenge: "",
        seen: Date.now(),
      };
      this.record("REQUESTED");
      this.peers.set(id, p);
      this.send(p, "OWNER_APPROVAL");
      return;
    }
    p.incoming++;
    p.seen = Date.now();
    if (body.action === "ping") return;
    if (body.action === "snapshot" && p.state === "LIVE") {
      this.send(p, "LIVE", { counts: this.counts() });
      return;
    }
    if (
      body.action !== "verify" ||
      p.state !== "CHALLENGE" ||
      body.challenge !== p.challenge ||
      !p.verifier
    ) {
      this.drop(id, "DENIED");
      return;
    }
    if (Date.now() - p.issued >= 300000) {
      this.drop(id, "EXPIRED");
      return;
    }
    if (
      typeof body.code !== "string" ||
      !/^\d{6}$/.test(body.code) ||
      !timingSafeEqual(this.hash(p.challenge + body.code), p.verifier)
    ) {
      if (++p.attempts >= 5) {
        this.drop(id, "RATE_LIMITED");
        return;
      }
      this.send(p, "INVALID");
      return;
    }
    p.verifier.fill(0);
    p.verifier = undefined;
    p.challenge = "";
    this.record("CONSUMED");
    p.state = "LIVE";
    this.send(p, "LIVE", { counts: this.counts() });
  }
  manage(action: Command, id: string) {
    const p = this.peers.get(id);
    check(
      this.state === "ACTIVE" && Date.now() < this.expires && p,
      "Unavailable participant",
    );
    if (action === "revoke") {
      this.drop(id, "REVOKED");
      return this.status();
    }
    check(
      (action === "approve" && p.state === "PENDING") ||
        (action === "resend" &&
          p.state === "CHALLENGE" &&
          Date.now() - p.issued >= 30000),
      "Check participant state or wait 30 seconds",
    );
    check(p.issues < 3 && this.issues < 15, "Issuance limit reached");
    this.counts();
    this.record("ISSUED");
    const otp = randomInt(1000000).toString().padStart(6, "0");
    p.issued = Date.now();
    p.challenge = hex(16);
    p.issues++;
    this.issues++;
    p.verifier?.fill(0);
    p.verifier = this.hash(p.challenge + otp);
    p.state = "CHALLENGE";
    this.send(p, "CHALLENGE", {
      challenge: p.challenge,
      until: Math.min(p.issued + 300000, this.expires),
    });
    return { ...this.status(), otp };
  }
  close(reason: string) {
    if (this.state === "CLOSED") return;
    this.state = "CLOSED";
    clearInterval(this.timer);
    for (const peer of this.peers.values()) peer.verifier?.fill(0);
    this.peers.clear();
    this.invitation?.fill(0);
    this.invitation = undefined;
    this.hmac.fill(0);
    this.keys.secretKey.fill(0);
    this.socket?.close();
    this.ended(reason);
    try {
      this.record(reason);
    } catch {
      process.emitWarning(
        "Live session ended. Reconcile the local audit before reuse.",
      );
    }
  }
}
export async function live(db: Journal, command: string, o: Data) {
  const manager = new LiveManager(db);
  if (command === "live status")
    return {
      status: "PROCESS_LOCAL",
      next: "Inspect the foreground owner terminal or paired Workbench.",
    };
  if (command === "live stop")
    return {
      status: "BLOCKED",
      reason: "Stop in the owning terminal or paired Workbench.",
    };
  const request: LiveRequest = {
    action: "preview",
    scope: o.scope ?? "pipeline",
  };
  if (!o.execute || o.dry) return manager.action(request);
  check(
    command === "live start" &&
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      !o["non-interactive"] &&
      !o.json &&
      !process.env.CI &&
      Number(o.port ?? 8787) === 8787,
    "Interactive loopback start required",
  );
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    console.log(
      "Disposable loopback only. Approved viewers see local counts. Type share for a reusable invitation or share-mobile for one browser with a two-minute claim window.",
      await manager.action(request),
    );
    for await (const line of terminal) {
      const [name, participant] = line.trim().split(/\s+/);
      if (name === "stop") break;
      if (
        ![
          "share",
          "share-mobile",
          "status",
          "approve",
          "resend",
          "revoke",
        ].includes(name)
      ) {
        console.log(
          "Use share, share-mobile, status, approve ID, resend ID, revoke ID or stop",
        );
        continue;
      }
      try {
        console.log(
          await manager.action({
            ...request,
            action:
              name === "share" || name === "share-mobile"
                ? "start"
                : (name as Command),
            ...(name === "share-mobile" ? { mobile: true } : {}),
            participant,
          }),
        );
      } catch {
        console.log(
          "Unavailable. Check relay, authorization and current participant state.",
        );
      }
    }
  } finally {
    manager.close();
    terminal.close();
  }
}
