"use client";
import { Credit, Mark, usePreferences } from "../controls";
export default function PublicCatalog() {
  const { controls, pt } = usePreferences();
  return (
    <main className="document">
      <div className="row">
        <Mark />
        {controls}
      </div>
      <h1>Exchange</h1>
      <p>
        {pt
          ? "Nenhum catálogo público assinado foi publicado. Consulte os manifestos no seu próprio computador."
          : "No signed public catalog has been published. Review local manifests on your computer."}
      </p>
      <section className="sheet">
        <h2>{pt ? "Descobrir pacotes locais" : "Discover local packages"}</h2>
        <pre>
          {[
            "squadron exchange list",
            "squadron exchange audit",
            "squadron exchange validate --all",
          ].join("\n")}
        </pre>
        <p>
          {pt
            ? "Uma assinatura confirma a origem conforme a raiz de confiança. A ativação exige aprovação independente."
            : "Signatures are checked against local trust roots. Activation requires separate approval."}
        </p>
      </section>
      <a href="/#exchange">
        {pt ? "Conectar ao catálogo local" : "Connect to the local catalog"}
      </a>
      <Credit pt={pt} />
    </main>
  );
}
