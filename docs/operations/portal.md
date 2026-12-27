# Build a guide offline

From an initialized target, use the installed CLI or substitute the path to its compiled entry point.

```sh
squadron docs build --target . --sample
squadron docs preview --target . --port 4318
```

The sample uses [a publication list](../../examples/sample-runbook/guide.yaml) and ten public pages. Check that neither `PRIVATE_SAMPLE_MARKER` nor `UNLISTED_SAMPLE_MARKER` appears in `.squadron/site/index.html`. Search for “incident” and press Enter to jump to Recovery. Escape clears a focused search field. Navigation works with scripting off. Rebuilding replaces the previous guide only after rendering succeeds. After a failed build, treat the old artifact as stale.

## Author a project edition

1. Write reviewed, public summaries as separate Page records. Follow [the overview](../../examples/sample-runbook/overview.yaml) for the directed graph format. Use plain text, stable IDs beginning with a letter and up to 39 additional letters, digits, underscores or hyphens. Supply a short source revision and increment the record version when revising. Avoid URLs, markup, identifiers for individuals, infrastructure names and implementation details.
2. Create one PUBLIC Publication and order its PUBLIC Page IDs explicitly. No other kinds can enter the output. Missing, duplicated and private entries stop the build. Keep a private source record separate even when its summary is approved.
3. Validate the runbook and build without `--sample`. Inspect the returned SHA-256 digest and revision. Check keyboard navigation, zoom, search, page links and source labels at desktop and phone widths.
4. Have a second reader inspect the complete output for sensitive or incorrect content. Pattern checks reject common sensitive strings but cannot judge prose or detect all personal information. Only the single HTML file is a release candidate. Never serve the working directory.

The renderer embeds trusted CSS and search code with content security policy hashes. No analytics, remote fonts or network requests are required. Deployment remains manual and blocked by default. Before an authorized deployment, agree on destination, approval, access scope and rollback artifact. After deployment, record the actual target, release digest, previous known good digest and observed verification outcome privately.

## Technology summaries

Use `squadron docs project --file examples/foundry/public.yaml` in the reviewed Squadron checkout. The [example policy](../../examples/foundry/public.yaml) authorizes aggregate counts and five publisher identities. Adapt a copy under the target, review every previewed field, then rerun with `--execute`. Only execute when authorized to mark those specific summaries PUBLIC. Build with `squadron docs build`. There is no upload. A rebuilt site uses the last approved projection, so repeat projection after material changes or expiry. The six sections use fixed labels and approved URLs. Individual task IDs, private module names, findings, paths, content hashes and raw documentation do not belong in a public summary.
