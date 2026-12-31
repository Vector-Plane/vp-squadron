// Makes the labels of published releases match the repository: the signed
// record says preview or stable, and withdrawn.json says what to avoid.
// Files and tags never change. Without --execute it only reports.
// A withdrawal needs no record. Any other change needs an open policy, a signed
// record and an immutable release that holds exactly the signed files.
import { parseArgs } from "node:util";
import {
  anchored,
  need,
  proof,
  recordFor,
  run,
  tagForm,
  withdrawals,
  type ReleaseRecord,
  type Withdrawal,
} from "./authority.ts";
import { github, newer, type Published } from "./github.ts";

const start = "<!-- squadron-withdrawn -->";
const end = "<!-- /squadron-withdrawn -->";
const why: Record<string, string> = {
  SECURITY: "a security problem",
  BROKEN: "a defect that prevents normal use",
  LEGAL: "a license or rights problem",
  MISTAKE: "a publishing mistake",
};
function notice(row: Withdrawal, body: string) {
  const text = [
    start,
    "> **Do not use this release.** It was withdrawn on " +
      row.at +
      " because of " +
      why[row.reason] +
      ". " +
      (row.replacement
        ? "Use " + row.replacement + " instead."
        : "No replacement is available yet."),
    end,
  ].join("\n");
  const [head, rest] = body.split(start);
  const tail = rest?.split(end)[1]?.trimStart();
  return text + "\n\n" + (tail ?? head);
}

function holdsSignedFiles(release: Published, record: ReleaseRecord) {
  const { assets, immutable, tag_name: tag } = release;
  const signed = Object.entries(record.artifacts);
  const others = ["SHA256SUMS", ...proof(tag, record).keys()];
  return (
    immutable === true &&
    assets.length === signed.length + others.length &&
    others.every((name) => assets.some((asset) => asset.name === name)) &&
    signed.every(([name, sha]) =>
      assets.some(
        (asset) =>
          asset.name === name &&
          asset.state === "uploaded" &&
          asset.digest === "sha256:" + sha,
      ),
    )
  );
}

await run(async () => {
  const { values } = parseArgs({ options: { execute: { type: "boolean" } } });
  const api = github();
  const withdrawn = new Map(withdrawals().map((row) => [row.tag, row]));
  const all = (await api.releases()).filter(
    (release) => !release.draft && tagForm.test(release.tag_name),
  );
  const changes: { tag: string; to: string; id: number; data: object }[] = [];
  const stable: string[] = [];
  const unverified: string[] = [];
  for (const release of all) {
    const { tag_name: tag, id, prerelease } = release;
    const row = withdrawn.get(tag);
    if (row) {
      const data = {
        name: "Squadron " + tag.slice(1) + " (withdrawn)",
        body: notice(row, release.body ?? ""),
        prerelease: true,
      };
      if (
        release.name !== data.name ||
        release.body !== data.body ||
        !prerelease
      )
        changes.unshift({ tag, to: "withdrawn", id, data });
      continue;
    }
    let record;
    try {
      record = recordFor(tag);
    } catch {
      record = null;
    }
    if (!record || !holdsSignedFiles(release, record)) {
      unverified.push(tag);
      continue;
    }
    const preview = record.channel === "preview";
    if (!preview) stable.push(tag);
    if (prerelease !== preview)
      changes.push({
        tag,
        to: record.channel,
        id,
        data: { prerelease: preview },
      });
  }
  const newest = stable.reduce<string | null>(
    (best, tag) => (best === null || newer(tag, best) ? tag : best),
    null,
  );
  const latest = (await api.latest())?.tag_name ?? null;
  const plan = {
    changes: changes.map(({ tag, to }) => ({ tag, to })),
    latest: { now: latest, next: newest },
    unverified,
  };
  if (!values.execute) return { status: "PLAN", ...plan };
  // A withdrawal only warns people, so nothing may delay it.
  for (const { id, to, data } of changes)
    if (to === "withdrawn")
      need(await api.edit(id, data), "The release disappeared");
  need(
    !unverified.length,
    "A public release does not match a signed record, or the policy is closed: " +
      unverified.join(", "),
  );
  if (changes.some(({ to }) => to !== "withdrawn") || newest !== latest)
    anchored(process.env.RELEASE_REVIEWERS_SHA256);
  for (const { id, to, data } of changes)
    if (to !== "withdrawn")
      need(
        await api.edit(id, { ...data, make_latest: "false" }),
        "The release disappeared",
      );
  if (newest !== null && newest !== latest) {
    const { id } = all.find((release) => release.tag_name === newest)!;
    need(
      await api.edit(id, { make_latest: "true" }),
      "The release disappeared",
    );
  }
  need(
    ((await api.latest())?.tag_name ?? null) === newest,
    "GitHub still shows another latest release",
  );
  return { status: "APPLIED", ...plan };
});
