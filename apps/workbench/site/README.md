# Squadron product page

The public page uses the Workbench lockfile, icon components, local fonts and [VectorPlane design tokens](../../../packages/workbench-kit/tokens.css). Its own Next.js App Router entry excludes pairing, operator controls and project state. The public mission is an illustration. The setup commands are instructions for the visitor’s terminal. Copying a command does not run it.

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

GitHub Pages uses a manual [Actions workflow](../../../.github/workflows/pages.yml) on main with the github-pages environment. The approved export lives in main history. The workflow validates the pinned tree and archives only its public contents. A push does not publish new visuals. Review any replacement export and pin separately before authorized dispatch. For rollback, review and restore a safe approved export pin. Compare public bytes after every deployment.

The local preview can query the public GitHub Releases API during a build with `SQUADRON_REFRESH_RELEASE=1 npm --prefix apps/workbench run build:pages`. A normal offline build links to GitHub. Empty results and unavailable metadata are distinct. A stable version links to its exact tag. The browser makes no release API calls. The current workflow does not regenerate or publish a replacement on a release event.

Keep the authorized VectorPlane symbol beside Squadron and in the VectorPlane footer. Inspect both themes, small screens, keyboard menu, reduced motion, diagram controls and the illustrative Sprint board before any new deployment.

## Motion and accessibility

The public illustration moves one task between board columns. The illustrated Maestro travels between workstations. The source, diff and terminal show one synthetic pagination fix. Four scripted speakers share an 18-second loop. The conversation is also available as a transcript under Pipelines. These decorative SVG elements share the banner coordinates. They have no connection to mission activity. The local Squad Room retains its separate event-driven behavior.

The design follows the [web.dev animation guide](https://web.dev/articles/animations-guide) for geometry changes through transforms and opacity. A native keyboard button pauses the full illustration following [WCAG 2.2.2](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html). The [reduced motion preference](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion) keeps the scene still. [Intersection Observer](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) and page visibility suspend playback offscreen. Review sources checked 2026-12-27. These choices cover individual behaviors and do not establish WCAG conformance.
