// Release notes come from the reviewed changelog, never from commit messages.
import { need } from "./authority.ts";

// "## 3.0.1 — 2027-01-15" and its text, up to the next section.
export function section(changelog: string, version: string) {
  const parts = changelog.replaceAll("\r\n", "\n").split(/^(?=## )/m);
  const found = parts.filter((part) => {
    const title = part.split("\n", 1)[0]!;
    return title === "## " + version || title.startsWith("## " + version + " ");
  });
  need(found.length <= 1, "CHANGELOG.md repeats this version");
  if (!found.length) return null;
  const [title, ...lines] = found[0]!.split("\n");
  const text = lines.join("\n").trim();
  need(text, "The changelog section is empty");
  return { date: / — (\d{4}-\d{2}-\d{2})$/.exec(title!)?.[1] ?? null, text };
}

export const marker = (tag: string) => `<!-- squadron-release ${tag} -->`;

export function notes(input: {
  tag: string;
  revision: string;
  repository: string;
  text: string;
  files: Map<string, { sha256: string }>;
}) {
  const { tag, revision, repository, text, files } = input;
  return [
    marker(tag),
    text,
    "## Verify your download",
    "Requires Linux x64 and Node.js 24.14 or later in the 24.x line.",
    [
      "```sh",
      "gh attestation verify FILE --repo " + repository + " \\",
      `  --signer-workflow ${repository}/.github/workflows/release.yml \\`,
      "  --source-ref refs/tags/" + tag,
      "sha256sum --check --ignore-missing SHA256SUMS",
      "```",
    ].join("\n"),
    "Source revision `" + revision + "`",
    [
      "| File | SHA-256 |",
      "| --- | --- |",
      ...[...files].map(([name, f]) => `| ${name} | \`${f.sha256}\` |`),
    ].join("\n"),
  ].join("\n\n");
}
