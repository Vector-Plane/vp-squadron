import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("./out/", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));
const assets = [
  "assets/squadron-banner.webp",
  "packages/workbench-kit/mark.png",
  "assets/badges/claude-code.svg",
  "assets/badges/codex.svg",
  "assets/badges/cursor.svg",
  "assets/badges/gemini-cli.svg",
  "assets/badges/github-copilot.svg",
  "assets/badges/grok.svg",
];

mkdirSync(site + "media", { recursive: true });
for (const file of assets) {
  const source = root + file;
  if (!lstatSync(source).isFile())
    throw Error("Expected a regular public asset");
  copyFileSync(source, site + "media/" + file.split("/").at(-1));
}
const notices = [
  "LICENSE.md",
  "assets/badges/NOTICE.md",
  "apps/workbench/NOTICES.md",
];
writeFileSync(
  site + "notices.txt",
  notices.map((path) => readFileSync(root + path, "utf8")).join("\n\n"),
);
writeFileSync(site + ".nojekyll", "");
