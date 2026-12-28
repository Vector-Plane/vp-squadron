import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve } from "node:path";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { outsideProjects, check, digest, safe } from "../policies/files.js";
import { load } from "../domain/record.js";
import { validate, type Settings } from "../profiles/index.js";
export { version } from "./version.js";
export function location(base: string) {
  check(
    isAbsolute(base) && !/[\x00-\x1f\x7f]/.test(base),
    "Only absolute user storage paths are accepted",
  );
  const name = resolve(base);
  safe(parse(name).root, name);
  return name;
}
export function privateDirectory(base: string, create = false) {
  const name = location(base);

  if (create && !existsSync(name))
    mkdirSync(name, { recursive: true, mode: 0o700 });
  if (existsSync(name)) {
    const s = lstatSync(name);
    check(
      s.isDirectory() &&
        realpathSync(name) === name &&
        s.uid === process.getuid?.() &&
        !(s.mode & 0o077),
      "Expected a private, operator-owned Squadron directory (0700)",
    );
  }
  return name;
}
export function homes() {
  const home = homedir();
  const env = (name: string, fallback: string) => {
    const v = process.env[name];
    return v && isAbsolute(v) ? v : join(home, fallback);
  };
  const base =
    process.platform === "win32"
      ? env("LOCALAPPDATA", "AppData/Local")
      : join(home, "Library/Application Support");
  const linux = process.platform === "linux";
  const dir = (kind: string, fallback: string) => {
    const path = privateDirectory(
      join(
        linux ? env("XDG_" + kind.toUpperCase() + "_HOME", fallback) : base,
        "squadron",
        linux ? "" : kind,
      ),
    );
    outsideProjects(path);
    return path;
  };
  return {
    config: dir("config", ".config"),
    state: dir("state", ".local/state"),
    cache: dir("cache", ".cache"),
    data: dir("data", ".local/share"),
  };
}
export function settingsPath() {
  return safe(homes().config, "settings.yaml");
}
export function configHash(c: Settings) {
  return digest(JSON.stringify(c));
}
export function currentSettings() {
  const file = settingsPath();
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  check(
    stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077) &&
      stat.size <= 16384,
    "Invalid settings permissions or size. Preserve original and inspect with doctor.",
  );
  return validate(load(file));
}
export function readInput(name: string) {
  check(
    typeof name === "string" &&
      /\.ya?ml$/.test(name) &&
      !name.split(/[\\/]/).some((p) => p.startsWith(".") && p !== ".") &&
      !/secret|credential|token|passwd|private|\.env/i.test(name),
    "Use an explicit reviewed YAML file inside the current directory",
  );
  const file = safe(process.cwd(), name);
  check(lstatSync(file).size <= 16384, "Configuration exceeds 16 KiB");
  return validate(load(file));
}
export function rawHash() {
  const name = settingsPath();
  return existsSync(name) ? digest(readFileSync(name)) : null;
}
