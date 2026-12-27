import { readFileSync, readdirSync } from "node:fs";
import { digest, check, safe } from "../dist/policies/files.js";
import { tree } from "../dist/distribution/archive.js";
import { root, version } from "./shared.ts";

type Dependency = {
  version: string;
  license?: string;
  integrity?: string;
  dev?: boolean;
};
type Manifest = { packages: Record<string, Dependency> };
export function inventory(files: Map<string, Buffer>, web: boolean) {
  const lockBytes = readFileSync(safe(root, "package-lock.json"));
  const lock: Manifest = JSON.parse(lockBytes.toString());
  const notices = [
    "Bundled dependency licenses and credits. Squadron terms are in LICENSE.md.",
  ];
  const uiLock = web
    ? readFileSync(safe(root, "apps/workbench/package-lock.json"))
    : null;
  const component = (prefix: string, info: Dependency, workbench = false) => {
    const name = prefix.slice("node_modules/".length);
    const group = workbench ? "workbench-input" : "npm-runtime";
    const base = prefix + "/";
    const entries = workbench
      ? []
      : [...files.keys()].filter((n) => n.startsWith(base));
    const text = (path: string) =>
      workbench
        ? readFileSync(safe(root, "apps/workbench/" + path), "utf8")
        : files.get(path)!.toString();
    const pkg = JSON.parse(text(base + "package.json"));
    check(
      info.version === pkg.version &&
        pkg.name === name &&
        pkg.license &&
        (!info.license || info.license === pkg.license) &&
        info.integrity,
      "Review package versions and license metadata",
    );
    const docs = (
      workbench
        ? readdirSync(safe(root, "apps/workbench/" + prefix)).map(
            (k) => base + k,
          )
        : entries
    )
      .filter((n) =>
        /^(?:licen[cs]e|copying|notice|thirdpartynotice|ofl)/i.test(
          n.slice(base.length),
        ),
      )
      .sort();
    check(
      docs.length > 0,
      "Missing dependency license. Review notices before packaging",
    );
    notices.push(
      name + "@" + info.version + " · " + pkg.license,
      ...docs.map((n) => n + "\n" + text(n)),
    );
    const properties = [
      { name: "squadron:lock-integrity", value: info.integrity },
    ];
    if (!workbench)
      properties.push({
        name: "squadron:tree-sha256",
        value: tree(new Map(entries.map((n) => [n, files.get(n)!]))),
      });
    return {
      type: "library",
      group,
      name,
      version: info.version,
      "bom-ref": group + "/" + name,
      licenses: [{ license: { name: pkg.license } }],
      properties,
    };
  };
  const components = Object.entries(lock.packages)
    .filter(([p, v]) => p.startsWith("node_modules/") && !v.dev)
    .map(([p, v]) => component(p, v));
  check(
    components.length ===
      new Set(
        [...files.keys()]
          .filter((n) => n.startsWith("node_modules/"))
          .map((n) => n.split("/")[1]),
      ).size,
    "Unexpected bundled dependencies",
  );
  if (uiLock) {
    const ui: Manifest = JSON.parse(uiLock.toString());
    for (const name of [
      "next",
      "react",
      "react-dom",
      "three",
      "@fontsource-variable/dm-sans",
      "@fontsource-variable/manrope",
    ]) {
      const prefix = "node_modules/" + name;
      components.push(component(prefix, ui.packages[prefix]!, true));
    }
    notices.push(files.get("apps/workbench/NOTICES.md")!.toString());
  }
  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      component: {
        type: "application",
        "bom-ref": "squadron",
        name: "@vectorplane/squadron",
        version,
        licenses: [
          { license: { name: "VectorPlane Squadron Community License 1.0" } },
        ],
      },
    },
    components,
  };
  return {
    sbom,
    notices: notices.join("\n\n") + "\n",
    lockSha256: digest(lockBytes),
    workbenchLockSha256: uiLock ? digest(uiLock) : null,
  };
}
