import { posix } from "node:path";
import { deps, pairs, structured, npmRequires } from "./parsers.js";
import type { Detector } from "./types.js";

export const nodeDetector: Detector = {
  id: "node",
  accepts: (_, file) =>
    /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig\.json|\.node-version|\.nvmrc)$/.test(
      file,
    ),
  scan(ctx) {
    const { file, emit, text, gap } = ctx;
    const ecosystem = "npm";
    const platform = (name: string, declared?: unknown, slot?: string) =>
      emit({
        ecosystem,
        name,
        kind: "runtime",
        scope: "toolchain",
        declared,
        slot,
        observed: name === "node" ? process.versions.node : undefined,
      });
    switch (file) {
      case "tsconfig.json":
        emit({
          ecosystem,
          name: "typescript",
          scope: "development",
          kind: "compiler",
        });
        break;
      case ".node-version":
      case ".nvmrc":
        platform("node", text.trim(), file);
        break;
      case "package.json": {
        const pkg = structured(text, true);
        platform("node", pkg.engines?.node);
        for (const [name, range] of pairs(pkg.engines))
          if (name !== "node") platform(name, range);
        const pm =
          typeof pkg.packageManager === "string"
            ? /^(npm|pnpm|yarn|bun)@([\d]+\.[\d]+\.[\d]+)/.exec(
                pkg.packageManager,
              )
            : null;
        if (pm) platform(pm[1], pm[2], "packageManager");
        deps(ctx, ecosystem, pkg.dependencies);
        deps(ctx, ecosystem, pkg.devDependencies, "development");
        deps(ctx, ecosystem, pkg.optionalDependencies, "optional");
        deps(ctx, ecosystem, pkg.peerDependencies, "peer");
        if (pkg.overrides || pkg.resolutions)
          gap("manual review required for dependency overrides");
        break;
      }
      case "pnpm-lock.yaml": {
        const lock = structured(text);
        for (const [importer, pkg] of pairs(lock.importers)) {
          if (
            importer !== "." &&
            !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(importer)
          ) {
            gap("unresolved pnpm importer");
            continue;
          }
          for (const group of [
            "dependencies",
            "devDependencies",
            "optionalDependencies",
          ])
            for (const [name, meta] of pairs(pkg?.[group])) {
              const version = String(meta?.version ?? meta).split("(")[0];
              emit({
                ecosystem,
                name,
                component: posix.join(ctx.directory, importer),
                resolved: version,
                lock: true,
              });
            }
        }
        for (const [path, pkg] of pairs(lock.packages)) {
          const match =
            /^\/?(@?[^@]+?)(?:@|\/)(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\(|$)/.exec(
              path,
            );
          if (match)
            emit({
              ecosystem,
              name: match[1],
              resolved: match[2],
              slot: "pnpm-" + match[2],
              lock: true,
              requires: npmRequires(pkg),
            });
          else gap("unsupported pnpm package descriptor");
        }
        gap(
          "pnpm importer, peer suffix and workspace relationships partially resolved",
        );
        break;
      }
      case "yarn.lock": {
        let current: string | undefined;
        for (const line of text.split(/\r?\n/)) {
          if (/^\S/.test(line))
            current = /^["']?(@?[^@"'\s]+)@/.exec(line)?.[1];
          const version =
            /^  version:?\s+["']?([\d]+\.[\d]+\.[\d]+(?:-[\w.-]+)?)/.exec(
              line,
            )?.[1];
          if (current && version)
            emit({
              ecosystem,
              name: current,
              slot: "yarn-" + version,
              resolved: version,
              lock: true,
            });
        }
        gap("Yarn descriptor scan only. Verify resolution per workspace");
        break;
      }
      default: {
        const lock = structured(text, true);
        platform("npm");
        if (!lock.packages) {
          const walk = (raw: unknown, parent: string) => {
            for (const [name, pkg] of pairs(raw)) {
              const slot = parent + "node_modules/" + name;
              emit({
                ecosystem,
                name,
                slot,
                lock: true,
                resolved: pkg?.version,
                requires: npmRequires({ dependencies: pkg?.requires }),
              });
              walk(pkg?.dependencies, slot + "/");
            }
          };
          walk(lock.dependencies, "");
          if (!lock.dependencies) gap("no recognized npm lock entries");
          break;
        }
        // npm workspaces often resolve a declared package from a hoisted
        // node_modules location. Require the lock to identify the importer.
        for (const [importer, workspace] of pairs(lock.packages)) {
          if (
            !importer ||
            importer.includes("node_modules/") ||
            !/^[\w.-]+(?:\/[\w.-]+)*$/.test(importer) ||
            importer.split("/").includes("..")
          )
            continue;
          for (const group of [
            "dependencies",
            "devDependencies",
            "optionalDependencies",
            "peerDependencies",
          ]) {
            for (const [name] of pairs(workspace?.[group])) {
              if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name)) continue;
              if (lock.packages[importer + "/node_modules/" + name]) continue;
              const pkg = lock.packages["node_modules/" + name];
              if (pkg && !pkg.link && (!pkg.name || pkg.name === name)) {
                emit({
                  ecosystem,
                  name,
                  component: posix.join(ctx.directory, importer),
                  slot: "node_modules/" + name,
                  resolved: pkg.version,
                  lock: true,
                  requires: npmRequires(pkg),
                });
              }
            }
          }
        }
        for (const [path, pkg] of pairs(lock.packages)) {
          if (!path || pkg?.link) continue;
          const marker = path.lastIndexOf("node_modules/");
          if (marker < 0) continue;
          const name = path.slice(marker + 13);
          if (
            !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name) ||
            path.includes("..")
          ) {
            gap("invalid dependency slot");
            continue;
          }
          if (pkg.name && pkg.name !== name) {
            gap("aliased dependency requires namespace review");
            continue;
          }
          const workspace = path.indexOf("node_modules/");
          const component =
            workspace > 0
              ? posix.join(ctx.directory, path.slice(0, workspace - 1))
              : ctx.directory;
          emit({
            ecosystem,
            name,
            component,
            slot: path.slice(workspace),
            resolved: pkg.version,
            lock: true,
            requires: npmRequires(pkg),
          });
          for (const key of ["cpu", "os"]) {
            const actual = key === "cpu" ? process.arch : process.platform;
            if (Array.isArray(pkg[key]))
              emit({
                ecosystem: "system",
                name: key,
                kind: "platform",
                scope: "platform",
                slot: path,
                observed: actual,
                declared: pkg[key].join(","),
              });
          }
        }
      }
    }
  },
};
