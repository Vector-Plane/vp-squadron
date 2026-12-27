import * as fs from "node:fs";
import { gunzipSync } from "node:zlib";
import semver from "semver";
import { check, digest, safe, pkg } from "../policies/files.js";
import type { Data } from "../domain/record.js";

export interface Release {
  version: string;
  sha256: string;
  tree: string;
  schema: string;
  files: number;
  bytes: number;
}
export const limit = 48 * 1024 * 1024;
export function readBounded(file: string, bytes: number) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const s = fs.fstatSync(fd);
    check(
      s.isFile() && s.nlink === 1 && s.size <= bytes,
      "Unsafe or oversized distribution input",
    );
    const b = Buffer.alloc(s.size);
    check(
      fs.readSync(fd, b) === s.size && fs.fstatSync(fd).size === s.size,
      "Input changed while reading",
    );
    return b;
  } finally {
    fs.closeSync(fd);
  }
}

// A narrow allowlist for the regular-file USTAR records produced by npm pack.
// Never delegate arbitrary names, ownership or permissions to an extraction utility.
function unpack(bytes: Buffer) {
  let buf: Buffer;
  try {
    buf = gunzipSync(bytes, { maxOutputLength: limit });
  } catch {
    throw Error("Expected a bounded gzip-compressed npm package");
  }
  const files = new Map<string, Buffer>();
  const directories = new Set<string>();
  let i = 0;
  while (i + 512 <= buf.length && buf[i] !== 0) {
    const h = buf.subarray(i, i + 512);
    const octal = (start: number, size: number) => {
      const s = h
        .toString("latin1", start, start + size)
        .replace(/[\0 ]+$/g, "")
        .trim();
      check(/^[0-7]+$/.test(s), "Malformed USTAR field");
      return parseInt(s, 8);
    };
    check(
      h.toString("latin1", 257, 265) === "ustar\u000000" &&
        h[156] === 48 &&
        h.subarray(157, 257).every((x) => x === 0),
      "Only regular npm USTAR entries supported",
    );
    const checksum = h.reduce(
      (sum, b, n) => sum + (n >= 148 && n < 156 ? 32 : b),
      0,
    );
    check(octal(148, 8) === checksum, "Damaged tar header");
    const field = (a: number, b: number) =>
      h.toString("latin1", a, b).replace(/\0+$/, "");
    const prefix = field(345, 500);
    const name = (prefix ? prefix + "/" : "") + field(0, 100);
    const parts = name.split("/");
    check(
      parts.shift() === "package" &&
        parts.length > 0 &&
        parts.length <= 20 &&
        parts.every(
          (x) =>
            /^[a-zA-Z0-9_.@+-]+$/.test(x) &&
            x !== "." &&
            x !== ".." &&
            !/^\.(?:env|git$|npmrc|squadron)|\.(?:pem|key|node|sqlite)$/i.test(
              x,
            ),
        ),
      "Unsafe package path",
    );
    const file = parts.join("/");
    check(
      files.size < 4096 && !files.has(file) && !directories.has(file),
      "Duplicate path or excessive distribution",
    );
    for (let j = 1; j < parts.length; j++) {
      const dir = parts.slice(0, j).join("/");
      check(!files.has(dir), "Package file shadows a directory");
      directories.add(dir);
    }
    const size = octal(124, 12);
    i += 512;
    check(i + size <= buf.length, "Truncated archive");
    files.set(file, buf.subarray(i, i + size));
    i += Math.ceil(size / 512) * 512;
  }
  check(
    buf.length >= i + 1024 &&
      buf.length % 512 === 0 &&
      buf.subarray(i).every((n) => !n),
    "Unexpected USTAR trailer",
  );
  return files;
}
export function tree(files: Map<string, Buffer>) {
  return digest(
    JSON.stringify(
      [...files.keys()].sort().map((k) => [k, digest(files.get(k)!)]),
    ),
  );
}
function metadata(files: Map<string, Buffer>, path: string): Data {
  const val = files.get(path);
  check(val && val.length <= 262144, "Missing or oversized package metadata");
  let data;
  try {
    data = JSON.parse(val.toString());
  } catch {
    throw Error("Malformed package metadata");
  }
  check(
    data &&
      typeof data.name === "string" &&
      semver.valid(data.version) &&
      !["preinstall", "install", "postinstall"].some((k) =>
        Object.hasOwn(data.scripts ?? {}, k),
      ),
    "Invalid package identity or installation hooks",
  );
  return data;
}
export function archive(root: string, file: string, expected: string) {
  check(
    typeof expected === "string" && /^[0-9a-f]{64}$/.test(expected),
    "Supply the SHA-256 of an independently reviewed package using --sha256",
  );
  check(
    typeof file === "string" &&
      file.endsWith(".tgz") &&
      !/(^|[/\\])(?:\.env|\.git|\.squadron|node_modules|runbook)(?:[/\\]|$)/i.test(
        file,
      ),
    "Provide --file with a local .tgz in the staging directory",
  );
  const raw = readBounded(safe(root, file), 12 * 1024 * 1024);
  check(digest(raw) === expected, "Distribution SHA-256 mismatch");
  const files = unpack(raw);
  const manifest = metadata(files, "package.json");
  check(
    manifest.name === "@vectorplane/squadron" &&
      manifest.private === true &&
      manifest.license === "SEE LICENSE IN LICENSE.md" &&
      files.has("LICENSE.md") &&
      manifest.type === "module" &&
      manifest.bin?.squadron === "dist/cli/index.js" &&
      /^3\.\d+\.\d+$/.test(manifest.version) &&
      semver.satisfies(manifest.version, "^3.0.0") &&
      semver.satisfies(process.version, manifest.engines?.node ?? "invalid") &&
      !manifest.os &&
      !manifest.cpu,
    "Incompatible Squadron package, engine or platform constraint",
  );
  const bundled = new Set<string>(),
    todo: Data[] = [manifest];
  for (const info of todo) {
    check(
      typeof info.dependencies === "undefined" ||
        (typeof info.dependencies === "object" && info.dependencies !== null),
      "Invalid dependency map",
    );
    for (const [name, range] of Object.entries(info.dependencies ?? {})) {
      check(
        /^[a-z0-9][a-z0-9_.-]*$/.test(name) && typeof range === "string",
        "Only flat npm release dependencies supported",
      );
      const dep = metadata(files, "node_modules/" + name + "/package.json");
      check(
        dep.name === name &&
          semver.satisfies(dep.version, range) &&
          (info !== manifest || range === dep.version),
        "Bundled dependency version mismatch",
      );
      if (!bundled.has(name)) {
        bundled.add(name);
        todo.push(dep);
      }
    }
  }
  check(
    bundled.size > 0 && bundled.size <= 64,
    "Use npm pack with production dependencies bundled",
  );
  for (const name of files.keys()) {
    if (name.startsWith("node_modules/"))
      check(
        bundled.has(name.split("/")[1]) &&
          !name.slice(13).includes("/node_modules/"),
        "Unexpected bundled package",
      );
  }
  const schema = digest(
    fs.readFileSync(safe(pkg, "schemas/record.schema.json")),
  );
  check(
    [
      "dist/cli/index.js",
      "dist/distribution/index.js",
      "SQUADRON.md",
      "config/skills/catalog.json",
      "config/plugins/trust.yaml",
      "schemas/record.schema.json",
      "schemas/distribution.schema.json",
    ].every((n) => files.has(n)) &&
      digest(files.get("schemas/record.schema.json")!) === schema,
    "Missing release assets or incompatible journal schema",
  );
  const release: Release = {
    version: manifest.version,
    sha256: expected,
    tree: tree(files),
    schema,
    files: files.size,
    bytes: [...files.values()].reduce((n, b) => n + b.length, 0),
  };
  return { files, release };
}
