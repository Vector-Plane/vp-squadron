import { useEffect, useState } from "react";
import type { EventRow, PageProps } from "./types";
import { Table } from "./views";
export default function Replay({ pt, request, state, query }: PageProps) {
  const [position, seek] = useState(1),
    [rate, speed] = useState(1),
    [playing, play] = useState(false);
  const after = Math.floor((position - 1) / 100) * 100;
  const [page, set] = useState<{
      events: EventRow[];
      gap: boolean;
      after: number;
    }>(),
    [error, fail] = useState(false);
  useEffect(() => {
    let current = true;
    fail(false);
    request("/api/replay?after=" + after)
      .then((r) => {
        if (current) set(r);
      })
      .catch(() => {
        if (current) fail(true);
      });
    return () => {
      current = false;
    };
  }, [after, request, state.sequence]);
  useEffect(() => {
    if (!playing || page?.after !== after || error || page.gap) return;
    if (position >= state.sequence) {
      play(false);
      return;
    }
    const id = setTimeout(() => seek((p) => p + 1), 1000 / rate);
    return () => clearTimeout(id);
  }, [playing, rate, position, state.sequence, error, page, after]);
  return (
    <section className="sheet">
      <h2>{pt ? "Histórico · somente leitura" : "History · read only"}</h2>
      {(page?.gap || error) && (
        <p role="alert">
          {pt ? "Trecho indisponível" : "Unavailable event range"}
        </p>
      )}
      <div className="row tools">
        <button onClick={() => play(!playing)}>
          {playing ? (pt ? "Pausar" : "Pause") : pt ? "Reproduzir" : "Play"}
        </button>
        <select
          aria-label={pt ? "Velocidade" : "Speed"}
          onChange={(e) => speed(+e.target.value)}
        >
          {[1, 2, 4].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <input
          type="range"
          aria-label={pt ? "Evento" : "Event"}
          min={1}
          max={state.sequence}
          value={position}
          onChange={(e) => seek(+e.target.value)}
        />
        <output>
          {position} / {state.sequence}
        </output>
        <a href="#overview">{pt ? "Voltar ao atual" : "Return to live"}</a>
      </div>
      {page?.after === after && (
        <Table
          rows={page.events.filter((e) => e.sequence <= position).reverse()}
          pt={pt}
          query={query}
        />
      )}
    </section>
  );
}
