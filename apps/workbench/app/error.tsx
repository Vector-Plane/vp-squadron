"use client";
export default function ErrorBoundary({ reset }: { reset: () => void }) {
  return (
    <main className="document">
      <h1>Squadron</h1>
      <p role="alert">
        Unable to load this view. / Não foi possível abrir a página.
      </p>
      <button onClick={reset}>Retry / Tentar novamente</button>
    </main>
  );
}
