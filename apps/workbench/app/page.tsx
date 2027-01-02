"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { without, type View, type RequestPort } from "./types";
import Pairing from "./pairing";
import { Desk } from "./desk";
import { usePreferences } from "./controls";
import { notice } from "./notices";
import {
  answered,
  explain,
  fresh,
  RequestError,
  type Service,
} from "./service";
import { Trust } from "./trust";
import { Typed, TypedContext } from "./typed";
const Shell = dynamic(() => import("./shell"), { ssr: false });
function showAnswer(render: () => void) {
  if (document.documentElement.hasAttribute("data-covered")) flushSync(render);
  else render();
}
// A partial snapshot cannot renew access to the previous board.
function snapshotTime(data: View & { version: number }) {
  if (
    data?.version !== 1 ||
    typeof data.at !== "string" ||
    !Number.isSafeInteger(data.sequence) ||
    data.sequence < 0 ||
    !data.project ||
    !data.permissions ||
    !["READY", "DEGRADED"].includes(data.service?.status ?? "") ||
    !Array.isArray(data.modules) ||
    !Array.isArray(data.checkpoints) ||
    !Array.isArray(data.events) ||
    !Array.isArray(data.missions) ||
    data.missions.some((m) => typeof m?.id !== "string" || !Array.isArray(m.tasks))
  ) return NaN;
  return Date.parse(data.at);
}
const lost = (e: Error) =>
  new RequestError(
    "No response from the local service.",
    undefined,
    undefined,
    e.name === "TimeoutError" ? "time" : "connection",
  );
export default function Workbench() {
  const preferences = usePreferences(),
    { pt } = preferences;
  const [withheld, hide] = useState(false),
    [typed] = useState(() => new Typed()),
    [desk] = useState(() => new Desk());
  // Invalidate in-flight reads synchronously, before React runs cleanup.
  // A response started before a return must never uncover the old view.
  const pollRevision = useRef(0);
  const update = useCallback(() => {
    pollRevision.current++;
    refresh((n) => n + 1);
  }, []);
  // The project data leaves the page and its memory before the next frame.
  const [trust] = useState(
    () =>
      new Trust(
        (withheld) => {
          typed.save();
          if (withheld) desk.withhold();
          else desk.release();
          if (withheld)
            flushSync(() => {
              hide(true);
              set((v) => v && without(v));
            });
          else hide(false);
        },
        (covered) => {
          const { dataset, lang } = document.documentElement;
          document.body.inert = covered;
          if (!covered) return void delete dataset.covered;
          dataset.covered = lang.startsWith("pt")
            ? "Conferindo com o serviço…"
            : "Checking with the service…";
          update();
        },
      ),
  );
  const [service, serve] = useState<Service>({ status: "CHECKING" });
  const [view, set] = useState<View>(),
    [error, alert] = useState(""),
    [tick, refresh] = useState(0),
    [stale, mark] = useState(false);
  const token = useRef(""),
    revision = useRef(0),
    [connected, connect] = useState(false);
  const forget = useCallback(() => {
    revision.current++;
    token.current = "";
    connect(false);
    set(undefined);
    mark(false);
    trust.clear();
    typed.clear();
    desk.clear();
    serve({ status: "CHECKING" });
  }, [trust, typed, desk]);
  const request: RequestPort = useCallback(
    async (path, payload) => {
      if (
        !/^\/api\/(?:[a-z-]+(?:\?after=\d+)?|summary\?mission=[\w.-]+&size=max)$/.test(
          path,
        )
      )
        throw Error("Unsupported route");
      const generation = revision.current;
      const readPlanning = path === "/api/planning" && !payload;
      const pending = fetch(path, {
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
        // The answer to a run arrives only when the mission stops.
        signal: AbortSignal.timeout(path === "/api/action" ? 120000 : 15000),
        method: payload ? "POST" : "GET",
        headers: {
          ...(token.current
            ? { Authorization: "Bearer " + token.current }
            : {}),
          ...(payload
            ? { "X-Squadron": "1", "Content-Type": "application/json" }
            : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      payload = undefined;
      const response = await pending.catch((e) => {
        throw lost(e);
      });
      if (generation !== revision.current)
        throw new RequestError("Session ended", response.status);
      if (response.status === 401) {
        forget();
        alert("PAIR_AGAIN");
        throw new RequestError("Session ended", response.status);
      }
      const result = await response.json().catch((e) => {
        if (path === "/api/workbench")
          throw new RequestError("Unreadable answer.", response.status);
        throw e.name === "SyntaxError"
          ? new RequestError("Unreadable answer.", response.status)
          : lost(e);
      });
      if (generation !== revision.current)
        throw new RequestError("Session ended", response.status);
      if (!response.ok) {
        throw new RequestError(
          result?.error ?? "Unavailable",
          response.status,
          response.status === 503 ? result?.service : undefined,
          undefined,
          result?.reason,
        );
      }
      if (path.startsWith("/api/summary?") || readPlanning)
        return {
          answer: result,
          accessRevision: response.headers.get("X-Squadron-Access-Revision"),
        };
      return result;
    },
    [forget],
  );
  // The status alone says whether the service ended something. Zero is no answer.
  const signOut = useCallback(
    (path: string) =>
      request(path, {}).then(
        () => 200,
        (e) => (e instanceof RequestError && e.status) || 0,
      ),
    [request],
  );
  // Send with the departing session, then clear the view before waiting.
  const end = useCallback(
    async (policy = false) => {
      const job = signOut("/api/logout");
      forget();
      alert(policy ? "POLICY" : "");
      const generation = revision.current;
      if (
        ![200, 401].includes(await job) &&
        generation === revision.current &&
        !token.current
      )
        alert(policy ? "POLICY_UNCONFIRMED" : "LEFT_UNCONFIRMED");
    },
    [forget, signOut],
  );
  // Too many requests is an answer: nothing ended, so this page stays too.
  const endAll = useCallback(async () => {
    const own = token.current;
    const status = await signOut("/api/logout-all");
    if (status === 429) return false;
    // Another poll can have cleared this session first. Keep a new pairing.
    if (token.current && token.current !== own) return true;
    forget();
    alert(status === 200 ? "ALL_ENDED" : "ALL_UNCONFIRMED");
    return true;
  }, [forget, signOut]);
  useEffect(() => {
    if (!connected) return;
    const timeout = setTimeout(() => {
      forget();
      alert("EXPIRED");
    }, 1800000);
    const leave = () => forget();
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("pagehide", leave);
    };
  }, [connected, forget]);
  useEffect(() => {
    if (!connected) return;
    trust.open();
    return () => trust.close();
  }, [connected, trust]);
  useEffect(() => {
    if (!connected) return;
    const enterRoom = () => {
      if (["#squad-room", "#tasks"].includes(location.hash)) update();
    };
    // A hidden page asks nothing. On return its data is old until an answer.
    const turn = () => {
      serve((s) => (fresh(s) ? { status: "CHECKING" } : s));
      update();
    };
    window.addEventListener("hashchange", enterRoom);
    document.addEventListener("visibilitychange", turn);
    return () => {
      window.removeEventListener("hashchange", enterRoom);
      document.removeEventListener("visibilitychange", turn);
    };
  }, [connected, update]);
  useEffect(() => {
    if (!connected) return;
    const turn = pollRevision.current;
    let active = true,
      timer: number;
    async function poll() {
      if (document.hidden || turn !== pollRevision.current) return;
      const generation = revision.current;
      const started = trust.sample();
      let leaving = false, received = false;
      try {
        const data = await request("/api/workbench");
        received = true;
        if (turn !== pollRevision.current || document.hidden) return;
        const made = snapshotTime(data);
        if (
          !Number.isFinite(made) ||
          made <= 0 ||
          !trust.current(started, made)
        )
          throw Error();
        if (active) {
          showAnswer(() => {
            set(data);
            mark(false);
            serve((s) => answered(s, data.service));
          });
          trust.good(made);
        }
      } catch (error) {
        // The session already ended, and its reason is on the page.
        if (generation !== revision.current) return;
        const known = error instanceof RequestError ? error : null;
        // Only a policy refusal ends the session. A 409 says that the service
        // could not read now, so the page keeps what it has and tries again.
        if (known?.status === 403) return void end(true);
        if (turn !== pollRevision.current || document.hidden) return;
        leaving = known?.service?.status === "STOPPING";
        if (active && trust.current(started)) {
          showAnswer(() => {
            mark(true);
            serve((s) => explain(s, error));
          });
          // An invalid snapshot cannot release the cover after suspension.
          if (!received && (!known?.status || known.status >= 400))
            trust.failed(known?.reason);
        }
      }
      // The service waits seven seconds for each page to read that it stops.
      const watching = ["#squad-room", "#tasks"].includes(location.hash);
      if (active)
        timer = window.setTimeout(
          poll,
          leaving ? 1000 : watching ? 2000 : 6000,
        );
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [connected, request, end, tick, trust]);
  // Two missed reads, or a suspended machine, end the claim of current data.
  useEffect(() => {
    if (!view || !fresh(service)) return;
    const id = setInterval(() => {
      if (Date.now() - Date.parse(view.at) > 15000)
        serve({ status: "CHECKING" });
    }, 1000);
    return () => clearInterval(id);
  }, [view, service]);
  async function pair(file: File) {
    try {
      if (file.size > 66 || file.name !== "workbench.key") throw Error();
      const key = (await file.text()).trim();
      if (!/^[a-f0-9]{64}$/.test(key)) throw Error();
      const result = await request("/api/pair", { key });
      token.current = result.session;
      alert("");
      connect(true);
    } catch {
      alert("WRONG_KEY");
    }
  }
  if (!connected)
    return <Pairing {...preferences} pair={pair} {...notice(error, pt)} />;
  if (!view)
    return (
      <main className="document">
        <p role="status">
          {stale
            ? pt
              ? "Serviço indisponível"
              : "Service unavailable"
            : pt
              ? "Lendo o diário local…"
              : "Reading local journal…"}
        </p>
        {stale && (
          <button onClick={update}>{pt ? "Tentar novamente" : "Retry"}</button>
        )}
        <button onClick={() => end()}>{pt ? "Sair" : "Sign out"}</button>
      </main>
    );
  const shell = (
    // A new shell each time, because the functions of the old one remember what
    // was on the page when they were made.
    <Shell
      key={withheld ? "withheld" : "open"}
      desk={desk}
      {...preferences}
      state={view}
      withheld={withheld}
      request={request}
      service={service}
      refresh={update}
      logout={() => end()}
      logoutAll={endAll}
    />
  );
  return <TypedContext.Provider value={typed}>{shell}</TypedContext.Provider>;
}
