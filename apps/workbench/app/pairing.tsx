"use client";
import { useState, type ReactNode } from "react";
import { Credit, Mark, Icon } from "./controls";
function Topology() {
  const nodes = [
    [55, 145],
    [140, 60],
    [115, 272],
    [238, 158],
    [298, 284],
    [380, 78],
    [452, 229],
    [539, 127],
  ];
  const edges = [
    [0, 1],
    [0, 2],
    [1, 3],
    [2, 3],
    [3, 4],
    [3, 5],
    [5, 6],
    [4, 6],
    [6, 7],
    [5, 7],
    [3, 6],
  ];
  return (
    <svg className="topology" aria-hidden="true" viewBox="0 0 600 340">
      <defs>
        <pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="var(--pattern)" />
        </pattern>
      </defs>
      <rect width="600" height="340" fill="url(#dots)" />
      {edges.map(([from, to], i) => {
        const [x, y] = nodes[from],
          [u, v] = nodes[to],
          mid = (x + u) / 2;
        return (
          <path
            key={i}
            d={`M${x} ${y} C ${mid} ${y}, ${mid} ${v}, ${u} ${v}`}
            stroke={
              [2, 5, 9].includes(i) ? "var(--accent)" : "var(--graph-line)"
            }
            strokeWidth={1.6}
            fill="none"
          />
        );
      })}
      {nodes.map(([x, y], i) => (
        <g key={i} transform={`translate(${x} ${y})`}>
          <circle
            r={i === 3 ? 51 : 26}
            fill="var(--inset)"
            stroke="var(--line)"
          />
          <circle
            r={i === 3 ? 40 : 18}
            fill={i === 3 ? "var(--accent-bg)" : "var(--panel2)"}
            stroke="var(--accent-line)"
          />
          {i === 3 && <circle r="9" fill="var(--accent)" />}
        </g>
      ))}
    </svg>
  );
}
export default function Pairing({
  pt,
  controls,
  pair,
  error,
  good,
}: {
  pt: boolean;
  controls: ReactNode;
  pair: (file: File) => Promise<void>;
  error: string;
  good?: boolean;
}) {
  const [file, select] = useState<File>(),
    [pending, busy] = useState(false);
  return (
    <main className="pair">
      <section className="intro">
        <Mark />
        <div>
          <Topology />
          <h1>
            {pt
              ? "Seu projeto, no seu computador."
              : "Your project, on your machine."}
          </h1>
          <p>
            {pt
              ? "Acompanhe missões, tarefas e verificações com os dados locais do Maestro."
              : "Follow missions, work items and verification using your local Maestro journal."}
          </p>
        </div>
      </section>
      <section className="access">
        {controls}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (file && !pending) {
              busy(true);
              try {
                await pair(file);
              } finally {
                busy(false);
              }
            }
          }}
        >
          <div className="eyebrow">
            <Icon id="key" />
            {pt ? "ACESSO LOCAL" : "LOCAL ACCESS"}
          </div>
          <h2>{pt ? "Abra seu projeto" : "Open your workspace"}</h2>
          <p>
            {pt
              ? "Selecione a chave de acesso criada por"
              : "Choose the access key created by"}{" "}
            <code>squadron ui</code>{" "}
            {pt ? "na pasta do projeto." : "in your project folder."}
          </p>
          <label className="picker">
            <Icon id="docs" />
            <span>
              <b>
                {file
                  ? file.name
                  : pt
                    ? "Selecionar arquivo"
                    : "Choose key file"}
              </b>
              <small>.squadron/workbench.key</small>
            </span>
            <input
              type="file"
              id="pair-file"
              accept=".key"
              onChange={(e) => select(e.target.files?.[0])}
            />
          </label>
          <button
            className="primary"
            id="pair-submit"
            disabled={pending || !file}
          >
            {pending ? "…" : pt ? "Conectar" : "Connect"} <Icon id="arrow" />
          </button>
          {error && <p role={good ? "status" : "alert"}>{error}</p>}
          <details>
            <summary>
              {pt ? "Onde encontro a chave?" : "Where is my key?"}
            </summary>
            <p>
              {pt
                ? "Abra a pasta do projeto e mostre os arquivos ocultos. No Linux, use Ctrl+H. Use workbench.key. Um center.key que tenha ficado de uma versão anterior não abre esta tela."
                : "Show hidden files in the project directory. On Linux, press Ctrl+H. Use workbench.key. A center.key left by an earlier version does not open this page."}
            </p>
          </details>
          <p className="hint">
            <Icon id="sentinel" />
            {pt
              ? "A chave fica neste computador. A sessão expira em 30 minutos."
              : "The key stays on this computer. Sessions expire after 30 minutes."}
          </p>
        </form>
        <div className="public-links">
          <a href="/downloads/">{pt ? "Distribuição" : "Downloads"}</a>
          <a href="/exchange/">Exchange</a>
        </div>
      </section>
      <Credit pt={pt} />
    </main>
  );
}
