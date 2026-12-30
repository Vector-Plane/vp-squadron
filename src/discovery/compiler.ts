import { createRequire } from "node:module";
import type TypeScript from "typescript";

const require = createRequire(import.meta.url);
export const compilerVersion: string =
  require("typescript/package.json").version;

// The parser costs about a second to load, and most commands read no source.
let loaded: typeof TypeScript | undefined;
export const compiler = (): typeof TypeScript =>
  (loaded ??= require("typescript") as typeof TypeScript);
