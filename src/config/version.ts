import { readFileSync } from "node:fs";

// Resolve the installed CLI, even when invoked inside a different npm project.
function installedVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    if (
      manifest.name === "@vectorplane/squadron" &&
      typeof manifest.version === "string" &&
      /^[0-9][0-9A-Za-z.+-]{0,127}$/.test(manifest.version)
    )
      return manifest.version;
  } catch {
    // Keep filesystem paths and parser input out of CLI errors.
  }
  throw Error("Invalid Squadron package metadata");
}

export const version = installedVersion();
