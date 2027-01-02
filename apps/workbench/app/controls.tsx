"use client";
import { useEffect, useState } from "react";
import { usePreference } from "./tabs/preference";
const paths: Record<string, string> = {
  overview: "M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z",
  pipeline: "M4 4v16M12 4v10M20 4v13",
  agile: "M4 10a8 8 0 1 1 1 7M4 4v6h6M12 7v5l4 2",
  "squad-room": "M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10",
  architecture: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  knowledge:
    "M12 6C8 3 5 3 2 4v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-3-1-6-1-10 2v14",
  observatory: "M2 12h5l3-9 4 18 3-9h5",
  "engineering-lab": "M9 3h6M10 3v6l-7 11h18L14 9V3M7 14h10",
  sentinel: "M12 2 3 5v6q1 7 9 11 8-4 9-11V5zM8 11l3 3 5-5",
  git: "M6 6v12m12-12v1q0 5-6 5t-6 5M6 2a2 2 0 1 1 0 4 2 2 0 1 1 0-4m12 0a2 2 0 1 1 0 4 2 2 0 1 1 0-4M6 18a2 2 0 1 1 0 4 2 2 0 1 1 0-4",
  academy: "M2 9l10-5 10 5-10 5zM6 12v5q6 5 12 0v-5M22 9v9",
  infrastructure: "M3 3h18v7H3zM3 14h18v7H3zM7 6.5h2M7 17.5h2",
  finops: "M4 20V10m7 10V4m7 16v-6",
  docs: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4",
  replay: "M4 12a8 8 0 1 1 2 6M4 6v6h6M11 9l4 3-4 3z",
  exchange: "M3 7h17l-5-5M21 17H4l5 5",
  settings: "M3 6h8m5 0h5M3 18h4m5 0h9M11 4h5v4h-5zM7 16h5v4H7z",
  sharing:
    "M8 10l8-5m-8 9 8 5M3 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  menu: "M3 6h18M3 12h18M3 18h18",
  search: "M17 17l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  key: "M12 9a5 5 0 1 1 3 3L6 21H3v-4zM17 7h.01",
  exit: "M10 4H4v16h6M9 12h12l-4-4m4 4-4 4",
  bell: "M4 17h16l-2-5V9a6 6 0 1 0-12 0v3zM10 21h4",
  theme: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  close: "M5 5l14 14M5 19L19 5",
  globe:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20",
  system: "M3 4h18v13H3zM8 21h8M12 17v4",
  dark: "M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z",
  light:
    "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  contrast: "M12 2a10 10 0 1 0 0 20V2a10 10 0 1 1 0 20",
  down: "m6 9 6 6 6-6",
  layout: "M3 4h18v16H3zM9 4v16",
  refresh: "M20 4v6h-6M4 20v-6h6M20 10a8 8 0 0 0-15-2m-1 6a8 8 0 0 0 15 2",
  arrow: "M3 12h17m-6-6 6 6-6 6",
};
export function Icon({ id }: { id: string }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[id]} />
    </svg>
  );
}
export function Mark({ src = "/mark.png" }: { src?: string }) {
  return (
    <span className="brand">
      <img src={src} width="28" height="28" alt="" />
      <b>Squadron</b>
    </span>
  );
}
export function Credit({ pt }: { pt: boolean }) {
  return (
    <footer className="credit">
      <img src="/mark.png" alt="" width="23" height="23" />
      <span>
        <strong>VectorPlane</strong>
        <small>
          {pt
            ? "Direitos de marca reservados."
            : "All trademark rights reserved."}
        </small>
      </span>
    </footer>
  );
}
export function usePreferences() {
  const [language, speak] = usePreference("language"),
    [theme, choose] = usePreference("theme");
  const pt = language === "pt-BR";
  const [palette, showPalette] = useState("system");
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  useEffect(() => {
    const q = matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const next = theme === "system" ? (q.matches ? "light" : "dark") : theme;
      document.documentElement.dataset.theme = next;
      showPalette(next);
    };
    apply();
    q.addEventListener("change", apply);
    return () => q.removeEventListener("change", apply);
  }, [theme]);
  const change = pt ? "Mudar para inglês" : "Switch to Portuguese";
  const label = pt ? "Tema" : "Theme";
  const controls = (
    <div className="row prefs">
      <button
        title={change}
        aria-label={change}
        id="language"
        onClick={() => speak(pt ? "en" : "pt-BR")}
      >
        <Icon id="globe" />
      </button>
      <label className="theme-choice" title={label}>
        <Icon id={theme} />
        <select
          id="theme"
          aria-label={pt ? "Tema" : "Theme"}
          value={theme}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="system">{pt ? "Sistema" : "System"}</option>
          <option value="dark">{pt ? "Escuro" : "Dark"}</option>
          <option value="light">{pt ? "Claro" : "Light"}</option>
          <option value="contrast">
            {pt ? "Alto contraste" : "High contrast"}
          </option>
        </select>
      </label>
    </div>
  );
  return { pt, theme: palette, controls };
}
