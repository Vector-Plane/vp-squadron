"use client";
import { useState } from "react";
import { Icon } from "./controls";

type Controls = {
  page: number;
  total: number;
  size: number;
  onPage: (index: number) => void;
};

export function usePagination<T>(items: readonly T[], size = 12, filter = "") {
  const [cursor, set] = useState({ filter, page: 0 });
  const total = items.length;
  const page =
    cursor.filter === filter
      ? Math.max(0, Math.min(cursor.page, Math.ceil(total / size) - 1))
      : 0;
  if (cursor.filter !== filter || cursor.page !== page) set({ filter, page });
  const controls: Controls = {
    page,
    total,
    size,
    onPage: (index) => set({ filter, page: index }),
  };
  return { rows: items.slice(page * size, (page + 1) * size), controls };
}

export function Pagination({
  page,
  total,
  size,
  onPage,
  pt,
}: { pt: boolean } & Controls) {
  const pages = Math.ceil(total / size);
  const first = page * size + 1;
  const end = Math.min(total, first + size - 1);
  const locale = pt ? "pt-BR" : "en";
  const number = (n: number) => n.toLocaleString(locale);
  if (!total) return null;
  const range =
    (first === end ? number(first) : number(first) + "–" + number(end)) +
    (pt ? " de " : " of ") +
    number(total);
  const prev = pt ? "Página anterior" : "Previous page",
    next = pt ? "Próxima página" : "Next page";
  return (
    <div
      className="pagination"
      data-pagination=""
      role="group"
      aria-label={pt ? "Paginação" : "Pagination"}
    >
      <small aria-live="polite" aria-atomic="true">
        {range}
      </small>
      {pages > 1 && (
        <>
          <button
            type="button"
            title={prev}
            aria-label={prev}
            disabled={!page}
            onClick={() => onPage(page - 1)}
          >
            <Icon id="left" />
          </button>
          <label className="page-jump">
            <span>{page + 1}</span>
            <select
              value={page}
              onChange={(e) => onPage(Number(e.target.value))}
              aria-label={pt ? "Ir para a página" : "Jump to page"}
            >
              {Array.from({ length: pages }, (_, index) => (
                <option key={index} value={index}>
                  {index + 1} / {pages}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            title={next}
            aria-label={next}
            disabled={page + 1 >= pages}
            onClick={() => onPage(page + 1)}
          >
            <Icon id="right" />
          </button>
        </>
      )}
    </div>
  );
}
