"use client";
import { Credit, Mark, usePreferences } from "../controls";
export default function Downloads() {
  const { controls, pt } = usePreferences();
  return (
    <main className="document">
      <div className="row">
        <Mark />
        {controls}
      </div>
      <h1>{pt ? "Distribuição" : "Downloads"}</h1>
      <p>
        {pt
          ? "Ainda não há versão estável publicada. Os pacotes locais de desenvolvimento não têm assinatura."
          : "No stable release has been published. Local development packages are unsigned."}
      </p>
      <section className="sheet">
        <h2>
          {pt
            ? "Compilar a partir do código revisado"
            : "Build from a reviewed source checkout"}
        </h2>
        <p>Linux x64 · Node 24.22.2 · npm 11.19.1</p>
        <pre>
          {[
            "npm ci --ignore-scripts",
            "npm --prefix apps/workbench ci --ignore-scripts",
            "npm run build",
            "npm run build:ui",
            "node dist/cli/index.js doctor --json",
          ].join("\n")}
        </pre>
      </section>
      <p>
        {pt
          ? "A verificação nativa em Windows e macOS continua pendente."
          : "Windows and macOS native qualification is pending."}
      </p>
      <a href="/">Workbench</a>
      <Credit pt={pt} />
    </main>
  );
}
