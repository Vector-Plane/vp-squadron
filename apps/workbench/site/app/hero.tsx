"use client";

import { useEffect, useRef, useState } from "react";
import "./hero.css";

function Illustration() {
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
      {[
        [1223, 137, 1],
        [1499, 394, 0.87],
        [1928, 208, 0.9],
      ].map(([x, y, s], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s}) skewY(16)`}>
          {[51, 79, 38, 64, 34].map((width, j) => (
            <rect
              className="code"
              key={j}
              x={(j % 2) * 8}
              y={j * 12}
              height="3"
              rx="1"
              width={width}
              fill={j === 2 ? "#fbab6e" : "#75edff"}
              style={{ animationDelay: j * 0.18 - i * 1.25 + "s" }}
            />
          ))}
        </g>
      ))}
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
    </svg>
  );
}

export function Hero({ pt, src }: { pt: boolean; src: string }) {
  const art = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [visible, show] = useState(false);
  useEffect(() => {
    const element = art.current;
    if (!element) return;
    let intersecting = false;
    const update = () => show(intersecting && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      update();
    });
    observer.observe(element);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const label = paused
    ? pt
      ? "Retomar animação"
      : "Resume animation"
    : pt
      ? "Pausar animação"
      : "Pause animation";
  return (
    <div className="art" ref={art} data-playing={visible && !paused}>
      <img src={src} alt="" fetchPriority="high" />
      <Illustration />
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
          <path d={paused ? "M5 3L15 9 5 15Z" : "M4 3h3v12H4zM11 3h3v12h-3z"} />
        </svg>
      </button>
    </div>
  );
}
