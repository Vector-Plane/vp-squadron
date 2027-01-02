import { requireSource, SourceDenied } from "../maestro/source.js";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { check, safe, digest } from "../policies/files.js";
import { decide, enforce, audit, policy } from "../governance/index.js";
import { versionControl } from "../config/version-control.js";
import { Journal, undoInterrupted } from "../storage/journal.js";
import { admitWriter } from "../storage/quarantine.js";
import { acknowledge, AcknowledgeRefusal } from "../maestro/acknowledge.js";
import { Maestro } from "../maestro/index.js";
import {
  command as change,
  commandPath,
  failCommand,
  finishCommand,
  pauseCommand,
  pausable,
  settleCommands,
} from "../maestro/commands.js";
import { openCommand } from "../domain/continuity.js";
import { Farewell, ServiceMonitor, type Mode } from "./mode.js";
import { ServiceKey, random } from "./pairing.js";
import { mayExportHistory } from "../backup/inventory.js";
import { bundle } from "../runbook/index.js";
import { refreshPlan } from "../hosts/index.js";
import { loadWorkbench } from "./assets.js";
import { gitSummary, workbenchView } from "./workbench.js";
import {
  forTelevision,
  showsRoom,
  televisionRequest,
  Televisions,
  televisionView,
} from "./television.js";
import { LiveManager, type LiveRequest } from "../live/index.js";
import { planningCommand, planningView } from "../planning/index.js";
import { newDraw, saveSquad, SquadRefusal } from "../squad/identity.js";
import { summaryAddress, SummaryRoute, type SummaryReader } from "./summary.js";
import { InboxRoute, roomInbox, type InboxReader } from "./inbox.js";
import { replay, snapshot, extensionSnapshot, mayInspect } from "./state.js";
import type { Data } from "../domain/record.js";
const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  access?: string,
) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    ...headers,
    ...(access && { "X-Squadron-Access-Revision": access }),
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage, most = 2048) {
  if (
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
      req.headers["content-type"] ?? "",
    ) ||
    req.headers["content-encoding"]
  )
    return null;
  const pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > most) return null;
      pieces.push(chunk);
    }
    const x = JSON.parse(Buffer.concat(pieces).toString());
    if (!x || Array.isArray(x) || typeof x !== "object") return null;
    return x as Data;
  } catch {
    return null;
  }
}
const actions = new Map([
  ["refresh", "host.read"],
  ["plan", "mission.plan"],
  ["run", "mission.run"],
  ["resume", "mission.resume"],
  ["pause", "mission.pause"],
  ["handoff", "handoff.export"],
  ["acknowledge", "report.write"],
]);
type Active = { lease: ReturnType<Journal["lease"]>; paused?: boolean };
async function perform(
  db: Journal,
  payload: Data,
  res: ServerResponse,
  active: Map<string, Active>,
) {
  const { action, id, sequence, mission } = payload;
  const operation = actions.get(action);
  const marking = action === "acknowledge";
  const needsMission =
    marking || ["plan", "run", "resume", "pause"].includes(action);
  if (
    !operation ||
    !Number.isSafeInteger(sequence) ||
    typeof id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
    Object.keys(payload).some(
      (k) =>
        !["id", "action", "sequence", "mission"].includes(k) &&
        !(marking && ["failure", "reason"].includes(k)),
    ) ||
    (marking && typeof payload.failure !== "string") ||
    (needsMission
      ? typeof mission !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(mission)
      : mission !== undefined)
  )
    return json(res, 400, { error: "Invalid local action or arguments" });
  const decision = decide(
    db,
    operation,
    mission ?? action,
    mission ? { mission } : {},
  );
  if (decision.decision !== "ALLOW")
    return json(res, 403, {
      error: "Restricted by project policy",
      decision: decision.decision,
    });
  // An export covers the whole history, so it needs every reading too.
  // Refused before the command is recorded.
  if (action === "handoff" && !mayExportHistory(db, action))
    return json(res, 403, { error: "Restricted by project policy" });
  if (marking)
    try {
      const { status, sequence } = acknowledge(
        db,
        mission,
        payload.failure,
        payload.reason,
      );
      return json(res, 200, { status, sequence });
    } catch (error) {
      if (!(error instanceof AcknowledgeRefusal)) throw error;
      return json(res, 409, { error: error.message, sequence: db.seq });
    }
  const key = digest(id).slice(0, 32),
    path = commandPath(key);
  let before = db.records.get(path);
  const requestHash = digest(
    JSON.stringify([action, id, sequence, mission ?? null]),
  );
  if (before) {
    if (before.spec.requestHash !== requestHash)
      return json(res, 409, { error: "Idempotency key already used" });
    if (openCommand(path, before)) {
      settleCommands(db, { mission: before.spec.mission });
      before = db.records.get(path)!;
    }
    return json(res, 200, {
      status: before.spec.status,
      sequence: db.seq,
      replayed: true,
      outcome: before.spec.outcome,
    });
  }
  if (sequence !== db.seq)
    return json(res, 409, {
      error: "Journal changed. Refresh before acting.",
      sequence: db.seq,
    });
  // Receipt lookups above never authorize new work. Recheck before
  // taking over or reserving a new command under the original decision.
  const compares = action === "plan" || action === "run" || action === "resume";
  const admitted = () => {
    if (!compares) return true;
    try {
      requireSource(db, { mission }, decision);
      return true;
    } catch (error) {
      if (!(error instanceof SourceDenied)) throw error;
      json(res, 403, { error: "Restricted by project policy" });
      return false;
    }
  };
  if (!admitted()) return;
  // An explicit resume takes over an execution that ended without a result.
  // Nothing settles while any writer lease is live.
  if (action === "run" || action === "resume")
    settleCommands(db, { mission, takeover: () => action === "resume" });
  const motor = needsMission ? new Maestro(db, mission) : undefined;
  const request = {
    requestHash,
    decision: decision.id,
    action,
    mission: mission ?? null,
  };
  const command = (status: string) => change(db, key, request, status);
  if (action === "pause") {
    // Only the owning Maestro may serialize a pause while holding its fence.
    const worker = active.get(mission);
    if (!worker || worker.paused || !pausable(motor!, worker.lease))
      return json(res, 409, {
        error:
          "Pause requires a running mission owned by this service with no pending pause. If it is starting, retry in a moment. Use the owning host otherwise.",
      });
    worker.paused = true;
    try {
      const result = pauseCommand(
        db,
        motor!,
        worker.lease,
        key,
        request,
        decision,
      );
      return json(res, 200, { ...result, sequence: db.seq });
    } catch {
      // The pause signal follows the durable receipt. Only a proven refusal
      // before that receipt can leave this worker open to a new operator action.
      try {
        if (
          active.get(mission) === worker &&
          !db.records.has(path) &&
          pausable(motor!, worker.lease) &&
          db.unchangedWriter(worker.lease, sequence)
        )
          worker.paused = false;
      } catch {
        // An unreadable journal leaves the pause uncertain.
      }
      return json(res, 409, {
        error: worker.paused
          ? "Reconcile pause intent with the mission and its checkpoint."
          : "Pause was not recorded. Refresh before requesting a new pause.",
      });
    }
  }
  if (action === "refresh") {
    const { items } = refreshPlan(db);
    db.commit([audit(db, decision), ...items, command("RECORDED")]);
    return json(res, 200, { status: "RECORDED", sequence: db.seq });
  }
  if (action === "plan" && db.records.has(motor!.base + "mission.yaml"))
    return json(res, 409, { error: "Mission already planned." });
  if (!admitted()) return;
  db.commit([audit(db, decision), command("PENDING")]);
  let worker: Active | undefined;
  try {
    enforce(db, operation, mission ?? action, mission ? { mission } : {});
    let status = "RECORDED";
    if (action === "plan") {
      const planned = motor!.plan(undefined, undefined, decision);
      if ("status" in planned && planned.status === "BLOCKED")
        status = "BLOCKED";
    } else if (action === "handoff") bundle(db, "center-" + key);
    else
      status = (
        await motor!.run(
          action === "resume",
          (lease) => {
            worker = { lease };
            active.set(mission, worker);
          },
          undefined,
          db.records.get(path),
          decision,
        )
      ).state;
    if (mission) finishCommand(db, path, status);
    else db.commit([command(status)]);
    return json(res, 200, {
      status,
      sequence: db.seq,
      ...(action === "handoff"
        ? { file: ".squadron/center-" + key + ".yaml" }
        : {}),
    });
  } catch (error) {
    try {
      // Only the journal can distinguish a refusal before dispatch from
      // recovery of an earlier attempt. Absence of a local worker cannot.
      if (mission) {
        if (!(error instanceof SourceDenied)) failCommand(db, path);
      } else db.commit([command("REVIEW_REQUIRED")]);
    } catch {
      /* The open receipt keeps blocking dispatch until it is reconciled. */
    }
    return json(res, 409, {
      error:
        "Inspect mission state, workspace and lease. Reconcile any pending effects before retrying.",
    });
  } finally {
    if (worker && active.get(mission) === worker) active.delete(mission);
  }
}
// The reasons of the sharing preview that say what to do. They are fixed texts.
const sharingReasons = new Set([
  "Local relay unavailable. Check loopback port 8787.",
  "Sharing restricted by classification",
  "Invalid lifetime, viewer count or scope",
  "No active room",
  "Unavailable participant",
  "Check participant state or wait 30 seconds",
  "Issuance limit reached",
]);
function policyReadable(db: Journal) {
  try {
    return !!policy(db);
  } catch {
    return false;
  }
}
export async function startCenter(
  opened: Journal,
  port: number,
  enableLive = false,
  summaryOf?: (db: Journal) => SummaryReader,
  inboxOf?: (db: Journal) => InboxReader,
) {
  check(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    "Use port 1024..65535",
  );
  check(
    process.platform !== "win32" && process.getuid,
    "Private file permissions require a POSIX host",
  );
  admitWriter(opened.root);
  enforce(opened, "center.start", "loopback");
  // Every later write proves that it still reaches the journal at this path.
  const monitor = new ServiceMonitor(opened.root);
  opened.close();
  const { workbenchAsset, page } = loadWorkbench();
  const db = new Journal(opened.root, false, false, monitor.verifyOwner);
  const host = "127.0.0.1:" + port,
    origin = "http://" + host;
  const folder = safe(db.root, ".squadron");
  const permissions = lstatSync(folder);
  check(
    permissions.uid === process.getuid() && !(permissions.mode & 0o022),
    "Private control directory must be owned by the operator and not writable by others",
  );
  const keyName = ".squadron/workbench.key";
  const summaries = summaryOf && new SummaryRoute(db, summaryOf(db));
  const inbox = inboxOf && new InboxRoute(db, inboxOf(db));
  // Comparison labels stay with the pairing. They carry no authority and
  // never enter the shared inbox cache, TV projection or persistent state.
  type OperatorSession = {
    until: number;
    access?: { project: string; policyHash: string; revision: string };
  };
  const sessions = new Map<string, OperatorSession>();
  const until = (caller: string) => sessions.get(caller)?.until ?? 0;
  const accessRevision = (
    session: OperatorSession,
    { project, policyHash }: { project: string; policyHash: string },
  ) => {
    const last = session.access;
    if (last && last.project === project && last.policyHash === policyHash)
      return last.revision;
    const revision = random().slice(0, 24);
    session.access = { project, policyHash, revision };
    return revision;
  };
  const televisions = new Televisions();
  // A television can still be reading after the last operator has left.
  // The regular settlement tick covers quiet rooms with no further requests.
  const expireReaders = (now: number) => {
    for (const [key, session] of sessions)
      if (session.until <= now) sessions.delete(key);
    if (!sessions.size && !televisions.keys().length) inbox?.invalidate();
  };
  let accessGeneration = 0;
  const withdrawAccess = () => {
    accessGeneration++;
    inbox?.invalidate();
    for (const session of sessions.values()) delete session.access;
  };
  // Every observation of lost read access fences pending projections,
  // including cached health probes. Low disk space alone still allows reads.
  const trackMode = (mode: Mode) => {
    if (!mode.reads) withdrawAccess();
    return mode;
  };
  const recent = () => trackMode(monitor.recent(db));
  const observe = (acting = false) => trackMode(monitor.observe(db, acting));
  const manager = new LiveManager(db, () => {
    if (!recent().reads) return false;
    if (mayInspect(db)) return true;
    withdrawAccess();
    return false;
  });
  const restricted = (res: ServerResponse, error: string) => {
    withdrawAccess();
    return json(res, 403, { error });
  };
  const refuse = (res: ServerResponse, mode: Mode) => {
    if (mode.status === "READY") return false;
    json(res, 503, { error: mode.message + " " + mode.next, service: mode });
    return true;
  };
  let owner: string | undefined;
  let expires: ReturnType<typeof setTimeout> | undefined;
  const stopSharing = () => {
    clearTimeout(expires);
    owner = undefined;
    return manager.close();
  };
  const active = new Map<string, Active>();
  const service = new ServiceKey(db.root, keyName);
  const pairing = service.value;
  let windowStart = Date.now(),
    requests = 0,
    pairs = 0;
  const server = createServer(
    {
      maxHeaderSize: 8192,
      requestTimeout: 10000,
      headersTimeout: 5000,
      keepAliveTimeout: 3000,
      connectionsCheckingInterval: 2000,
    },
    async (req, res) => {
      let ownerView = false,
        trusted = false;
      try {
        const now = Date.now();
        if (now - windowStart >= 60000) {
          windowStart = now;
          requests = 0;
          pairs = 0;
        }
        if (++requests > 180)
          return json(res, 429, { error: "Request budget exhausted" });
        if (
          req.headers.host !== host ||
          req.socket.remoteAddress !== "127.0.0.1" ||
          (req.headers.origin !== undefined && req.headers.origin !== origin)
        )
          return json(res, 403, { error: "Local origin required" });
        const url = req.url ?? "";
        if (req.method === "GET") {
          const file = workbenchAsset(url);
          if (file) {
            res.writeHead(200, { ...headers, ...file.headers });
            res.end(file.bytes);
            return;
          }
        }
        if (req.method === "GET" && url === "/api/health")
          return json(res, 200, { status: recent().status, page });
        if (
          req.headers["sec-fetch-site"] &&
          req.headers["sec-fetch-site"] !== "same-origin"
        )
          return json(res, 403, { error: "Same-origin only" });
        const post = req.method === "POST";
        if (
          post &&
          (req.headers.origin !== origin || req.headers["x-squadron"] !== "1")
        )
          return json(res, 403, {
            error: "Origin and action headers required",
          });
        expireReaders(now);
        if (post && url === "/api/pair") {
          if (++pairs > 10 || sessions.size >= 12)
            return json(res, 429, {
              error: "Too many pairing attempts or open sessions",
            });
          const x = await body(req);
          if (
            !x ||
            Object.keys(x).length !== 1 ||
            typeof x.key !== "string" ||
            !/^[a-f0-9]{64}$/.test(x.key) ||
            !timingSafeEqual(Buffer.from(x.key), Buffer.from(pairing))
          )
            return json(res, 401, {
              error: "Pair with the current private key file",
            });
          trusted = true;
          if (decide(db, "center.read", "snapshot").decision !== "ALLOW")
            return restricted(res, "Access restricted by policy");
          const mode = observe();
          if (!mode.reads && refuse(res, mode)) return;
          const session = random();
          sessions.set(digest(session), { until: Date.now() + 1800000 });
          return json(res, 200, { session });
        }
        const auth = req.headers.authorization?.match(
          /^Bearer ([a-f0-9]{64})$/,
        );
        const screen = auth && televisions.find(digest(auth[1]));
        if (screen && !forTelevision(req.method, url))
          return json(res, 403, { error: "This session only shows the room" });
        if (!auth || !(screen || sessions.has(digest(auth[1]))))
          return json(res, 401, { error: "Pairing required" });
        trusted = true;
        ownerView =
          req.method === "GET" &&
          url === "/api/workbench" &&
          owner === digest(auth[1]);
        if (post && url === "/api/logout") {
          if (!screen) inbox?.invalidate();
          if (owner === digest(auth[1])) stopSharing();
          sessions.delete(digest(auth[1]));
          televisions.close(digest(auth[1]));
          if (screen) expireReaders(Date.now());
          res.once("finish", () => farewell.told(digest(auth[1])));
          return json(res, 200, { status: "ENDED" });
        }
        // Every open page has to pair again, also one that was left elsewhere.
        if (post && url === "/api/logout-all") {
          inbox?.invalidate();
          const ended = [...sessions.keys(), ...televisions.end()];
          if (owner) stopSharing();
          sessions.clear();
          res.once("finish", () => ended.forEach((k) => farewell.told(k)));
          return json(res, 200, { status: "ENDED", sessions: ended.length });
        }
        // An owner must be able to terminate transmission even after losing
        // read access. Return a fixed receipt without projecting room state.
        const livePost = post && url === "/api/live";
        const liveBody = livePost ? await body(req) : null;
        if (liveBody?.action === "stop" && Object.keys(liveBody).length === 1) {
          const caller = digest(auth[1]);
          if (until(caller) <= Date.now())
            return json(res, 401, { error: "Pair again" });
          if (enableLive && owner === caller) {
            if (!stopSharing())
              return json(res, 409, { error: "No active room" });
            return json(res, 200, { status: "STOPPED", participants: [] });
          }
        }
        // Ending a television only removes access, so it needs no permission.
        let opening: { hours: number; code: boolean } | null = null;
        if (post && url === "/api/tv") {
          const order = televisionRequest(await body(req));
          if (until(digest(auth[1])) <= Date.now())
            return json(res, 401, { error: "Pair again" });
          if (!order)
            return json(res, 400, { error: "Invalid television request" });
          if (order.action === "end") {
            const ended = televisions.end(order.id);
            res.once("finish", () => ended.forEach((k) => farewell.told(k)));
            return json(res, 200, { status: "ENDED", ended: ended.length });
          }
          opening = order;
        }
        if (decide(db, "center.read", "snapshot").decision !== "ALLOW") {
          if (ownerView) stopSharing();
          return restricted(res, "Access restricted by policy");
        }
        const mode = observe();
        if (mode.status === "STOPPING")
          res.once("finish", () => farewell.told(digest(auth[1])));
        if ((post || !mode.reads) && refuse(res, mode)) {
          if (ownerView) stopSharing();
          return;
        }
        if (screen || opening) {
          db.refreshIfStale();
          const caller = digest(auth[1]);
          const access = () =>
            decide(
              { root: db.root, records: db.records },
              "center.read",
              "snapshot",
            );
          const binding = access();
          if (binding.decision !== "ALLOW")
            return restricted(res, "Restricted by policy");
          const view = mayInspect(db) ? workbenchView(db) : null;
          if (!view || !showsRoom(view))
            return restricted(res, "Restricted by policy");
          const room = screen && televisionView(view, screen);
          const waiting = room
            ? roomInbox(room, inbox?.current(binding) ?? null)
            : null;
          const current = observe();
          if (!current.reads && refuse(res, current)) return;
          const grant = access();
          if (
            !mayInspect(db) ||
            grant.decision !== "ALLOW" ||
            grant.project !== binding.project ||
            grant.policyHash !== binding.policyHash
          )
            return restricted(res, "Restricted by policy");
          db.current();
          if (!opening) {
            if (!room || televisions.find(caller) !== screen)
              return json(res, 401, { error: "Pair again" });
            return json(res, 200, {
              ...room,
              inbox: waiting,
              service: current,
            });
          }
          if (until(caller) <= Date.now())
            return json(res, 401, { error: "Pair again" });
          const opened = televisions.open(opening);
          if (!opened)
            return json(res, 429, { error: "Too many televisions. End one." });
          // The television gets this session in place of the one that asked.
          inbox?.invalidate();
          if (owner === digest(auth[1])) stopSharing();
          sessions.delete(digest(auth[1]));
          return json(res, 200, opened);
        }
        const listing = url === "/api/inbox" && inbox;
        const summary = summaries && summaryAddress(url);
        const planning = url === "/api/planning";
        if (
          req.method === "GET" &&
          (url === "/api/workbench" || listing || summary || planning)
        ) {
          const caller = digest(auth[1]);
          const session = sessions.get(caller);
          if (!session) return json(res, 401, { error: "Pair again" });
          const binding = decide(db, "center.read", "snapshot");
          // The request can outlive pairing, a grant or the journal itself.
          // Only the authenticated local service can publish this projection.
          const allowed = () => {
            if (res.destroyed || res.writableEnded) return false;
            if (
              sessions.get(caller) !== session ||
              session.until <= Date.now()
            ) {
              json(res, 401, { error: "Pair again" });
              return false;
            }
            const current = observe();
            if (!current.reads && refuse(res, current)) return false;
            db.refreshIfStale();
            const visible = mayInspect(db);
            const grant = decide(db, "center.read", "snapshot");
            if (
              !visible ||
              grant.decision !== "ALLOW" ||
              binding.decision !== "ALLOW" ||
              grant.project !== binding.project ||
              grant.policyHash !== binding.policyHash
            ) {
              restricted(res, "Restricted by policy");
              return false;
            }
            db.current();
            if (session.until <= Date.now()) {
              json(res, 401, { error: "Pair again" });
              return false;
            }
            return current;
          };
          const withdraw = () => {
            if (ownerView) stopSharing();
            // A closed request or expired session affects only that caller.
            // Project-wide refusals already invalidated every reader above.
            expireReaders(Date.now());
          };
          if (!allowed()) return withdraw();
          if (listing) {
            const started = accessGeneration;
            await listing.ready();
            if (!allowed()) return withdraw();
            // Even if the original policy was restored during the wait,
            // an observed withdrawal requires a new request.
            if (started !== accessGeneration)
              return json(res, 409, { error: "Refresh the operator view" });
          }
          const seq = db.seq;
          if (planning) {
            const board = planningView(db);
            if (!allowed()) return withdraw();
            if (db.seq !== seq)
              return json(res, 409, { error: "Refresh the operator view" });
            return json(res, 200, board, accessRevision(session, binding));
          }
          const { status, body } =
            summary && summaries
              ? summaries.answer(summary, binding)
              : listing
                ? listing.answerAfterWait(binding)
                : {
                    status: 200,
                    body: {
                      ...workbenchView(db, enableLive),
                      televisions: televisions.list(),
                    },
                  };
          const service = allowed();
          if (!service) return withdraw();
          if (db.seq !== seq)
            return json(res, 409, { error: "Refresh the operator view" });
          // The summary body must stay identical to the CLI projection.
          if (summary)
            return json(
              res,
              status,
              body,
              status === 200 ? accessRevision(session, binding) : undefined,
            );
          return json(
            res,
            status,
            status === 200
              ? {
                  ...body,
                  ...(!listing && { service }),
                  accessRevision: accessRevision(session, binding),
                }
              : body,
          );
        }
        const cursor = /^\/api\/replay(?:\?after=([0-9]{1,12}))?$/.exec(url);
        if (
          cursor ||
          summary ||
          [
            "/api/git",
            "/api/planning",
            "/api/squad",
            "/api/exchange",
            "/api/live",
          ].includes(url)
        ) {
          const data = livePost
            ? liveBody
            : post
              ? await body(req, url === "/api/squad" ? 4096 : 2048)
              : null;
          if (until(digest(auth[1])) <= Date.now())
            return json(res, 401, { error: "Pair again" });
          db.refreshIfStale();
          if (!mayInspect(db)) {
            if (ownerView) stopSharing();
            return restricted(res, "Restricted by policy");
          }
          if (req.method === "GET") {
            if (cursor) {
              const after = Number(cursor[1] ?? 0);
              if (after > db.seq)
                return json(res, 409, {
                  error: "Future cursor",
                  sequence: db.seq,
                });
              return json(res, 200, replay(db, after));
            }
            if (url === "/api/git") return json(res, 200, gitSummary(db));
            if (url === "/api/exchange") {
              return json(
                res,
                200,
                await (await import("../exchange/index.js")).exchangeView(db),
              );
            }
          }
          if (post && data) {
            if (refuse(res, observe(true))) return;
            db.current();
            if (url === "/api/live") {
              const caller = digest(auth[1]);
              if (!enableLive || (owner && owner !== caller))
                return json(res, 403, {
                  error:
                    "Sharing requires the initiating session and explicit --live",
                });
              if (
                !["stop", "revoke"].includes(data.action) &&
                decide(db, "live.share", "control-center").decision !== "ALLOW"
              )
                return json(res, 403, { error: "Sharing disabled" });
              if (data.action === "start" && owner)
                return json(res, 409, { error: "Room already assigned" });
              if (data.action === "start") {
                owner = caller;
                expires = setTimeout(
                  stopSharing,
                  Math.max(0, until(caller) - Date.now()),
                );
              }
              try {
                const result = await manager.action(data as LiveRequest);
                if (
                  data.action === "start" &&
                  (owner !== caller || !sessions.has(caller))
                )
                  return json(res, 401, { error: "Session ended" });
                if (
                  data.action === "stop" ||
                  (data.action === "status" &&
                    !["ACTIVE", "CONNECTING"].includes(result.status))
                )
                  stopSharing();
                return json(res, 200, result);
              } catch (error) {
                if (data.action === "start" && owner === caller) stopSharing();
                const reason = error instanceof Error ? error.message : "";
                if (sharingReasons.has(reason) && policyReadable(db))
                  return json(res, 409, { error: reason });
                throw error;
              }
            }
            if (url === "/api/squad")
              try {
                const { action, version, squad, ...rest } = data;
                if (Object.keys(rest).length === 0) {
                  if (action === "draw" && Object.keys(data).length === 1)
                    return json(res, 200, newDraw());
                  // A mission of this service holds the writer lease.
                  const [running] = active.values();
                  if (action === "save")
                    return json(
                      res,
                      200,
                      saveSquad(db, version, squad, running?.lease),
                    );
                }
              } catch (e) {
                if (e instanceof SquadRefusal)
                  return json(res, e.statusCode, { error: e.message });
                throw e;
              }
            if (url === "/api/planning")
              try {
                return json(res, 200, planningCommand(db, data));
              } catch (e) {
                const code = (e as Data)?.statusCode;
                if (e instanceof Error && [400, 403, 409].includes(code))
                  return json(res, code, {
                    error: e.message,
                    sequence: db.seq,
                  });
                throw e;
              }
          }
          return json(res, 400, { error: "Unsupported method or payload" });
        }
        if (req.method === "GET" && url === "/api/extensions") {
          db.refreshIfStale();
          return json(res, 200, await extensionSnapshot(db));
        }
        const state = /^\/api\/state(?:\?after=([0-9]{1,12}))?$/.exec(url);
        if (req.method === "GET" && state) {
          if (!mayInspect(db))
            return restricted(
              res,
              "Project policy restricts one or more dashboard data sources",
            );
          db.refreshIfStale();
          const after = Number(state[1] ?? 0);
          if (after > db.seq)
            return json(res, 409, {
              error: "Cursor ahead of this journal",
              sequence: db.seq,
            });
          return json(res, 200, { ...snapshot(db, after), service: mode });
        }
        if (post && url === "/api/action") {
          const payload = await body(req);
          if (!payload)
            return json(res, 400, { error: "Use a small JSON command" });
          if (until(digest(auth[1])) <= Date.now())
            return json(res, 401, { error: "Pair again" });
          if (!mayInspect(db))
            return restricted(res, "Project policy restricts control commands");
          if (refuse(res, observe(true))) return;
          db.current();
          return await perform(db, payload, res, active);
        }
        return json(res, 404, { error: "Unknown local route" });
      } catch {
        if (ownerView) stopSharing();
        const mode = trusted ? observe() : null;
        if (mode && !mode.reads && refuse(res, mode)) return;
        // Then nobody knows what may still be read, and the page has to know.
        if (trusted && !policyReadable(db)) {
          withdrawAccess();
          return json(res, 409, {
            error: "The project policy cannot be read. Check its file.",
            reason: "POLICY_UNREADABLE",
          });
        }
        return json(res, 409, {
          error: "Refresh and inspect the journal, policy or active lease",
        });
      }
    },
  );
  server.maxConnections = 24;
  server.maxRequestsPerSocket = 120;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    service.publish();
  } catch (error) {
    server.close();
    service.close();
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE")
      throw Error(
        `Port ${port} is in use, perhaps by the Workbench of another project. Close that program or choose a free port with --port.`,
      );
    throw error;
  }
  // Close receipts left by a crashed service, once its lease has expired.
  // Leave interrupted supervisor work for the supervisor or an explicit resume.
  let reviewed = -1;
  const settle = () => {
    expireReaders(Date.now());
    // Requests never undo an interrupted write. The service does it here.
    if (!monitor.stopping)
      try {
        monitor.verifyOwner();
        undoInterrupted(db.root);
      } catch {
        /* The mode shows that the write is still interrupted. */
      }
    const mode = active.size ? recent() : observe();
    if (active.size || mode.status !== "READY") return;
    try {
      const writer = db.writerStatus();
      if (writer && writer.expires > Date.now()) return;
      db.follow();
      // An unprovable receipt stays so until the journal changes.
      if (reviewed === db.seq) return;
      const busy = settleCommands(db, {
        takeover: (_, r) => r.spec.origin !== "supervisor",
      });
      if (busy === null) reviewed = db.seq;
    } catch {
      /* Open receipts keep blocking their own missions. */
      reviewed = db.seq;
    }
  };
  settle();
  const settling = setInterval(settle, 5000).unref();
  const farewell = new Farewell(() => {
    sessions.clear();
    televisions.end();
    server.close();
    server.closeAllConnections();
  });
  let forced: NodeJS.Signals | undefined;
  const stop = (signal: NodeJS.Signals) => {
    if (monitor.stopping) {
      forced = signal;
      return farewell.end();
    }
    monitor.stopping = true;
    inbox?.close();
    stopSharing();
    const now = Date.now();
    farewell.begin([
      ...[...sessions].filter(([, s]) => s.until > now).map(([k]) => k),
      ...televisions.keys(),
    ]);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.once("close", () => {
    inbox?.close();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    clearInterval(settling);
    service.close();
    // A repeated signal does not wait for a mission that is still running.
    if (forced && active.size) process.kill(process.pid, forced);
  });
  // Use the service's live journal after the pairing key is in place.
  const git = observe().reads ? versionControl(db) : undefined;
  return {
    ...(git && "next" in git ? { versionControl: git } : {}),
    status: "LISTENING",
    url: origin,
    pairingFile: keyName,
    sharing: enableLive ? "LOOPBACK_PREVIEW_ONLY" : "DISABLED",
    instance: randomUUID(),
    stop: "Ctrl+C",
  };
}
