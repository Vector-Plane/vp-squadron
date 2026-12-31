// Decides whether a version can be released, before anything is built.
//   node release/plan.ts --tag v3.0.0   a pushed tag. Exit 2 unless authorized
//   node release/plan.ts --rehearsal    the version in package.json, no tag
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  blockers,
  git,
  need,
  readFile,
  readJson,
  root,
  run,
  tagForm,
} from "./authority.ts";
import { section } from "./notes.ts";

await run(() => {
  const { values } = parseArgs({
    options: { tag: { type: "string" }, rehearsal: { type: "boolean" } },
  });
  need(
    (values.tag === undefined) === (values.rehearsal === true),
    "Use either --tag or --rehearsal",
  );
  const manifest = readJson(join(root, "package.json"));
  const { version } = manifest;
  const tag = values.tag ?? "v" + version;
  need(tagForm.test(tag), "Unsupported release tag");
  need(tag === "v" + version, "The tag and package.json differ");
  const lock = readJson(join(root, "package-lock.json"));
  need(
    lock.version === version && lock.packages[""].version === version,
    "package.json and package-lock.json differ",
  );
  const revision = git("rev-parse", "--verify", "HEAD^{commit}");
  need(revision && /^[a-f0-9]{40}$/.test(revision), "No Git revision");
  need(
    git("merge-base", "--is-ancestor", revision, "refs/remotes/origin/main") !==
      null,
    "The commit is not on main",
  );
  need(
    git("status", "--porcelain", "--untracked-files=no") === "",
    "The checkout has local changes",
  );
  const { npm } = readJson(join(root, "release/destinations.json"));
  need(typeof npm === "boolean", "Unsupported release destinations");
  need(!npm || manifest.private !== true, "npm needs a public package");
  const changes = section(
    readFile(join(root, "CHANGELOG.md"))?.toString() ?? "",
    version,
  );
  const { reasons, record } = blockers(tag);
  if (!changes?.date) reasons.push("CHANGELOG_NOT_DATED");
  if (values.tag !== undefined) {
    need(
      git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}") ===
        revision,
      "The checkout is not the tagged commit",
    );
    need(!reasons.length, "Release blocked: " + reasons.join(", "));
  }
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `tag=${tag}\nchannel=${record?.channel ?? "none"}\nnpm=${npm}\n` +
        // A tag reaches this line only when nothing blocks it.
        `publish=${values.tag !== undefined}\n`,
    );
  return {
    status: values.tag === undefined ? "REHEARSAL" : "AUTHORIZED",
    tag,
    revision,
    channel: record?.channel ?? null,
    npm,
    reasons,
  };
});
