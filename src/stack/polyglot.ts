import { parse as parseToml } from "smol-toml";
import type { Detector, Scope } from "./types.js";
import {
  pairs,
  sequence,
  structured,
  deps,
  pythonRequirement,
} from "./parsers.js";

export const polyglot: Detector = {
  id: "manifests",
  accepts: (_, file) =>
    /^(?:pubspec\.(?:yaml|lock)|analysis_options\.yaml|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile(?:\.lock)?|uv\.lock|poetry\.lock|Cargo\.(?:toml|lock)|rust-toolchain\.toml|go\.(?:mod|sum|work)|composer\.(?:json|lock)|\.python-version|\.ruby-version|\.java-version|\.tool-versions|Gemfile(?:\.lock)?|Package\.(?:swift|resolved)|Podfile\.lock|global\.json|packages\.lock\.json|.*\.(?:csproj|fsproj|props)|pom\.xml|.*\.gradle(?:\.kts)?|gradle\.lockfile|libs\.versions\.toml|CMakeLists\.txt|vcpkg\.json|Project\.toml|Manifest\.toml|\.terraform\.lock\.hcl)$/i.test(
      file,
    ),
  scan(ctx) {
    const { file, text, emit, gap } = ctx;
    const sdk = (
      ecosystem: string,
      name: string,
      declared?: unknown,
      slot?: string,
    ) =>
      emit({
        ecosystem,
        name,
        declared,
        kind: "runtime",
        scope: "toolchain",
        slot,
      });
    const lock = (ecosystem: string, name: string, resolved: unknown) =>
      emit({ ecosystem, name, resolved, lock: true });
    const manifest = (
      ecosystem: string,
      name: string,
      declared: unknown,
      scope: Scope = "runtime",
    ) => emit({ ecosystem, name, declared, scope });
    if (/^requirements.*\.txt$/i.test(file)) {
      for (const line of text.split(/\r?\n/))
        pythonRequirement(
          ctx,
          line,
          file.includes("dev") ? "development" : "runtime",
        );
      return;
    }
    if (/\.(csproj|fsproj|props)$/.test(file)) {
      for (const ref of text.matchAll(
        /<Package(?:Reference|Version)\b([^>]*)>/g,
      )) {
        const name = /(?:Include|Update)=["']([^"']+)/.exec(ref[1])?.[1];
        if (name)
          manifest("nuget", name, /Version=["']([^"']+)/.exec(ref[1])?.[1]);
      }
      sdk("nuget", "dotnet", /<TargetFrameworks?>([^<]+)/.exec(text)?.[1]);
      gap("MSBuild expressions and central overrides require review");
      return;
    }
    if (/\.gradle(\.kts)?$/.test(file)) {
      for (const ref of text.matchAll(
        /(?:implementation|api|compileOnly|runtimeOnly|testImplementation)\s*\(?["']([\w.-]+):([\w.-]+):([^"']+)/g,
      ))
        manifest(
          "maven",
          ref[1] + ":" + ref[2],
          ref[3],
          ref[0].startsWith("test") ? "development" : "runtime",
        );
      for (const ref of text.matchAll(
        /\b(compileSdk|minSdk|targetSdk)(?:Version)?\s*(?:=\s*)?(\d+)/g,
      ))
        sdk("android", ref[1], ref[2]);
      sdk("maven", "gradle");
      gap("Static Gradle literals only, no execution");
      return;
    }
    switch (file) {
      case ".python-version":
        sdk("pypi", "python", text.trim(), file);
        break;
      case ".java-version":
        sdk("maven", "java", text.trim(), file);
        break;
      case ".ruby-version":
        sdk("gem", "ruby", text.trim(), file);
        break;
      case ".tool-versions":
        for (const ref of text.matchAll(/^([\w.-]+)\s+([\w.-]+)/gm))
          sdk("asdf", ref[1], ref[2], file);
        break;
      case "pubspec.yaml": {
        const pkg = structured(text);
        sdk("pub", "dart", pkg.environment?.sdk);
        if (
          pkg.flutter ||
          pkg.environment?.flutter ||
          pkg.dependencies?.flutter
        )
          sdk("pub", "flutter", pkg.environment?.flutter);
        for (const group of ["dependencies", "dev_dependencies"]) {
          for (const [name, v] of pairs(pkg[group])) {
            if (name === "flutter") continue;
            manifest(
              "pub",
              name,
              v?.version ?? (v?.sdk ? undefined : v),
              group === "dependencies" ? "runtime" : "development",
            );
          }
        }
        if (pkg.dependency_overrides)
          gap("Dart dependency overrides require review");
        break;
      }
      case "pubspec.lock": {
        const data = structured(text);
        for (const [name, pkg] of pairs(data.packages)) {
          if (pkg.source === "sdk") {
            sdk("pub", name);
            continue;
          }
          if (pkg.source !== "hosted")
            gap("non-hosted Dart dependency requires origin review");
          lock("pub", name, pkg.version);
        }
        for (const [name, v] of pairs(data.sdks))
          sdk("pub", name, v, "lock-constraint");
        break;
      }
      case "analysis_options.yaml": {
        const match = /^include:\s*package:([\w-]+)\//m.exec(text);
        if (match) manifest("pub", match[1], null, "development");
        break;
      }
      case "pyproject.toml": {
        const data: any = parseToml(text);
        sdk(
          "pypi",
          "python",
          data.project?.["requires-python"] ??
            data.tool?.poetry?.dependencies?.python,
        );
        for (const req of sequence(data.project?.dependencies))
          pythonRequirement(ctx, req);
        for (const [, list] of pairs(data.project?.["optional-dependencies"]))
          for (const req of sequence(list))
            pythonRequirement(ctx, req, "optional");
        for (const req of sequence(data["build-system"]?.requires))
          pythonRequirement(ctx, req, "development");
        for (const [name, value] of pairs(data.tool?.poetry?.dependencies))
          if (name !== "python")
            manifest("pypi", name, value?.version ?? value);
        for (const [, group] of pairs(data.tool?.poetry?.group))
          deps(ctx, "pypi", group?.dependencies, "development");
        for (const [, list] of pairs(data["dependency-groups"]))
          for (const req of sequence(list))
            pythonRequirement(ctx, req, "development");
        break;
      }
      case "Pipfile": {
        const data: any = parseToml(text);
        deps(ctx, "pypi", data.packages);
        deps(ctx, "pypi", data["dev-packages"], "development");
        sdk("pypi", "python", data.requires?.python_version);
        break;
      }
      case "Pipfile.lock": {
        const data = structured(text, true);
        for (const group of [data.default, data.develop])
          for (const [name, dep] of pairs(group))
            lock("pypi", name, String(dep.version).replace(/^==/, ""));
        break;
      }
      case "uv.lock":
      case "poetry.lock":
      case "Cargo.lock": {
        const data: any = parseToml(text);
        for (const pkg of sequence(data.package))
          lock(file === "Cargo.lock" ? "cargo" : "pypi", pkg.name, pkg.version);
        break;
      }
      case "Cargo.toml": {
        const data: any = parseToml(text);
        sdk("cargo", "rust", data.package?.["rust-version"]);
        for (const obj of [
          data,
          data.workspace,
          ...pairs(data.target).map(([, v]) => v),
        ]) {
          deps(ctx, "cargo", obj?.dependencies);
          deps(ctx, "cargo", obj?.["build-dependencies"], "development");
          deps(ctx, "cargo", obj?.["dev-dependencies"], "development");
        }
        break;
      }
      case "rust-toolchain.toml":
        sdk("cargo", "rust", (parseToml(text) as any).toolchain?.channel, file);
        break;
      case "go.mod": {
        sdk("go", "go", /^go\s+([\w.]+)/m.exec(text)?.[1]);
        if (/^toolchain /m.test(text))
          sdk(
            "go",
            "go",
            /^toolchain go([\w.]+)/m.exec(text)?.[1],
            "toolchain",
          );
        let group = false;
        for (const line of text.split(/\r?\n/)) {
          if (/^require\s*\(/.test(line)) {
            group = true;
            continue;
          }
          if (/^\s*\)/.test(line)) {
            group = false;
            continue;
          }
          if (!group && !/^require\s+/.test(line)) continue;
          const dep = /^\s*(?:require\s+)?([\w./~-]+)\s+(v[\w.+-]+)/.exec(line);
          if (dep)
            manifest(
              "go",
              dep[1],
              dep[2],
              line.includes("// indirect") ? "transitive" : "runtime",
            );
        }
        if (/^(replace|exclude) /m.test(text))
          gap("Go replacements or exclusions require review");
        break;
      }
      case "go.sum":
      case "go.work":
        gap(
          "Go checksum or workspace metadata does not establish selected module versions",
        );
        break;
      case "composer.json": {
        const data = structured(text, true);
        deps(ctx, "composer", data.require);
        deps(ctx, "composer", data["require-dev"], "development");
        break;
      }
      case "composer.lock": {
        const data = structured(text, true);
        for (const pkg of [
          ...sequence(data.packages),
          ...sequence(data["packages-dev"]),
        ])
          lock("composer", pkg.name, pkg.version);
        break;
      }
      case "Gemfile":
        for (const dep of text.matchAll(
          /^\s*gem\s+["']([\w.-]+)["'](?:,\s*["']([^"']+))?/gm,
        ))
          manifest("gem", dep[1], dep[2]);
        gap("Ruby literals only");
        break;
      case "Gemfile.lock":
        for (const dep of text.matchAll(/^    ([\w.-]+) \(([^)]+)\)/gm))
          lock("gem", dep[1], dep[2]);
        break;
      case "Package.swift":
        for (const dep of text.matchAll(
          /\.package\(url:\s*"https:\/\/github\.com\/([\w./-]+)"\s*,\s*(from|exact):\s*"([^"]+)"/g,
        ))
          manifest(
            "swift",
            dep[1].replace(/\.git$/, ""),
            dep[2] === "from" ? ">=" + dep[3] : dep[3],
          );
        sdk(
          "swift",
          "swift",
          /swift-tools-version:\s*([\d.]+)/.exec(text)?.[1],
        );
        gap("Swift manifest literals only");
        break;
      case "Package.resolved": {
        const data = structured(text, true);
        for (const pin of sequence(data.pins ?? data.object?.pins))
          lock(
            "swift",
            pin.identity ?? pin.package,
            pin.state?.version ?? pin.state?.revision,
          );
        break;
      }
      case "Podfile.lock":
        for (const ref of text.matchAll(/^  - ([\w./-]+) \(([^)]+)\)/gm))
          lock("cocoapods", ref[1], ref[2]);
        break;
      case "global.json":
        sdk("nuget", "dotnet", structured(text, true).sdk?.version, file);
        break;
      case "packages.lock.json":
        for (const [, group] of pairs(structured(text, true).dependencies))
          for (const [name, pkg] of pairs(group))
            lock("nuget", name, pkg.resolved);
        break;
      case "pom.xml":
        for (const dep of text.matchAll(
          /<dependency>([\s\S]*?)<\/dependency>/g,
        )) {
          const g = /<groupId>([^<]+)/.exec(dep[1])?.[1],
            a = /<artifactId>([^<]+)/.exec(dep[1])?.[1];
          if (a && g)
            manifest(
              "maven",
              g + ":" + a,
              /<version>([^<]+)/.exec(dep[1])?.[1],
            );
        }
        gap("Maven literal declarations only, no effective POM");
        break;
      case "gradle.lockfile":
        for (const dep of text.matchAll(/^([\w.-]+:[\w.-]+):([^=]+)=/gm))
          lock("maven", dep[1], dep[2]);
        break;
      case "libs.versions.toml": {
        const data: any = parseToml(text);
        for (const [, lib] of pairs(data.libraries))
          manifest(
            "maven",
            lib.module ?? lib.group + ":" + lib.name,
            data.versions?.[lib.version?.ref] ?? lib.version,
          );
        break;
      }
      case "CMakeLists.txt":
        sdk(
          "cmake",
          "cmake",
          /cmake_minimum_required\(VERSION\s+([\d.]+)/i.exec(text)?.[1],
        );
        for (const ref of text.matchAll(
          /find_package\(\s*([\w.-]+)(?:\s+([\d.]+))?/gi,
        ))
          manifest("cmake", ref[1], ref[2]);
        gap("CMake static literals only");
        break;
      case "vcpkg.json":
        for (const v of sequence(structured(text, true).dependencies))
          manifest("vcpkg", v.name ?? v, v["version>="]);
        break;
      case "Project.toml":
        for (const [name] of pairs((parseToml(text) as any).deps))
          manifest("julia", name, null);
        break;
      case "Manifest.toml":
        for (const [name, pkgs] of pairs((parseToml(text) as any).deps))
          for (const pkg of sequence(pkgs)) lock("julia", name, pkg.version);
        break;
      case ".terraform.lock.hcl":
        for (const dep of text.matchAll(
          /provider\s+"([\w./-]+)"\s*\{[^}]*?version\s*=\s*"([^"]+)"/g,
        ))
          lock("terraform", dep[1], dep[2]);
        break;
      default:
        gap("unclassified manifest");
    }
  },
};
