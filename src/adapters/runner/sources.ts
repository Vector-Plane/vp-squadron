import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isUtf8 } from "node:buffer";
import ignore from "ignore";
import { privateDirectory } from "../../config/local.js";
import { discover, hasProjectMarker, read } from "../../discovery/index.js";
import {
  selectContext,
  type Selection,
  type Sources,
} from "../../knowledge/context.js";
import { check } from "../../policies/files.js";
import { isProtectedFile } from "../../policies/protected.js";
import { ignored, PrivateRepository } from "./repository.js";
import { started } from "./sandbox.js";
import { files, maxFiles, maxTreeBytes } from "./workspace.js";

// A crash leaves a copy of the whole revision. The name holds the process that
// made it, so a selection that is still running is never touched.
function removeLeftovers(data: string) {
  for (const name of readdirSync(data)) {
    const owner = /^agent-context-(\d+)-(\d+)-/.exec(name);
    if (owner && started(Number(owner[1])) !== owner[2])
      rmSync(join(data, name), { recursive: true, force: true });
  }
}

// Whether one directory of the project now takes this file away.
function exclusion(project: string, directory: string) {
  if (directory && hasProjectMarker(join(project, directory)))
    return () => true;
  const name = directory + ".squadronignore";
  if (!lstatSync(join(project, name), { throwIfNoEntry: false })) return null;
  const raw = read(project, name);
  check(isUtf8(raw), "Invalid ignore file encoding");
  const rules = ignore().add(raw.toString());
  return (path: string) => rules.ignores(path.slice(directory.length));
}

// The exclusions that hold in the project now, committed or not. They can only
// take files away. One that cannot be read refuses the selection.
function excludedNow(project: string, paths: string[], authorize?: () => void) {
  const above = (path: string) =>
    [...path.matchAll(/\//g)].map(({ index }) => path.slice(0, index + 1));
  const directories = new Set(["", ...paths.flatMap(above)]);
  const rules = [...directories].flatMap((directory) => {
    const excludes = exclusion(project, directory);
    return excludes ? [{ directory, excludes }] : [];
  });
  const byRules = paths.filter((path) =>
    rules.some((r) => path.startsWith(r.directory) && r.excludes(path)),
  );
  return new Set([...ignored(project, paths, authorize), ...byRules]);
}

// Works on a private copy that is removed before returning.
function inCopy<T>(
  project: string,
  data: string,
  base: string,
  work: (repository: PrivateRepository, copy: string) => T,
  authorize?: () => void,
): T {
  privateDirectory(data, true);
  removeLeftovers(data);
  const owner = `${process.pid}-${started(process.pid) ?? 0}-`;
  const copy = mkdtempSync(join(data, "agent-context-" + owner));
  try {
    return work(
      new PrivateRepository(project, copy, base, copy, authorize),
      copy,
    );
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// The tree after the accepted diffs, or why they cannot be a starting point. The
// protection of today applies, whenever each diff was accepted.
export function composed(
  project: string,
  data: string,
  base: string,
  accepted: { run: string; bytes: Buffer }[],
  protect: string[],
  authorize?: () => void,
): { tree: string } | { refusal: string } {
  return inCopy(
    project,
    data,
    base,
    (repository) => {
      let tree = "";
      for (const { run, bytes } of accepted) {
        const step = repository.add(bytes);
        if (!step) return { refusal: "INPUT_CONFLICT:" + run };
        if (step.paths.some((path) => isProtectedFile(path, protect)))
          return { refusal: "INPUT_PROTECTED_PATH:" + run };
        tree = step.tree;
      }
      return { tree };
    },
    authorize,
  );
}

// The files that a copy held before its agent started.
export function startingFiles(
  project: string,
  data: string,
  base: string,
  accepted: Buffer[],
  selected?: string[],
  authorize?: () => void,
) {
  return inCopy(
    project,
    data,
    base,
    (repository, copy) => {
      for (const diff of accepted)
        check(repository.add(diff), "Accepted diff does not apply");
      repository.checkout(selected);
      return files(copy);
    },
    authorize,
  );
}

// Reads the committed revision with the accepted diffs, never the content of the
// working directory. The exclusions of discovery and of the project apply to
// both. Digests are of the files after the checkout.
export function sourcesOf(
  project: string,
  data: string,
  base: string,
  accepted: Buffer[] = [],
  authorize?: () => void,
): Sources {
  return inCopy(
    project,
    data,
    base,
    (repository, copy) => {
      for (const diff of accepted)
        check(repository.add(diff), "Accepted diff does not apply");
      const tree = repository.tree();
      const bytes = [...tree.values()].reduce((a, b) => a + b, 0);
      check(
        tree.size <= maxFiles && bytes <= maxTreeBytes,
        "Revision exceeds the context limit",
      );
      repository.checkout();
      const { files, architecture } = discover(copy, undefined, {
        skipNestedProjects: true,
        beforeGit: authorize,
      });
      const now = excludedNow(
        project,
        files.map(({ path }) => path),
        authorize,
      );
      const offered = files.filter(({ path }) => !now.has(path));
      const readable = new Set(offered.map(({ path }) => path));
      return {
        files: offered.map(({ path, sha256 }) => ({ path, sha256 })),
        imports: architecture.edges.filter(
          ({ from, to }) => readable.has(from) && readable.has(to),
        ),
        excluded: [...tree.keys()].filter((path) => !readable.has(path)),
      };
    },
    authorize,
  );
}

// Exactly the files that the operator named, without their imports.
export function namedFiles(sources: Sources, files: string[]): Selection {
  return selectContext({ ...sources, imports: [] }, { paths: [], files });
}
