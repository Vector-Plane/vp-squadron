import type { Journal, Change } from "../storage/journal.js";
import { entry, type Data } from "../domain/record.js";
import { check } from "../policies/files.js";
import { publicWeb } from "../resolver/index.js";
import { resource } from "../resolver/catalog.js";
import { commit, metrics, paths, projections, type Collection } from "./registry.js";

/** Only reviewed catalog identities can be named. Never pass arbitrary source text
 * or product paths into a public Page. The operator approves the snapshot. */
export function project(
  db: Journal,
  c: Collection,
  policy: Data | undefined,
  execute: boolean,
  authorize: () => void,
) {
  check(
    policy &&
      policy.aggregates === true &&
      Array.isArray(policy.approved) &&
      policy.approved.length <= 18 &&
      typeof policy.revision === "string" &&
      /^[0-9.]{1,20}$/.test(policy.revision),
    "Provide an approved public projection policy",
  );
  const links: { label: string; url: string }[] = [],
    summaries: string[] = [];
  for (const name of new Set<string>(policy.approved)) {
    check(
      typeof name === "string" && /^[a-z0-9-]+:[a-z0-9.-]+$/.test(name),
      "Only catalog names may be public",
    );
    const [ecosystem, key] = name.split(":");
    const official = resource(ecosystem, key);
    check(official, "Unknown public catalog identity");
    const sources = c.sources.filter(
      (s) => s.ecosystem === ecosystem && s.technology === key,
    );
    if (!sources.length) continue;
    links.push({ label: key, url: official.url });
    const labels = sources.map((s) => {
      const local =
        s.method === "LOCAL_SIGNATURE"
          ? (s.match === "EXACT"
              ? "exact local signature"
              : "local version conflict") + " · "
          : "";
      const web = publicWeb(s);
      if (!web) return local + "page not retrieved";
      if (web.status === "STALE") return local + "stale page record";
      if (web.status === "BLOCKED") return local + "page blocked";
      if (web.status === "UNAVAILABLE" || !web.contentHash)
        return local + "page unavailable";
      if (web.status === "VERIFIED" && web.match === "COMPATIBLE_RANGE")
        return local + "compatible documentation range";
      if (web.match === "LATEST_ONLY") return local + "latest-only guide";
      return local + "unconfirmed applicability";
    });
    summaries.push(key + " · " + [...new Set(labels)].join(" / "));
  }
  const { coverage, edges } = c.stack,
    stats = metrics(c.sources, c.stack.items);
  const count = (kind: string) =>
    [...db.records.values()].filter((r) => r.kind === kind).length;
  const pages = [
    {
      title: "Technology stack",
      paragraphs: [
        coverage.total +
          " component and scope records. " +
          coverage.exact +
          " have exact version evidence. " +
          coverage.unresolved +
          " need version resolution.",
        coverage.direct +
          " direct dependency records and " +
          coverage.transitive +
          " transitive records. Toolchains and platform constraints are counted separately.",
      ],
    },
    {
      title: "Dependency matrix",
      paragraphs: [
        edges.length +
          " dependency relationships. " +
          edges.filter((e) => e.status === "SATISFIES_RANGE").length +
          " satisfy the recorded constraint and " +
          coverage.unknownEdges +
          " lack a comparison.",
        "A satisfied constraint still needs a build and behavior check.",
      ],
    },
    {
      title: "Architecture and blueprints",
      paragraphs: [
        "Select a command-line foundation, a single-process application with a web client, or a Flutter web client. Plan existing products without rewriting their architecture.",
        count("BlueprintSelection") +
          " design selections recorded. Reconcile template changes against the generated baseline and operator edits.",
      ],
    },
    {
      title: "Documentation library",
      links,
      paragraphs: [
        stats.verified +
          " current verified references. " +
          stats.unresolved +
          " records lack current verified documentation. Links identify official publishers. Local checks apply to installed signatures only.",
        ...summaries,
      ],
    },
    {
      title: "Compatibility and drift",
      paragraphs: [
        stats.stale +
          " stale primary references at snapshot time. Check release applicability before changing a dependency.",
        "Review version and platform differences within the authorized workspace. Plan migrations separately.",
      ],
    },
    {
      title: "Consultations and traceability",
      paragraphs: [
        count("Consultation") +
          " consultation packs recorded. " +
          count("Spec") +
          " specification records and " +
          count("ADR") +
          " architecture decisions tracked.",
        count("Mission") +
          " mission records. Evidence and independent review remain separate gates.",
      ],
    },
  ];
  // Separate, explicit consent. Only fixed first-party descriptions and counts leave the private registry.
  if (policy.governance === true) {
    pages.push(
      {
        title: "Engineering skills",
        paragraphs: [
          "The bundled inventory procedure checks the project baseline. The Git guard validates messages before a proposed commit.",
          "Manual skills require review. Loading instructions cannot grant tool access. No automatic attribution or commits.",
        ],
      },
      {
        title: "Plugin catalog",
        paragraphs: [
          "Declarative SDK 1.0.0 · Local read only",
          "A catalog contribution can report aggregate counts. No private packages are listed. Activation requires a compatible reviewed package. Review package rights before sharing.",
        ],
      },
      {
        title: "Assurance and release",
        paragraphs: [
          count("Conformance") +
            " conformance records and " +
            count("Gate") +
            " gate records at snapshot time.",
          "A collected observation still requires an independent decision. This guide conveys no release or deployment approval.",
        ],
      },
      {
        title: "Workbench",
        paragraphs: [
          "Pair a local browser to inspect tasks, runtime installations and evidence.",
          "Installation alone gives no authority to launch an agent. Use a portable project handoff when native execution is unavailable.",
        ],
      },
    );
  }
  const previous = [...db.records.entries()].filter(
    ([, r]) =>
      r.kind === "Publication" && r.metadata.classification === "PUBLIC",
  );
  check(previous.length <= 1, "Ambiguous publication");
  const [publication, site] = previous[0] ?? [
    "publication/guide.yaml",
    undefined,
  ];
  const batch: Change[] = projections(db.root, db.records, c);
  const keys: string[] = [];
  pages.forEach((page, i) => {
    const name = "technology-" + (i + 1),
      path = "publication/" + name + ".yaml";
    keys.push(name);
    const old = db.records.get(path);
    check(
      !old ||
        (old.metadata.id === name &&
          old.metadata.classification === "PUBLIC" &&
          old.spec.projection === "technology-v1"),
      "Reserved public path already occupied",
    );
    batch.push({
      path,
      record: entry(
        "Page",
        name,
        {
          title: page.title,
          section: "Engineering",
          summary: page.paragraphs[0],
          paragraphs: page.paragraphs.slice(1).length
            ? page.paragraphs.slice(1)
            : ["No individual technologies selected."],
          revision: policy.revision,
          projection: "technology-v1",
          links: page.links ?? [],
        },
        (old?.metadata.version ?? 0) + 1,
        "PUBLIC",
      ),
    });
  });
  batch.push({
    path: publication,
    record: entry(
      "Publication",
      site?.metadata.id ?? "guide",
      {
        ...site?.spec,
        title: site?.spec.title ?? "Engineering guide",
        revision: policy.revision,
        pages: [...new Set([...(site?.spec.pages ?? []), ...keys])],
      },
      (site?.metadata.version ?? 0) + 1,
      "PUBLIC",
    ),
  });
  batch.push(
    db.change(
      "publication/technology-view.yaml",
      "TechnologyView",
      "technology-view",
      {
        approved: policy.approved,
        revision: policy.revision,
        sections: keys,
        fingerprint: c.stack.fingerprint,
        aggregates: true,
      },
    ),
  );
  if (!execute) {
    authorize();
    return { status: "DRY_RUN", pages };
  }
  commit(db, batch, undefined, authorize);
  // A completed projection stays recorded even if the reader loses access.
  try {
    authorize();
    const inventory = db.records.get(paths.inventory)?.spec;
    if (
      inventory?.revision === c.current.revision &&
      inventory?.fingerprint === c.current.fingerprint
    )
      return { status: "PROJECTED", pages };
  } catch {
    // An unavailable policy or a changed journal cannot authorize disclosure.
  }
  return { status: "PROJECTED", pages: [], withheld: true };
}
