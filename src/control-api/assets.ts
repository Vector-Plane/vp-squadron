import { opendirSync, lstatSync, type BigIntStats } from "node:fs";
import { createHash } from "node:crypto";
import { check, pkg, safe, readBounded, unchangedFile } from "../policies/files.js";
const mime = new Map([
  ["js", "text/javascript"],
  ["html", "text/html"],
  ["css", "text/css"],
  ["woff2", "font/woff2"],
  ["png", "image/png"],
  ["txt", "text/plain"],
]);
const publicAsset =
  /^\/(?:(?:downloads\/|gallery\/|exchange\/)?index\.html|mark\.png|_next\/static\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:js|css|woff2))$/;
function assetName(url: string) {
  const path = url.split("?")[0];
  const file = /^\/(?:downloads\/|gallery\/|exchange\/)?$/.test(path)
    ? path + "index.html"
    : path;
  if (!publicAsset.test(file)) return;
  return file;
}
function asset(file: string, bytes: Buffer) {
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

// One bounded public build per service lifetime. Never serve a mix of files
// if the installation changes while a page is open. Stop before upgrading.
export function loadWorkbench() {
  const out = "apps/workbench/out";
  const files = new Map<string, ReturnType<typeof asset>>();
  const inspected = new Map<string, BigIntStats>();
  function inspect(url: string, directory: boolean) {
    check(!inspected.has(url), "Duplicate Workbench entry");
    const path = safe(pkg, out + url);
    const info = lstatSync(path, { bigint: true });
    check(
      directory ? info.isDirectory() : info.isFile(),
      "Unexpected page entry",
    );
    inspected.set(url, info);
    return { path, info };
  }
  let left = 64 * 1024 * 1024;
  let remaining = 4096;
  function visit(folder: string, depth: number) {
    check(depth <= 16, "Too many asset levels");
    const dir = opendirSync(inspect(folder, true).path);
    try {
      for (let entry; (entry = dir.readSync());) {
        check(--remaining >= 0, "Too many page entries");
        const url = folder + "/" + entry.name;
        if (
          /^\/(?:downloads|gallery|exchange|_next)$/.test(url) ||
          /^\/_next\/static(?:\/[a-zA-Z0-9_-]+)*$/.test(url)
        ) {
          check(entry.isDirectory(), "Unexpected page directory");
          visit(url, depth + 1);
        } else if (publicAsset.test(url)) {
          check(entry.isFile(), "Unexpected page file");
          const { path, info } = inspect(url, false);
          const bytes = readBounded(path, left, info);
          left -= bytes.length;
          files.set(url, asset(url, bytes));
        }
      }
    } finally {
      dir.closeSync();
    }
  }
  check(
    lstatSync(safe(pkg, out + "/index.html"), {
      throwIfNoEntry: false,
    })?.isFile(),
    "This installation has no Workbench page. In a source checkout, run npm run build:ui. Otherwise install a package that contains the Workbench.",
  );
  visit("", 0);
  for (const [url, before] of inspected) {
    const current = lstatSync(safe(pkg, out + url), { bigint: true });
    const same = before.isDirectory()
      ? current.isDirectory() &&
        current.dev === before.dev &&
        current.ino === before.ino &&
        current.ctimeNs === before.ctimeNs &&
        current.mtimeNs === before.mtimeNs &&
        current.size === before.size
      : unchangedFile(before, current);
    check(same, "Workbench build changed while loading");
  }
  check(files.has("/index.html"), "Workbench build changed while loading");
  const sum = createHash("sha256");
  for (const url of [...files.keys()].sort())
    sum
      .update(url + "\0")
      .update(createHash("sha256").update(files.get(url)!.bytes).digest());
  return {
    page: sum.digest("hex"),
    workbenchAsset(url: string) {
      const name = assetName(url);
      return name ? files.get(name) : undefined;
    },
  };
}
