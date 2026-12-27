import * as fs from "node:fs";
import { createServer } from "node:http";
import { check, safe, pkg, digest } from "../policies/files.js";
import type { JournalWriter } from "../domain/journal.js";
import { files } from "../storage/journal.js";
import { load, valid, type Entry } from "../domain/record.js";
import { enforce } from "../governance/index.js";
import { trace } from "../specs/index.js";
import { render } from "../publication/index.js";
function preview(out: string, port: number, expected: string) {
  check(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    "Use port 1024..65535",
  );
  const html = fs.readFileSync(safe(out, "index.html"));
  check(digest(html) === expected, "Preview integrity mismatch");
  createServer((req, res) => {
    if (
      req.headers.host !== "127.0.0.1:" + port ||
      req.method !== "GET" ||
      !["/", "/index.html"].includes(req.url ?? "")
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    res.end(html);
  })
    .listen(port, "127.0.0.1", () =>
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + port })),
    )
    .once("error", (e) => {
      console.error(JSON.stringify({ error: e.message }));
      process.exitCode = 1;
    });
}

export function portal(
  db: JournalWriter,
  records: Entry[],
  viewing: boolean,
  useSample: boolean,
  port: number,
) {
  const out = safe(db.root, ".squadron/site");
  enforce(db, "docs.build", "public-portal");
  const build = records.find(
    (r) => r.kind === "Build" && r.metadata.id === "site-build",
  );
  if (viewing) check(build, "Build first");
  const sample = viewing ? build?.spec.sample : useSample;
  const base = pkg + "examples/sample-runbook";
  const pages = sample
    ? files(base).map((p) => valid(load(safe(base, p))))
    : records;
  trace(pages);
  const info = render(pages, viewing ? undefined : out);
  if (viewing) {
    check(build?.spec.digest === info.digest, "Stale preview. Build again");
    return preview(out, port, info.digest);
  }
  db.commit([
    db.change("publication/build.yaml", "Build", "site-build", {
      ...info,
      sample: useSample,
    }),
  ]);
  return info;
}
