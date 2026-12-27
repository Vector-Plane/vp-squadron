"use client";
import { Credit, Mark, Icon, usePreferences } from "../controls";
import { Table } from "../views";
export default function Gallery() {
  const { controls, pt } = usePreferences();
  return (
    <main className="document">
      <div className="row">
        <Mark />
        {controls}
      </div>
      <h1>{pt ? "Componentes · demonstração" : "Components · demo"}</h1>
      <p>
        {pt
          ? "Dados sintéticos, sem conexão com o projeto."
          : "Synthetic examples, disconnected from project data."}
      </p>
      <section className="sheet">
        <h2>Workbench kit 1.0.0</h2>
        <div className="row tools">
          <button className="primary" onClick={() => window.print()}>
            {pt ? "Imprimir" : "Print"}
          </button>
          <button disabled>{pt ? "Indisponível" : "Unavailable"}</button>
          <span className="ok">
            <Icon id="sentinel" /> OK
          </span>
          <span className="warn">{pt ? "Revisão" : "Review"}</span>
        </div>
        <label>
          {pt ? "Entrada de exemplo" : "Example field"}
          <input />
        </label>
        <Table rows={[{ name: "Example", status: "DEMO" }]} pt={pt} />
      </section>
      <a href="/">Workbench</a>
      <Credit pt={pt} />
    </main>
  );
}
