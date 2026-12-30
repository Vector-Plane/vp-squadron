import { createServer, Server } from "node:http";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { safe, digest } from "../policies/files.js";
import type { Resource } from "./catalog.js";
import type { Technology } from "../stack/index.js";

export type Candidate = Pick<
  Technology,
  "id" | "component" | "name" | "ecosystem" | "resolved" | "observed" | "scope"
> &
  Partial<Pick<Technology, "slot" | "declared">>;
export interface Observation {
  version: string;
  hash: string;
  locator: string;
  symbols: string[];
  description: string;
  license: string | null;
}
function read(root: string, file: string) {
  const f = safe(root, file);
  if (statSync(f).size > 2_000_000) throw Error("Signature exceeds budget");
  return readFileSync(f, "utf8");
}
// A dependency declared by path that points at a private package of this same
// project. Its documentation is the source already in the repository.
export function ownPackage(root: string, item: Candidate) {
  if (item.ecosystem !== "npm" || item.declared || item.resolved) return false;
  try {
    const manifest = JSON.parse(
      read(root, join(item.component, "package.json")),
    );
    const spec = [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
    ]
      .map((group) => group?.[item.name])
      .find((value) => value !== undefined);
    if (typeof spec !== "string" || !/^(?:file|link):/.test(spec)) return false;
    const folder = join(item.component, spec.slice(5));
    const target = JSON.parse(read(root, join(folder, "package.json")));
    return target.name === item.name && target.private === true;
  } catch {
    return false;
  }
}
export function firstFlutter() {
  const executable = process.platform === "win32" ? "flutter.bat" : "flutter";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (isAbsolute(dir) && existsSync(join(dir, executable)))
      return realpathSync(join(dir, executable));
  }
}
function sdk(name: string): Observation | undefined {
  try {
    const flutter = firstFlutter();
    if (!flutter) return;
    const root = dirname(dirname(flutter));
    const meta = JSON.parse(read(root, "bin/cache/flutter.version.json"));
    if (
      meta.repositoryUrl !== "https://github.com/flutter/flutter.git" ||
      !/^[a-f0-9]{40}$/.test(meta.frameworkRevision)
    )
      return;
    const dart = name === "dart";
    const version = dart ? meta.dartSdkVersion : meta.frameworkVersion;
    if (
      !/^\d+\.\d+\.\d+$/.test(version) ||
      (dart && read(root, "bin/cache/dart-sdk/version").trim() !== version)
    )
      return;
    const signatures = dart
      ? [
          [
            "bin/cache/dart-sdk/lib/async/future.dart",
            "class Future<T>",
            "Future",
          ],
          [
            "bin/cache/dart-sdk/lib/async/stream.dart",
            "class Stream<T>",
            "Stream",
          ],
        ]
      : [
          [
            "packages/flutter/lib/src/widgets/binding.dart",
            "void runApp(Widget app)",
            "runApp",
          ],
          [
            "packages/flutter/lib/src/material/app.dart",
            "class MaterialApp extends StatefulWidget",
            "MaterialApp",
          ],
          [
            "packages/flutter/lib/src/material/scaffold.dart",
            "class Scaffold extends StatefulWidget",
            "Scaffold",
          ],
        ];
    const files = signatures.map(([file, marker]) => {
      const source = read(root, file);
      if (!source.includes(marker)) throw Error("Missing SDK marker");
      return [file, digest(source)];
    });
    return {
      version,
      hash: digest(JSON.stringify([meta.frameworkRevision, files])),
      locator: "flutter-sdk/" + files[0][0],
      symbols: signatures.map((x) => x[2]),
      description: dart
        ? "The installed async library declares Future and Stream."
        : "The local binding takes a Widget in runApp. The SDK declares MaterialApp and Scaffold as stateful widgets.",
      license: null,
    };
  } catch {
    return;
  }
}
export function observe(
  root: string,
  item: Candidate,
  r: Resource,
): Observation | undefined {
  if (
    item.ecosystem === "pub" &&
    item.scope === "toolchain" &&
    ["flutter", "dart"].includes(item.name)
  )
    return sdk(item.name);
  if (item.ecosystem !== "npm") return;
  if (item.scope === "toolchain" && item.name === "node") {
    const symbols = {
      createServer,
      listen: Server.prototype.listen,
      close: Server.prototype.close,
      DatabaseSync,
      parseArgs,
    };
    if (Object.values(symbols).some((x) => typeof x !== "function")) return;
    const version = process.versions.node;
    return {
      version,
      hash: digest(
        JSON.stringify([
          version,
          Object.entries(symbols).map(([k, f]) => [k, f.length]),
        ]),
      ),
      locator: "node:http,node:sqlite,node:util",
      symbols: Object.keys(symbols),
      description:
        "This local Node runtime exposes HTTP server creation, listen and close methods, a synchronous SQLite constructor and argument parsing. Check option semantics separately.",
      license: null,
    };
  }
  if (item.scope === "toolchain" && item.name === "npm") {
    try {
      const folder = safe(
        dirname(dirname(process.execPath)),
        "lib/node_modules/npm",
      );
      const manifest = JSON.parse(read(folder, "package.json"));
      const locator = "docs/content/configuring-npm/package-lock-json.md";
      const doc = read(folder, locator);
      const symbols = ["packages", "lockfileVersion"];
      if (
        manifest.name === "npm" &&
        /^\d+\.\d+\.\d+$/.test(manifest.version) &&
        symbols.every((s) => doc.includes(s))
      )
        return {
          version: manifest.version,
          hash: digest(doc),
          locator: "npm/" + locator,
          symbols,
          description:
            "The manual bundled alongside this Node installation describes lockfileVersion and a packages map keyed by relative paths. Verify the active package manager separately.",
          license: null,
        };
    } catch {
      return;
    }
  }
  if (!r.signature || !r.symbols || !r.repository) return;
  try {
    // Never follow paths supplied by a package.json or arbitrary lock slot.
    const slot = item.slot?.startsWith("node_modules/")
      ? item.slot
      : "node_modules/" + r.name;
    if (
      !/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)*node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(
        slot,
      ) ||
      slot.split("/").some((p) => p === "." || p === "..") ||
      !slot.endsWith("node_modules/" + r.name)
    )
      return;
    const component = item.component;
    if (
      component !== "." &&
      !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(component)
    )
      return;
    const folder = safe(root, join(component, slot));
    const manifest = read(folder, "package.json"),
      data = JSON.parse(manifest);
    const repo = String(data.repository?.url ?? data.repository)
      .replace(/^git\+/, "")
      .replace(/^(github:|https:\/\/github.com\/)/, "")
      .replace(/\.git$/, "");
    if (
      data.name !== r.name ||
      !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(data.version) ||
      "https://github.com/" + repo !== r.repository
    )
      return;
    const source = read(folder, r.signature);
    const symbols = r.symbols.filter((s) =>
      new RegExp("\\b" + s + "\\b").test(source),
    );
    if (!symbols.length) return;
    return {
      version: data.version,
      hash: digest(JSON.stringify([digest(manifest), digest(source)])),
      locator: join(component, slot, r.signature).replaceAll("\\", "/"),
      symbols,
      description:
        "The local package reference contains these symbol names. Verify signatures and runtime behavior before relying on them.",
      license: /^[\w.-]{1,28}$/.test(data.license) ? data.license : null,
    };
  } catch {
    return;
  }
}
