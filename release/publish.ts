// Publishes one verified candidate as a GitHub release. Built-ins only.
//   rehearse  shows what would be published. No network
//   draft     attaches every file to a new draft and reads the digests back
//   publish   makes that draft public
//   discard   removes the draft of a run that stopped before "publish" began
//   confirm   repeats every approval check, before another registry. No network
//   check     downloads the public files and compares them
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  anchored,
  blockers,
  git,
  need,
  packages,
  proof,
  readFile,
  root,
  run,
  sha256,
  tagForm,
  withdrawals,
} from "./authority.ts";
import { github, newer, type Published } from "./github.ts";
import { marker, notes, section } from "./notes.ts";

type Files = Map<string, { sha256: string; bytes: Buffer; path: string }>;

// The build manifest stays in the workflow. It describes the build host.
const internal = "candidate.json";
function load(
  folder: string,
  anchor: string | undefined,
  version: string,
  rehearsal: boolean,
) {
  const sums = readFile(join(folder, "SHA256SUMS"), 4096);
  need(sums && sha256(sums) === anchor, "Unexpected checksum file");
  const listed = sums
    .toString()
    .split("\n")
    .slice(0, -1)
    .map((line) => /^([a-f0-9]{64}) {2}([\w.~-]{1,100})$/.exec(line));
  const names = [internal, ...packages(version)];
  need(
    listed.every((row) => row !== null),
    "Unexpected release files",
  );
  const found = listed.map(([, , name]) =>
    // A closed policy builds this name. A rehearsal still reads the files.
    rehearsal ? name!.replace("~dev1_", "_") : name!,
  );
  need(
    JSON.stringify(found.sort()) === JSON.stringify(names.sort()),
    "Unexpected release files",
  );
  const files: Files = new Map();
  for (const [, digest, name] of listed) {
    const path = join(folder, name!);
    const bytes = readFile(path, 24 << 20);
    need(bytes, "Missing release file " + name);
    need(sha256(bytes) === digest, "Changed release file " + name);
    if (name !== internal) files.set(name!, { sha256: digest!, bytes, path });
  }
  files.set("SHA256SUMS", {
    sha256: anchor!,
    bytes: sums,
    path: join(folder, "SHA256SUMS"),
  });
  return files;
}
const digests = (files: Files) =>
  Object.fromEntries([...files].map(([name, f]) => [name, f.sha256]));

function compare(release: Published | null, files: Files) {
  need(release, "The release disappeared");
  const wrong = [...files].filter(([name, file]) => {
    const found = release.assets.filter((asset) => asset.name === name);
    return (
      found.length !== 1 ||
      found[0]!.state !== "uploaded" ||
      found[0]!.size !== file.bytes.length ||
      found[0]!.digest !== "sha256:" + file.sha256
    );
  });
  return !wrong.length && release.assets.length === files.size;
}

await run(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tag: { type: "string" },
      folder: { type: "string" },
      sha256: { type: "string" },
    },
  });
  const [step] = positionals;
  const { tag } = values;
  need(
    positionals.length === 1 &&
      ["rehearse", "draft", "publish", "discard", "confirm", "check"].includes(
        step!,
      ),
    "Choose rehearse, draft, publish, discard, confirm or check",
  );
  need(tag && tagForm.test(tag), "Unsupported release tag");

  if (step === "discard") {
    const api = github();
    const drafts = (await api.releases()).filter(
      (r) => r.draft && r.tag_name === tag && r.body?.startsWith(marker(tag)),
    );
    for (const draft of drafts) await api.remove(draft.id);
    return { status: "DISCARDED", tag, drafts: drafts.length };
  }

  need(values.folder, "Provide --folder");
  const files = load(
    resolve(values.folder),
    values.sha256,
    tag.slice(1),
    step === "rehearse",
  );
  const revision = git("rev-parse", "--verify", "HEAD^{commit}");
  need(revision, "No Git revision");
  const { reasons, record } = blockers(tag, digests(files));
  if (step === "rehearse")
    return {
      status: "REHEARSAL",
      tag,
      revision,
      reasons,
      files: digests(files),
      published: false,
    };

  if (step === "confirm") {
    need(!reasons.length, "Release blocked: " + reasons.join(", "));
    return { status: "CONFIRMED", tag, revision };
  }
  // The deadline is for publishing. A release that is already public stays good.
  const lasting = reasons.filter((reason) => reason !== "RECORD_EXPIRED");
  need(!lasting.length && record, "Release blocked: " + reasons.join(", "));
  for (const [name, { bytes, path }] of proof(tag, record))
    files.set(name, { sha256: sha256(bytes), bytes, path });
  const api = github();
  const mine = async () =>
    (await api.releases()).filter((release) => release.tag_name === tag);

  if (step === "check") {
    const release = (await mine()).find((r) => !r.draft);
    need(release && compare(release, files), "The public release differs");
    for (const { name, browser_download_url: url } of release.assets) {
      const answer = await fetch(url, { signal: AbortSignal.timeout(120000) });
      need(answer.ok, "The public file is unavailable: " + name);
      need(
        sha256(Buffer.from(await answer.arrayBuffer())) ===
          files.get(name)!.sha256,
        "The public file differs: " + name,
      );
    }
    need(
      release.immutable === true,
      "The release is public but not immutable. Turn on immutable releases",
    );
    return { status: "VERIFIED", tag, files: files.size };
  }

  anchored(process.env.RELEASE_REVIEWERS_SHA256);
  need(process.env.GITHUB_SHA === revision, "Unexpected workflow revision");
  need((await api.commit(tag)) === revision, "The tag moved");
  const before = await mine();
  const open = before.find((release) => !release.draft);
  if (open) {
    need(
      compare(open, files),
      "This tag is already published with other files",
    );
    return { status: "ALREADY_PUBLISHED", tag, id: open.id };
  }
  need(!reasons.length, "Release blocked: " + reasons.join(", "));
  need(
    before.every((draft) => draft.body?.startsWith(marker(tag))),
    "Review the draft that a person made for this tag",
  );

  if (step === "draft") {
    // A draft is never resumed. Its files could come from another run.
    for (const draft of before) await api.remove(draft.id);
    const changes = section(
      readFile(join(root, "CHANGELOG.md"))?.toString() ?? "",
      tag.slice(1),
    );
    need(changes?.date, "CHANGELOG.md has no dated section for this version");
    const draft = await api.create({
      tag_name: tag,
      name: "Squadron " + tag.slice(1),
      body: notes({
        tag,
        revision,
        repository: api.repository,
        text: changes.text,
        files,
      }),
      draft: true,
      prerelease: record.channel === "preview",
    });
    need(draft?.draft === true, "GitHub did not create a draft");
    for (const [name, { path }] of files) await api.upload(draft, name, path);
    need(
      compare(await api.release(draft.id), files),
      "The draft differs from the verified files",
    );
    return { status: "DRAFT", tag, id: draft.id, files: files.size };
  }

  need(before.length === 1, "Expected one draft for this tag");
  const [draft] = before;
  need(compare(draft!, files), "The draft differs from the verified files");
  const withdrawn = new Set(withdrawals().map((row) => row.tag));
  const latest =
    record.channel === "stable" &&
    (await api.releases()).every(
      (r) =>
        r.draft ||
        r.prerelease ||
        !tagForm.test(r.tag_name) ||
        withdrawn.has(r.tag_name) ||
        !newer(r.tag_name, tag),
    );
  let failure: unknown;
  try {
    await api.edit(draft!.id, {
      draft: false,
      prerelease: record.channel === "preview",
      make_latest: String(latest),
    });
  } catch (error) {
    failure = error;
  }
  // The answer can be lost after GitHub publishes. The release itself decides.
  const result = await api.release(draft!.id);
  if (failure && result?.draft !== false) throw failure;
  need(
    result?.draft === false && compare(result, files),
    "The published release differs. Withdraw it",
  );
  return { status: "PUBLISHED", tag, id: result.id, latest };
});
