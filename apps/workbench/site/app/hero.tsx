"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { conversation, Guide, Screens } from "./scene";
import "./hero.css";

function Illustration({ speaker }: { speaker: string }) {
  return (
    <svg
      className="motion-layer"
      viewBox="1049.8 0 1122.2 724"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="signal">
          <stop stopColor="#deffff" />
          <stop offset=".28" stopColor="#4ef4ff" stopOpacity=".85" />
          <stop offset="1" stopColor="#16caff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill="#1c1c1e" d="M1512 139l65 13-3 36-65-14z" />
      <g className="ticket">
        <g transform="matrix(1 .215 -.08 1 1516 142)">
          <rect width="57" height="30" rx="3" fill="currentColor" />
          <path
            d="M8 9H33M8 17H24"
            stroke="#0a3756"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            className="check"
            d="M36 15l5 5 10-12"
            stroke="#073d32"
            strokeWidth="3"
            fill="none"
          />
        </g>
      </g>
      <Screens />
      {[
        [1435, 284, 154, 39],
        [1589, 323, 170, 42],
        [1584, 336, -58, 41],
        [1751, 378, -75, 47],
      ].map(([x, y, dx, dy], i) => (
        <g
          key={x}
          transform={`translate(${x} ${y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI}) scale(${Math.hypot(dx, dy) / 100} 1)`}
        >
          <g
            className="packet"
            style={{ animationDelay: [0, 1, 1.3, 2][i] + "s" }}
          >
            <ellipse rx="16" ry="16" fill="url(#signal)" />
            <circle r="3" fill="white" />
          </g>
        </g>
      ))}
      {[
        [1589, 323],
        [1759, 365],
      ].map(([x, y], i) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <ellipse
            className="pulse"
            rx="24"
            ry="12"
            stroke="#53eeff"
            strokeWidth="2"
            fill="none"
            style={{ animationDelay: 1 + i + "s" }}
          />
        </g>
      ))}
      <Guide speaker={speaker} />
    </svg>
  );
}

export function Hero({ pt, src }: { pt: boolean; src: string }) {
  const art = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, show] = useState(false);
  useLayoutEffect(() => {
    const element = art.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    let intersecting = rect.bottom > 0 && rect.top < window.innerHeight;
    const update = () => show(intersecting && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      update();
    });
    update();
    observer.observe(element);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const [turn, setTurn] = useState(0);
  const speaker = conversation[turn];
  const [role, line] = pt ? speaker.pt : speaker.en;
  useEffect(() => {
    if (!visible || paused) return;
    const guide = art.current?.querySelector("[data-guide]");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number;
    const sync = () => {
      window.clearTimeout(timer);
      if (motion.matches) return;
      const clock = guide?.getAnimations()[0];
      if (!clock) return;
      const period =
        Number(clock.effect?.getTiming().duration) / conversation.length;
      const t = Number(clock.currentTime);
      if (!Number.isFinite(period) || period <= 0) return;
      setTurn(Math.floor(t / period) % conversation.length);
      timer = window.setTimeout(sync, period - (t % period) + 40);
    };
    sync();
    motion.addEventListener("change", sync);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener("change", sync);
    };
  }, [visible, paused]);
  const label = paused
    ? pt
      ? "Retomar animação"
      : "Resume animation"
    : pt
      ? "Pausar animação"
      : "Pause animation";
  return (
    <div className="demo-room">
      <div className="art" ref={art} data-playing={visible && !paused}>
        <img src={src} alt="" fetchPriority="high" />
        <Illustration speaker={speaker.id} />
        <button
          type="button"
          id="hero-motion"
          aria-label={label}
          title={label}
          onClick={() => setPaused(!paused)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              d={paused ? "M5 3L15 9 5 15Z" : "M4 3h3v12H4zM11 3h3v12h-3z"}
            />
          </svg>
        </button>
      </div>
      <div className="script-line">
        <span data-demo-label="">
          {pt ? "Missão de exemplo" : "Example mission"}
        </span>
        <p id="demo-dialogue" data-speaker={speaker.id} aria-hidden="true">
          <strong>{role}</strong> {line}
        </p>
      </div>
    </div>
  );
}
