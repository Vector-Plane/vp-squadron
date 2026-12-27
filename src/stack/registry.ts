import { load } from "../domain/record.js";
import { safe, check, pkg } from "../policies/files.js";
import { nodeDetector } from "./node.js";
import { polyglot } from "./polyglot.js";
import type { Detector } from "./types.js";
const infra: Detector = {
  id: "infrastructure",
  accepts: (_, file) =>
    /^(?:Dockerfile(?:\..*)?|.*\.(?:ya?ml|tf|proto)|openapi\.json)$/i.test(
      file,
    ),
  scan({ emit, file, text, path, gap }) {
    if (/^Dockerfile/i.test(file))
      emit({
        ecosystem: "docker",
        name: "docker",
        kind: "tool",
        scope: "toolchain",
      });
    const images = /^Dockerfile/i.test(file)
      ? text.matchAll(/^\s*FROM\s+(?:--platform=\S+\s+)?([^\s]+)/gim)
      : text.matchAll(/^\s*(?:-\s*)?image:\s*["']?([\w.:/@-]+)/gm);
    for (const [, image] of images) {
      const ref = /^([\w./-]+)(?::([\w.-]+))?(?:@(sha256:[\da-f]{64}))?$/.exec(
        image,
      );
      if (!ref) {
        gap("dynamic or unsupported container reference");
        continue;
      }
      emit({
        ecosystem: "docker",
        name: ref[1],
        kind: "image",
        scope: "platform",
        declared: ref[2],
        resolved: ref[3],
      });
    }
    const api = /^\s*["']?openapi["']?\s*:\s*["']?([\d.]+)/m.exec(text)?.[1];
    if (api)
      emit({
        ecosystem: "contract",
        name: "openapi",
        kind: "protocol",
        scope: "platform",
        declared: api,
      });
    if (
      /^apiVersion:\s*\S+/m.test(text) &&
      /^kind:\s*\S+/m.test(text) &&
      /(?:^|\/)(?:k8s|kubernetes|helm|charts)\//i.test(path)
    )
      emit({
        ecosystem: "kubernetes",
        name: "kubernetes",
        kind: "platform",
        scope: "platform",
      });
    if (path.startsWith(".github/workflows/")) {
      for (const ref of text.matchAll(
        /^\s*(?:-\s*)?uses:\s*([\w./-]+)@([\w.-]+)/gm,
      ))
        emit({
          ecosystem: "actions",
          name: ref[1],
          kind: "workflow",
          scope: "development",
          declared: ref[2],
        });
      for (const ref of text.matchAll(
        /^\s*(node|python|go|java)-version:\s*["']?([\w.-]+)/gm,
      ))
        emit({
          ecosystem: (
            { node: "npm", python: "pypi", go: "go", java: "maven" } as Record<
              string,
              string
            >
          )[ref[1]],
          name: ref[1],
          kind: "ci-runtime",
          scope: "toolchain",
          declared: ref[2],
          slot: "ci-" + path,
        });
    }
    if (file.endsWith(".tf"))
      for (const ref of text.matchAll(
        /\bsource\s*=\s*"([\w./-]+)"\s*version\s*=\s*"([^"]+)"/g,
      ))
        emit({
          ecosystem: "terraform",
          name: ref[1],
          scope: "platform",
          declared: ref[2],
        });
    if (file.endsWith(".proto"))
      for (const ref of text.matchAll(/\bsyntax\s*=\s*"([^"]+)"/g))
        emit({
          ecosystem: "contract",
          name: "protobuf",
          kind: "protocol",
          scope: "platform",
          declared: ref[1],
        });
  },
};
export class Detectors {
  private plugins = new Map<string, Detector>();
  private hints = new Map<string, { name: string; ecosystem: string }>();
  constructor() {
    for (const plugin of [nodeDetector, polyglot, infra]) this.register(plugin);
    const catalog = load(safe(pkg, "config/detectors/languages.yaml"));
    check(
      catalog.version === 1 && Array.isArray(catalog.languages),
      "Invalid detector catalog",
    );
    for (const row of catalog.languages) {
      const key = /^[a-z][a-z0-9_-]{0,50}$/;
      check(
        key.test(row.name) &&
          key.test(row.ecosystem) &&
          Array.isArray(row.extensions),
        "Invalid detector entry",
      );
      for (const ext of row.extensions) {
        check(
          key.test(ext) && !this.hints.has(ext),
          "Invalid or duplicate language extension",
        );
        this.hints.set(ext, { name: row.name, ecosystem: row.ecosystem });
      }
    }
  }
  register(plugin: Detector) {
    check(
      /^[a-z][a-z0-9-]{0,48}$/.test(plugin.id) && !this.plugins.has(plugin.id),
      "Invalid or duplicate detector",
    );
    this.plugins.set(plugin.id, plugin);
    return this;
  }
  matching(path: string, file: string) {
    return [...this.plugins.values()].filter((p) => p.accepts(path, file));
  }
  hint(ext: string) {
    return this.hints.get(ext);
  }
}
