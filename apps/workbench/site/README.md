# Squadron product page

The public page uses the Workbench lockfile, icon components, local fonts and [VectorPlane design tokens](../../../packages/workbench-kit/tokens.css). Its own Next.js App Router entry excludes pairing, operator controls and project state. All examples are instructions for the visitor's terminal. Copying a command does not run it.

## Build and review

Run from the repository root in a clean checkout with the same Node 24 and npm 11 toolchain as the Workbench.

```sh
npm --prefix apps/workbench ci --ignore-scripts --no-audit --no-fund
npm --prefix apps/workbench run build:pages
node apps/workbench/node_modules/typescript/bin/tsc -p apps/workbench/site --noEmit
```

Inspect the static export in `apps/workbench/site/out/`. The site uses [Next.js static export](https://nextjs.org/docs/app/guides/static-exports) with [basePath](https://nextjs.org/docs/app/api-reference/config/next-config-js/basePath) set to `/vp-squadron`. Serve the export under that prefix on loopback for local review. Check setup, both languages, theme switching, keyboard focus and mobile layout. Compare the commands with the [first mission](../../../README.md#run-a-first-mission).

[assets.mts](assets.mts) copies eight approved media files and assembles the license notices. The hero uses the public README illustration. [Badge provenance](../../../assets/badges/NOTICE.md) covers the six independent tools. Review the final output for unexpected files, source maps, private paths, credentials and network requests. Review all links and product claims before each publication.

## Publication boundary

Use the [GitHub Pages branch option](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) with the root of `gh-pages` as the source. Only that branch holds the reviewed static export. Include the hidden `.nojekyll` file so GitHub serves the generated `_next` paths. Never publish the repository root, local Workbench output, project runbook, raw harness evidence or private relay state.

Publishing requires owner authorization for the destination and scope. A push to main alone leaves the public site unchanged. After a Pages update, compare the live index and media against the reviewed files and verify the HTTPS path. For rollback, review the previous public export for revoked or inaccurate content and restore its tree with a new commit on the Pages branch. Keep source history intact. Website publication does not publish a software release.

## Motion and accessibility

The public illustration moves one task between board columns. Light travels along the desk cables and code lines appear on the screens. These decorative SVG elements share the banner coordinates. They have no connection to mission activity. The local Squad Room retains its separate event-driven behavior.

The design follows the [web.dev animation guide](https://web.dev/articles/animations-guide) for geometry changes through transforms and opacity. A native keyboard button pauses the full illustration following [WCAG 2.2.2](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html). The [reduced motion preference](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion) selects the original still image. [Intersection Observer](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) and page visibility suspend playback offscreen. Review sources checked 2026-12-27. These choices cover individual behaviors and do not establish WCAG conformance.
