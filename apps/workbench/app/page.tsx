"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { View, RequestPort } from "./types";
import Pairing from "./pairing";
import { usePreferences } from "./controls";
const Shell = dynamic(() => import("./shell"), { ssr: false });
export default function Workbench() {
  const preferences = usePreferences(),
    { pt } = preferences;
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
  }, []);
  const request: RequestPort = useCallback(
    async (path, payload) => {
      if (!/^\/api\/[a-z]+(?:\?after=\d+)?$/.test(path))
        throw Error("Unsupported route");
      const generation = revision.current;
      const response = await fetch(path, {
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(15000),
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
      const result = await response.json();
      if (generation !== revision.current) throw Error("Session ended");
      if (!response.ok) {
        if (
          response.status === 401 ||
          ([403, 409].includes(response.status) && path === "/api/workbench")
        ) {
          forget();
          alert("Pair again. / Conecte novamente.");
        }
        throw Error(result.error ?? "Unavailable");
      }
      return result;
    },
    [forget],
  );
  useEffect(() => {
    if (!connected) return;
    const timeout = setTimeout(() => {
      forget();
      alert("Session expired. / Sessão expirada.");
    }, 1800000);
    const leave = () => forget();
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("pagehide", leave);
    };
  }, [connected, forget]);
  const update = useCallback(() => refresh((n) => n + 1), []);
  useEffect(() => {
    if (!connected) return;
    const enterRoom = () => {
      if (location.hash === "#squad-room" && !document.hidden) update();
    };
    window.addEventListener("hashchange", enterRoom);
    document.addEventListener("visibilitychange", enterRoom);
    return () => {
      window.removeEventListener("hashchange", enterRoom);
      document.removeEventListener("visibilitychange", enterRoom);
    };
  }, [connected, update]);
  useEffect(() => {
    if (!connected) return;
    let active = true,
      timer: number;
    async function poll() {
      try {
        const data = await request("/api/workbench");
        if (data.version !== 1 || !Array.isArray(data.modules)) throw Error();
        if (active) {
          set(data);
          mark(false);
        }
      } catch {
        if (active) mark(true);
      }
      const watching = location.hash === "#squad-room" && !document.hidden;
      if (active) timer = window.setTimeout(poll, watching ? 2000 : 8000);
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [connected, request, tick]);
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
      alert(
        pt
          ? "Use o arquivo workbench.key da instância atual."
          : "Choose the workbench.key from the running instance.",
      );
    }
  }
  async function logout() {
    const job = request("/api/logout", {});
    forget();
    await job.catch(() => {});
  }
  if (!connected) return <Pairing {...preferences} pair={pair} error={error} />;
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
        <button onClick={logout}>{pt ? "Sair" : "Sign out"}</button>
      </main>
    );
  return (
    <Shell
      {...preferences}
      state={view}
      request={request}
      stale={stale}
      refresh={update}
      logout={logout}
    />
  );
}
