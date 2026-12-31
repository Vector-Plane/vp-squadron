import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { EventRow, PageProps } from "./types";
import { Table } from "./views";

function readRange(data: unknown, after: number, sequence: number): EventRow[] {
  const page = data as Record<string, unknown> | null;
  if (
    !page ||
    page.after !== after ||
    page.sequence !== sequence ||
    page.gap !== false ||
    !Array.isArray(page.events) ||
    page.events.length !== Math.min(100, sequence - after) ||
    page.more !== after + page.events.length < sequence
  )
    throw Error("Unavailable event range");
  return page.events.map((row, i) => {
    if (
      row?.sequence !== after + i + 1 ||
      typeof row.action !== "string" ||
      typeof row.kind !== "string" ||
      typeof row.at !== "string" ||
      !Number.isFinite(Date.parse(row.at)) ||
      typeof row.correlation !== "string"
    )
      throw Error("Invalid event");
    const { sequence, action, kind, at, correlation } = row;
    return { sequence, action, kind, at, correlation };
  });
}

// The key binds this component's state and timer to one page of one snapshot.
// Controls stay mounted for keyboard navigation across page boundaries.
function Range({
  pt,
  query,
  request,
  after,
  sequence,
  position,
  playing,
  rate,
  seek,
  play,
}: Pick<PageProps, "pt" | "query" | "request"> & {
  after: number;
  sequence: number;
  position: number;
  playing: boolean;
  rate: number;
  seek: Dispatch<SetStateAction<number>>;
  play: Dispatch<SetStateAction<boolean>>;
}) {
  const [events, set] = useState<EventRow[] | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    request("/api/replay?after=" + after)
      .then((data) => {
        if (current) set(readRange(data, after, sequence));
      })
      .catch(() => {
        if (current) {
          play(false);
          set(null);
        }
      });
    return () => {
      current = false;
    };
  }, [after, sequence, request, attempt, play]);
  useEffect(() => {
    if (!playing) return;
    if (events === null || position >= sequence) {
      play(false);
      return;
    }
    if (!events) return;
    const id = setTimeout(
      () => seek((p) => Math.min(sequence, p + 1)),
      1000 / rate,
    );
    return () => clearTimeout(id);
  }, [playing, rate, position, sequence, events, play, seek]);

  if (events === null)
    return (
      <div role="alert">
        <p>{pt ? "Trecho indisponível" : "Unavailable event range"}</p>
        <button
          onClick={() => {
            set(undefined);
            retry((n) => n + 1);
          }}
        >
          {pt ? "Tentar novamente" : "Retry"}
        </button>
      </div>
    );
  if (!events)
    return (
      <p role="status">{pt ? "Carregando histórico…" : "Loading history…"}</p>
    );
  return (
    <Table
      rows={events.filter((e) => e.sequence <= position).reverse()}
      pt={pt}
      query={query}
    />
  );
}

export default function Replay({ pt, request, state, query }: PageProps) {
  const [cursor, seek] = useState(1),
    [rate, speed] = useState(1),
    [playing, play] = useState(false);
  if (!Number.isSafeInteger(state.sequence) || state.sequence < 1)
    return (
      <p role="alert">
        {pt ? "Trecho indisponível" : "Unavailable event range"}
      </p>
    );
  const position = Math.min(cursor, state.sequence);
  if (position !== cursor) seek(position);
  const after = Math.floor((position - 1) / 100) * 100;
  return (
    <section className="sheet">
      <h2>{pt ? "Histórico · somente leitura" : "History · read only"}</h2>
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
        <a href="#activity">{pt ? "Voltar ao atual" : "Return to live"}</a>
      </div>
      <Range
        key={state.sequence + "/" + after}
        sequence={state.sequence}
        {...{ pt, request, query, after, position, rate, playing, play, seek }}
      />
    </section>
  );
}
