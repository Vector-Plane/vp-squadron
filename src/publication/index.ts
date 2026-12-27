import { reviewedURLs } from "../resolver/index.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { atomic, safe } from "../policies/files.js";
import { type Entry as PublicRecord, valid } from "../domain/record.js";
function hash(text: string, format: "hex" | "base64" = "hex") {
  return createHash("sha256").update(text).digest(format);
}

function field(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 3000 ||
    /[<>@\\\p{Cc}\u202a-\u202e\u2066-\u2069]|:\/\/|\b(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[\w.-]+\.(?:internal|local|lan)|bearer|password|cookie|private key|api[_ -]?key|access[_ -]?token|secret|tenant[_ -]?id|customer[_ -]?id|prompt|credential)\b|[\w+/=-]{42,}/iu.test(
      value.normalize("NFKC"),
    )
  ) {
    throw new Error(
      "Unsafe public field. Supply short, reviewed plain text free of identifiers, markup and private details.",
    );
  }
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function references(items: unknown) {
  if (items === undefined) return "";
  if (!Array.isArray(items) || items.length > 18)
    throw Error("Invalid publication links");
  if (!items.length) return "";
  return (
    "<ul>" +
    items
      .map(({ label, url }) => {
        if (!reviewedURLs().includes(url) || !/^[a-zA-Z0-9.-]+$/.test(label))
          throw Error("Unreviewed documentation link");
        return (
          '<li><a rel="noreferrer" href="' +
          url.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
          '">' +
          field(label) +
          " official documentation</a></li>"
        );
      })
      .join("") +
    "</ul>"
  );
}
function id(value: unknown) {
  if (typeof value !== "string" || !/^[a-zA-Z][A-Za-z0-9_-]{0,39}$/.test(value))
    throw new Error("Invalid public ID");
  return field(value);
}

function diagram(graph: unknown) {
  if (graph === undefined) return "";
  const { nodes, edges } = graph as {
    nodes: { id: string; label: string }[];
    edges: { from: string; to: string }[];
  };
  if (
    !Array.isArray(nodes) ||
    !Array.isArray(edges) ||
    !edges.length ||
    nodes.length > 80 ||
    edges.length > 160
  )
    throw new Error("Provide up to 80 nodes and 160 directed edges");
  if (nodes.some((node) => field(node.label).length > 80))
    throw new Error("Use diagram labels under 80 characters");
  const labels = new Map(nodes.map((n) => [id(n.id), field(n.label)]));
  if (labels.size !== nodes.length) throw new Error("Duplicate diagram node");
  return (
    "<figure><figcaption>Component connections</figcaption><ul>" +
    edges
      .map((e) => {
        const a = labels.get(id(e.from)),
          b = labels.get(id(e.to));
        if (!a || !b) throw new Error("Unknown diagram endpoint");
        return (
          "<li><span>" +
          a +
          '</span><strong aria-hidden="true">⟶</strong><span class="sr"> to </span><span>' +
          b +
          "</span></li>"
        );
      })
      .join("") +
    "</ul></figure>"
  );
}
function check(
  r: PublicRecord | undefined,
  kind: string,
): asserts r is PublicRecord {
  if (
    !r ||
    r.apiVersion !== "squadron/v3" ||
    r.kind !== kind ||
    r.metadata?.classification !== "PUBLIC" ||
    !Number.isSafeInteger(r.metadata.version) ||
    r.metadata.version < 1
  )
    throw new Error("Public " + kind + " record required");
}

/** Project only curated copies. Never serialize private records into the site or its search index. */
export function render(records: PublicRecord[], output?: string) {
  records.forEach(valid);
  const sites = records.filter(
    (r) => r.kind === "Publication" && r.metadata.classification === "PUBLIC",
  );
  if (sites.length !== 1)
    throw new Error("Select exactly one PUBLIC Publication");
  const site = sites[0];
  check(site, "Publication");
  const { pages } = site.spec;
  if (
    !Array.isArray(pages) ||
    !pages.length ||
    pages.length > 150 ||
    new Set(pages).size !== pages.length
  )
    throw new Error("Allowlist 1–150 distinct pages");
  const title = field(site.spec.title);
  const revision = field(site.spec.revision);
  const contents: string[] = [];
  const sections = pages.map((key, i) => {
    const matches = records.filter((r) => r.metadata.id === id(key));
    if (matches.length !== 1)
      throw new Error("Missing or ambiguous public page");
    const page = matches[0];
    check(page, "Page");
    const { spec, metadata } = page;
    if (
      !Array.isArray(spec.paragraphs) ||
      !spec.paragraphs.length ||
      spec.paragraphs.length > 24
    )
      throw new Error("Supply 1–24 paragraphs per page");
    const heading = field(spec.title),
      number = String(i + 1).padStart(2, "0");
    contents.push(
      `<a href="#page-${key}"><small>${number}</small>${heading}</a>`,
    );
    return `<article id="page-${key}" tabindex="-1"><div class="kicker">${number} / ${field(spec.section)}</div>
 <h2><a href="#page-${key}">${heading}</a></h2><p class="lead">${field(spec.summary)}</p>
 ${diagram(spec.graph)}${spec.paragraphs.map((p) => "<p>" + field(p) + "</p>").join("")}
 ${references(spec.links)}
 <footer>Source · ${key} · v${metadata.version} · ${field(spec.revision)}</footer></article>`;
  });
  const asset = (name: string) =>
    readFileSync(
      new URL("../../site/" + name, import.meta.url),
      "utf8",
    ).replaceAll("\r\n", "\n");
  const css = asset("guide.css"),
    js = asset("guide.js");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash(js, "base64")}'; style-src 'sha256-${hash(css, "base64")}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${css}</style></head>
<body id="top"><a class="skip" href="#guide">Skip to guide</a>
<header><svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36"><path fill="currentColor" d="M1 17 34 3 14 20ZM34 3 22 34 16 22ZM9 23l5 1-9 6Z"/></svg>
<h1>${title}</h1><small>Revision ${revision}</small></header>
<div class="layout"><aside><label hidden>Search the guide<input type="search" placeholder="Search this guide"></label>
<nav aria-label="Contents">${contents.join("")}</nav><output></output></aside>
<main id="guide">${sections.join("")}<a href="#top">Back to contents ↑</a></main></div>
<script>${js}</script></body></html>\n`;
  if (output) atomic(safe(output, "index.html"), html);
  return {
    status: "BUILT",
    revision: site.spec.revision as string,
    pages: pages.length,
    digest: hash(html),
    file: "index.html",
    deployment: "NOT_EXECUTED",
  };
}
