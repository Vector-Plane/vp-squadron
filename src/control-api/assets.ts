import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { check, pkg, safe } from "../policies/files.js";
const mime = new Map([
  ["js", "text/javascript"],
  ["html", "text/html"],
  ["css", "text/css"],
  ["woff2", "font/woff2"],
  ["png", "image/png"],
  ["txt", "text/plain"],
]);
export function workbenchAsset(url: string) {
  const path = url.split("?")[0];
  const file = /^\/(?:downloads\/|gallery\/|exchange\/)?$/.test(path)
    ? path + "index.html"
    : path;
  if (
    !/^\/(?:(?:downloads\/|gallery\/|exchange\/)?index\.html|mark\.png|_next\/static\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:js|css|woff2))$/.test(
      file,
    )
  )
    return;
  const target = safe(pkg, "apps/workbench/out" + file);
  if (!existsSync(target)) return;
  const bytes = readFileSync(target);
  const hashes = file.endsWith(".html")
    ? [...bytes.toString().matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
        .filter((m) => m[1])
        .map(
          (m) =>
            "'sha256-" +
            createHash("sha256").update(m[1]).digest("base64") +
            "'",
        )
    : [];
  return {
    bytes,
    headers: {
      "Content-Type": mime.get(file.split(".").at(-1)!)!,
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self' " +
        hashes.join(" ") +
        "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  };
}
export function ensureWorkbench() {
  check(
    workbenchAsset("/"),
    "This installation has no Workbench page. In a source checkout, run npm run build:ui. Otherwise install a package that contains the Workbench.",
  );
}
