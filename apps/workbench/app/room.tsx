"use client";
import { useEffect, useRef, useState } from "react";
import type { PageProps, Task, View } from "./types";
import { Pagination, usePagination } from "./pagination";
import { human } from "./labels";
import styles from "./room.module.css";

function tone(state: string) {
  switch (state) {
    case "VERIFIED":
    case "COMPLETED":
      return "green";
    case "BLOCKED":
    case "ESCALATED":
      return "amber";
    case "FAILED":
    case "REJECTED":
      return "red";
    case "RUNNING":
    case "IN_PROGRESS":
      return "accent-button";
    default:
      return "muted";
  }
}

const paths = {
  expand: "M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5",
  shrink: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5",
  rotateLeft: "M3 5v6h6 M3 11a9 9 0 1 1 2 7",
  rotateRight: "M21 5v6h-6 M21 11a9 9 0 1 0-2 7",
  reset:
    "M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  grid: "M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z",
  cube: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

type Seat = Task & { mission: string; moving: boolean };
const identity = (task: Seat) => JSON.stringify([task.mission, task.id]);
type Camera = {
  highlight: (seat: number) => void;
  reset: () => void;
  zoom: (factor: number) => void;
  rotate: (angle: number) => void;
};
function Scene({
  rows,
  selected,
  onPick,
  theme,
  pt,
  unavailable,
}: {
  rows: Seat[];
  selected: number;
  onPick: (identity: string) => void;
  theme: string;
  pt: boolean;
  unavailable: () => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    camera = useRef<Camera | null>(null);
  const signature = JSON.stringify(
    rows.map((r) => [r.mission, r.id, r.state, r.moving, r.action]),
  );
  const position = useRef({ signature, angle: 0.56, zoom: 1 });
  const fail = useRef(unavailable);
  const choice = useRef(selected);
  useEffect(() => {
    choice.current = selected;
    camera.current?.highlight(selected);
  }, [selected]);
  useEffect(() => {
    // A new palette needs a new renderer, but only new rows reset the view.
    if (position.current.signature !== signature)
      position.current = { signature, angle: 0.56, zoom: 1 };
    let closed = false,
      dispose = () => {};
    async function render() {
      const T = await import("three");
      const el = host.current;
      if (closed || !el) return;
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
      if (!gl) throw Error();
      const engine = new T.WebGLRenderer({
        canvas,
        context: gl,
        alpha: true,
        antialias: true,
      });
      engine.setPixelRatio(Math.min(1.6, window.devicePixelRatio));
      const scene = new T.Scene(),
        cam = new T.OrthographicCamera(-6, 6, 4, -4, 0.1, 120);
      const scale = getComputedStyle(document.documentElement);
      const color = (name: string) =>
        scale.getPropertyValue("--" + name).trim();
      const ray = new T.Raycaster();
      const cols = Math.min(4, Math.ceil(Math.sqrt(rows.length))),
        lines = Math.ceil(rows.length / cols);
      const room = new T.Group();
      scene.add(room);
      const key = new T.DirectionalLight(0xffffff, 2.0);
      key.position.set(4, 10, 2);
      const shadows = el.clientWidth >= 650 && rows.length <= 6;
      if (shadows) {
        engine.shadowMap.enabled = true;
        engine.shadowMap.type = T.PCFSoftShadowMap;
        key.castShadow = true;
        key.shadow.mapSize.set(1024, 1024);
        Object.assign(key.shadow.camera, {
          left: -6,
          right: 6,
          top: 6,
          bottom: -6,
          near: 0.5,
          far: 26,
        });
        key.shadow.camera.updateProjectionMatrix();
        key.shadow.normalBias = 0.012;
        key.shadow.bias = -0.0003;
      }
      scene.add(key, new T.HemisphereLight(0xffffff, 0x8b98a6, 1.65));
      const cube = new T.BoxGeometry(),
        sphere = new T.SphereGeometry(0.215, 16, 12);
      const tiles = new Map<
        number,
        InstanceType<typeof T.MeshStandardMaterial>
      >();
      const mats = new Map<
        string,
        InstanceType<typeof T.MeshStandardMaterial>
      >();
      function block(
        id: number,
        x: number,
        y: number,
        z: number,
        w: number,
        h: number,
        d: number,
        token: string,
        orb = false,
      ) {
        let mat = mats.get(token);
        if (!mat) {
          mat = new T.MeshStandardMaterial({
            color: color(token),
            roughness: 0.72,
          });
          mats.set(token, mat);
        }
        if (id >= 0 && y === 0) {
          mat = mat.clone();
          tiles.set(id, mat);
        }
        const mesh = new T.Mesh(orb ? sphere : cube, mat);
        mesh.position.set(x, y, z);
        mesh.scale.set(w, h, d);
        mesh.userData.index = id;
        mesh.castShadow = shadows && y > 0.1;
        mesh.receiveShadow = shadows;
        room.add(mesh);
        return mesh;
      }
      const motions: ((seconds: number) => void)[] = [];
      const W = cols * 2.65 + 0.75,
        D = lines * 2.55 + 0.75;
      block(-1, 0, -0.21, 0, W, 0.32, D, "sidebar");
      block(-1, 0, 0.23, -D / 2, W, 0.82, 0.12, "line-strong");
      block(-1, -W / 2, 0.23, 0, 0.12, 0.82, D, "line-strong");
      block(-1, 0, 0.65, -D / 2, W, 0.04, 0.1, "accent-line");
      block(-1, -W / 2, 0.65, 0, 0.1, 0.04, D, "accent-line");
      for (let n = 0; n < rows.length; n++) {
        const x = ((n % cols) - (cols - 1) / 2) * 2.65,
          z = (Math.floor(n / cols) - (lines - 1) / 2) * 2.55;
        const signal = tone(rows[n].state);
        block(n, x, 0, z, 2.54, 0.1, 2.44, "panel2");
        block(n, x, 0.39, z - 0.32, 1.65, 0.12, 0.8, "secondary");
        for (const i of [-1, 1])
          block(
            n,
            x + i * 0.68,
            0.21,
            z - 0.32,
            0.12,
            0.39,
            0.72,
            "line-strong",
          );
        block(n, x, 0.61, z - 0.48, 0.1, 0.36, 0.1, "sidebar");
        block(n, x, 0.93, z - 0.48, 1.07, 0.62, 0.09, "sidebar");
        block(n, x, 0.94, z - 0.43, 0.93, 0.48, 0.02, "inset");
        block(n, x - 0.16, 0.99, z - 0.4, 0.47, 0.065, 0.02, signal);
        block(n, x + 0.26, 0.92, z - 0.4, 0.22, 0.28, 0.02, signal);
        block(n, x - 0.23, 0.86, z - 0.4, 0.33, 0.04, 0.02, "secondary");
        block(n, x, 0.47, z - 0.09, 0.7, 0.04, 0.22, "sidebar");
        block(n, x, 0.36, z + 0.55, 0.63, 0.12, 0.52, "line-strong");
        block(n, x, 0.61, z + 0.48, 1.26, 1.22, 0.91, signal, true);
        const head = block(
          n,
          x,
          0.99,
          z + 0.45,
          0.94,
          1.05,
          1,
          "secondary",
          true,
        );
        const hair = block(
          n,
          x,
          1.09,
          z + 0.49,
          1.02,
          0.75,
          0.98,
          "line-strong",
          true,
        );
        const crown = block(n, x, 1.21, z + 0.45, 0.34, 0.098, 0.08, "sidebar");
        if (rows[n].moving) {
          // A rotating dial marks observed activity, not percentage or a model call.
          const pivot = new T.Group();
          pivot.position.set(x, 1.48, z - 0.38);
          const face = block(n, 0, 0, 0, 1.06, 1.06, 0.22, signal, true);
          const hand = block(
            n,
            0,
            0.083,
            0.054,
            0.043,
            0.195,
            0.028,
            "sidebar",
          );
          pivot.add(face, hand);
          room.add(pivot);
          const waiting = rows[n].action === "wait";
          motions.push((seconds) => {
            const phase = seconds * (waiting ? 2.5 : 4) + n;
            pivot.rotation.z = -phase;
            const nod = Math.sin(phase) * 0.046;
            head.position.z = z + 0.45 + nod;
            hair.position.z = z + 0.49 + nod;
            crown.position.z = z + 0.45 + nod;
            head.rotation.x = hair.rotation.x = nod * 2;
          });
        }
        block(n, x, 0.2, z + 0.55, 0.12, 0.32, 0.12, "line-strong");
        block(n, x, 0.11, z + 0.55, 0.62, 0.07, 0.11, "line-strong");
        block(n, x, 0.11, z + 0.55, 0.11, 0.07, 0.57, "line-strong");
        for (const sign of [-1, 1]) {
          block(
            n,
            x + sign * 0.258,
            0.7,
            z + 0.294,
            0.56,
            0.61,
            1.09,
            signal,
            true,
          );
          block(
            n,
            x + sign * 0.25,
            0.585,
            z + 0.205,
            0.42,
            0.41,
            0.76,
            signal,
            true,
          );
          block(
            n,
            x + sign * 0.252,
            0.58,
            z + 0.115,
            0.37,
            0.35,
            0.41,
            "secondary",
            true,
          );
          block(
            n,
            x + sign * 0.166,
            0.31,
            z + 0.21,
            0.16,
            0.36,
            0.15,
            "line-strong",
          );
          block(
            n,
            x + sign * 0.215,
            1.01,
            z + 0.45,
            0.21,
            0.46,
            0.48,
            "sidebar",
            true,
          );
        }
        block(n, x, 1.01, z + 0.266, 0.311, 0.125, 0.07, "sidebar");
        block(n, x, 0.59, z + 0.81, 0.58, 0.49, 0.1, "sidebar");
        block(n, x, 0.716, z + 0.87, 0.32, 0.045, 0.02, signal);
        block(n, x + 0.64, 0.54, z - 0.31, 0.15, 0.19, 0.15, "line-strong");
        block(n, x - 0.69, 0.53, z - 0.42, 0.15, 0.16, 0.15, "muted");
        block(n, x - 0.69, 0.68, z - 0.42, 0.4, 0.63, 0.42, "green", true);
        block(n, x + 0.64, 0.636, z - 0.31, 0.11, 0.012, 0.11, "inset");
        block(n, x, 0.08, z + 1.03, 1.2, 0.04, 0.06, signal);
      }
      let { angle, zoom } = position.current;
      let lastWidth = 0,
        lastHeight = 0;
      function paint() {
        if (closed || !el) return;
        const w = Math.max(el.clientWidth, 1),
          h = Math.max(el.clientHeight, 1);
        // Project the floor and the height of the desks onto the camera axes.
        const sin = Math.abs(Math.sin(angle)),
          cos = Math.abs(Math.cos(angle));
        const elevation = 0.68;
        const width = W * cos + D * sin;
        const height =
          (W * sin + D * cos) * Math.sin(elevation) +
          1.72 * Math.cos(elevation);
        const a = w / h;
        const half = (Math.max(width / a, height) * 0.548) / zoom;
        cam.left = -half * a;
        cam.right = half * a;
        cam.top = half;
        cam.bottom = -half;
        cam.position.set(
          Math.sin(angle) * 15,
          0.44 + Math.tan(elevation) * 15,
          Math.cos(angle) * 15,
        );
        cam.lookAt(0, 0.44, 0);
        cam.updateProjectionMatrix();
        if (w !== lastWidth || h !== lastHeight) {
          engine.setSize(w, h, false);
          lastWidth = w;
          lastHeight = h;
        }
        engine.render(scene, cam);
      }
      camera.current = {
        highlight(index) {
          tiles.forEach((mat, id) =>
            mat.color.set(color(id === index ? "accent-line" : "panel2")),
          );
          paint();
        },
        reset() {
          angle = 0.56;
          zoom = 1;
          paint();
        },
        zoom(f) {
          zoom = Math.max(0.55, Math.min(2.5, zoom * f));
          paint();
        },
        rotate(d) {
          angle += d;
          paint();
        },
      };
      canvas.onclick = (ev) => {
        const r = canvas.getBoundingClientRect();
        ray.setFromCamera(
          new T.Vector2(
            ((ev.clientX - r.left) / r.width) * 2 - 1,
            1 - (2 * (ev.clientY - r.top)) / r.height,
          ),
          cam,
        );
        const hit = ray.intersectObjects(room.children)[0]?.object.userData
          .index;
        if (hit >= 0 && rows[hit]) onPick(identity(rows[hit]));
      };
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      let frame = 0,
        lastPaint = 0;
      function animate(now: number) {
        if (closed || document.hidden || reduced.matches) return;
        if (now - lastPaint >= 50) {
          lastPaint = now;
          for (const move of motions) move(now / 1000);
          engine.render(scene, cam);
        }
        frame = requestAnimationFrame(animate);
      }
      function playback() {
        cancelAnimationFrame(frame);
        if (motions.length && !closed && !document.hidden && !reduced.matches)
          frame = requestAnimationFrame(animate);
      }
      document.addEventListener("visibilitychange", playback);
      reduced.addEventListener("change", playback);
      playback();
      const lost = () => {
        if (!closed) fail.current();
      };
      canvas.addEventListener("webglcontextlost", lost, { once: true });
      const ro = new ResizeObserver(paint);
      el.append(canvas);
      ro.observe(el);
      dispose = () => {
        position.current = { signature, angle, zoom };
        cancelAnimationFrame(frame);
        document.removeEventListener("visibilitychange", playback);
        reduced.removeEventListener("change", playback);
        ro.disconnect();
        canvas.removeEventListener("webglcontextlost", lost);
        canvas.remove();
        tiles.forEach((m) => m.dispose());
        cube.dispose();
        sphere.dispose();
        mats.forEach((m) => m.dispose());
        key.shadow.dispose();
        engine.dispose();
        engine.forceContextLoss();
        camera.current = null;
      };
      camera.current.highlight(choice.current);
    }
    render().catch(() => {
      if (!closed) fail.current();
    });
    return () => {
      closed = true;
      dispose();
    };
  }, [signature, onPick, theme]);
  const controls = [
    [
      "rotateLeft",
      pt ? "Girar à esquerda" : "Rotate left",
      () => camera.current?.rotate(-0.35),
    ],
    [
      "rotateRight",
      pt ? "Girar à direita" : "Rotate right",
      () => camera.current?.rotate(0.35),
    ],
    ["minus", pt ? "Afastar" : "Zoom out", () => camera.current?.zoom(1 / 1.2)],
    ["plus", pt ? "Aproximar" : "Zoom in", () => camera.current?.zoom(1.2)],
    [
      "reset",
      pt ? "Redefinir câmera" : "Reset camera",
      () => camera.current?.reset(),
    ],
  ] as const;
  return (
    <div className={styles.stage}>
      <div className={`scene ${styles.scene}`} aria-hidden="true" ref={host} />
      <div
        className={styles.tools}
        role="group"
        aria-label={pt ? "Câmera" : "Camera"}
      >
        {controls.map(([icon, label, action]) => (
          <button key={icon} aria-label={label} title={label} onClick={action}>
            <Icon name={icon} />
          </button>
        ))}
      </div>
    </div>
  );
}

function useFullScreen() {
  const room = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [fallback, setFallback] = useState(false);

  function restore() {
    setExpanded(false);
    setFallback(false);
    trigger.current?.focus({ preventScroll: true });
  }

  async function leave() {
    if (document.fullscreenElement === room.current && room.current) {
      try {
        await document.exitFullscreen();
      } catch {
        // Stay in sync with the browser if a native exit was denied.
        if (document.fullscreenElement === room.current) return;
      }
    }
    restore();
  }

  async function enter() {
    const node = room.current;
    if (!node) return;
    setExpanded(true);
    trigger.current?.focus({ preventScroll: true });
    try {
      if (document.fullscreenEnabled && node.requestFullscreen) {
        await node.requestFullscreen();
        return;
      }
    } catch {
      // Embedded browsers may expose the API but deny this document access.
    }
    setFallback(true);
  }

  useEffect(() => {
    const node = room.current;
    if (!expanded || !node) return;
    function sync() {
      if (document.fullscreenElement !== node) restore();
    }
    function key(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        // The shell's search control is outside the visible room.
        event.preventDefault();
        event.stopPropagation();
      }
      if (event.key === "Escape") {
        event.preventDefault();
        void leave();
      }
    }
    // Keep keyboard focus in the visible workspace, including the CSS fallback.
    const hidden: HTMLElement[] = [];
    for (
      let current = node;
      current.parentElement;
      current = current.parentElement
    ) {
      for (const sibling of current.parentElement.children) {
        if (
          sibling !== current &&
          sibling instanceof HTMLElement &&
          !sibling.inert
        ) {
          sibling.inert = true;
          hidden.push(sibling);
        }
      }
      if (current.parentElement === document.body) break;
    }
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("keydown", key);
      document.documentElement.style.overflow = overflow;
      hidden.forEach((sibling) => {
        sibling.inert = false;
      });
    };
  }, [expanded]);
  return {
    room,
    trigger,
    expanded,
    fallback,
    toggle: expanded ? leave : enter,
  };
}

// Motion is a short-lived projection of an active writer, never inferred from a role.
function useObservedTime(snapshot: View, stale: boolean) {
  const [expired, expire] = useState(0);
  const at = Date.parse(snapshot.at);
  const now = Math.max(at, expired);
  useEffect(() => {
    if (stale || !Number.isFinite(now)) return;
    let next = at + 6000;
    for (const mission of snapshot.missions)
      for (const task of mission.tasks)
        if (task.activeUntil && task.activeUntil > now)
          next = Math.min(next, task.activeUntil);
    if (next <= now) return;
    const timer = setTimeout(
      () => expire(Date.now()),
      Math.max(0, next - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [snapshot, stale, at, now]);
  return !stale && now < at + 6000 ? now : Infinity;
}

export default function Room({
  pt,
  state,
  query,
  stale,
  theme,
}: PageProps & { stale: boolean; theme: string }) {
  const observed = useObservedTime(state, stale);
  const [spatial, show] = useState(
      () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
    [failed, fail] = useState(false),
    [selection, pick] = useState("");
  const { room, trigger, expanded, fallback, toggle } = useFullScreen();
  const list = useRef<HTMLDivElement>(null);
  const all = state.missions
    .flatMap((m) =>
      m.tasks.map((t) => ({
        ...t,
        mission: m.id,
        moving:
          m.state === "RUNNING" &&
          t.state === "IN_PROGRESS" &&
          (t.activeUntil ?? 0) > observed,
      })),
    )
    .filter((t) =>
      [t.owner, t.mission, t.id, t.state, t.role]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
  const { rows, controls } = usePagination(all, 12, query);
  const absoluteIndex = selection
    ? all.findIndex((task) => identity(task) === selection)
    : -1;
  if (
    absoluteIndex >= 0 &&
    controls.page !== Math.floor(absoluteIndex / controls.size)
  )
    controls.onPage(Math.floor(absoluteIndex / controls.size));
  if (selection && absoluteIndex < 0) pick("");

  const { page, size } = controls;
  const start = page * size;
  const selected = Math.max(
      0,
      rows.findIndex((task) => identity(task) === selection),
    ),
    item = rows[selected];
  const sessionCount = new Set(
    all.map((t) => t.session).filter((id) => id !== "UNKNOWN" && id !== "—"),
  ).size;
  const cp = state.checkpoints.find((c) => c.mission === item?.mission);
  const t = (en: string, br: string) => (pt ? br : en);
  const fullLabel = expanded
    ? t("Exit full screen", "Sair da tela cheia")
    : t("Full screen", "Tela cheia");
  const sceneActive = spatial && !!item;
  useEffect(() => {
    pick("");
  }, [query]);
  useEffect(() => {
    const strip = list.current;
    const row = strip?.children[selected] as HTMLElement | undefined;
    if (!strip || !row) return;
    // Reveal the selected station without scrolling the document.
    const bounds = strip.getBoundingClientRect();
    const target = row.getBoundingClientRect();
    if (target.left < bounds.left || target.right > bounds.right)
      strip.scrollLeft += target.left - bounds.left;
    if (target.top < bounds.top || target.bottom > bounds.bottom)
      strip.scrollTop += target.top - bounds.top;
  }, [selected, page, sceneActive, expanded]);
  return (
    <section
      ref={room}
      className={styles.room}
      data-expanded={expanded}
      aria-label={t("Task stations", "Estações por tarefa")}
    >
      <div className={styles.bar}>
        <div className={styles.summary}>
          <h2>
            {t("Task stations", "Estações por tarefa")}{" "}
            <span>{all.length}</span>
          </h2>
          {sessionCount > 0 && (
            <small>
              {t("Distinct sessions", "Sessões distintas")} · {sessionCount}
            </small>
          )}
        </div>
        <div
          className={styles.switcher}
          role="group"
          aria-label={t("View", "Vista")}
        >
          <button
            aria-pressed={sceneActive}
            disabled={!item || failed}
            onClick={() => show(true)}
          >
            <Icon name="cube" /> 3D
          </button>
          <button aria-pressed={!sceneActive} onClick={() => show(false)}>
            <Icon name="grid" /> {t("Grid list", "Lista")}
          </button>
        </div>
        <button
          ref={trigger}
          className={styles.full}
          aria-label={fullLabel}
          title={fullLabel}
          onClick={toggle}
        >
          <Icon name={expanded ? "shrink" : "expand"} />
          <span>{fullLabel}</span>
        </button>
      </div>
      {failed && (
        <div role="status" className={styles.notice}>
          {t(
            "WebGL unavailable. Using the grid list.",
            "WebGL indisponível. Mostrando a lista.",
          )}
        </div>
      )}
      {fallback && expanded && (
        <div role="status" className={styles.notice}>
          {t(
            "Expanded in this tab. Press Esc to exit.",
            "Tela ampliada nesta aba. Pressione Esc para sair.",
          )}
        </div>
      )}
      {!item ? (
        <p className={styles.empty}>
          {t("No matching tasks.", "Nenhuma tarefa encontrada.")}
        </p>
      ) : (
        <div className={styles.workspace} data-spatial={sceneActive}>
          {sceneActive && (
            <Scene
              theme={theme}
              rows={rows}
              selected={selected}
              onPick={pick}
              unavailable={() => {
                fail(true);
                show(false);
              }}
              pt={pt}
            />
          )}
          <div
            ref={list}
            className={`stations ${styles.stations}`}
            role="group"
            aria-label={t("Choose a task", "Escolha uma tarefa")}
          >
            {rows.map((r, i) => (
              <button
                key={r.mission + "/" + r.id}
                title={`${r.mission} / ${r.id} · ${r.role} · ${r.state}`}
                aria-pressed={i === selected}
                onClick={() => pick(identity(r))}
              >
                <span className={styles.number}>
                  {String(start + i + 1).padStart(2, "0")}
                </span>
                <span className={styles.task}>
                  <strong>{r.id}</strong>
                  {!sceneActive && (
                    <small>
                      {r.mission} · {human(r.role, pt)}
                    </small>
                  )}
                </span>
                <span className={styles.status}>
                  <i data-tone={tone(r.state)} />
                  {human(r.state, pt)}
                </span>
              </button>
            ))}
          </div>
          <section
            className={styles.details}
            aria-live="polite"
            tabIndex={0}
            aria-label={t("Selected task", "Tarefa selecionada")}
          >
            <div className={styles.heading}>
              <h3>{item.id}</h3>
              <span className={styles.status}>
                <i data-tone={tone(item.state)} />
                {human(item.state, pt)}
              </span>
            </div>
            <dl>
              <dt>{t("Mission", "Missão")}</dt>
              <dd>{item.mission}</dd>
              <dt>{t("Owner", "Responsável")}</dt>
              <dd>
                {item.owner} · {human(item.role, pt)}
              </dd>
              <dt>{t("Action", "Ação")}</dt>
              <dd>{human(item.action, pt)}</dd>
              {item.state === "IN_PROGRESS" && (
                <>
                  <dt>{t("Activity", "Atividade")}</dt>
                  <dd>
                    {item.moving
                      ? t("Active session", "Sessão ativa")
                      : t("Unconfirmed", "Sem confirmação")}
                  </dd>
                </>
              )}
              <dt>{t("Effort", "Esforço")}</dt>
              <dd>{human(item.effort, pt)}</dd>
              <dt>{t("Session", "Sessão")}</dt>
              <dd>{human(item.session, pt)}</dd>
              <dt>Checkpoint</dt>
              <dd>{cp?.sequence ?? "—"}</dd>
              <dt>{t("Prerequisites", "Dependências")}</dt>
              <dd>{item.depends.join(", ") || "—"}</dd>
            </dl>
          </section>
        </div>
      )}
      <Pagination
        {...controls}
        onPage={(n) => {
          pick("");
          controls.onPage(n);
        }}
        pt={pt}
      />
    </section>
  );
}
