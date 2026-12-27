# Implementation source ledger

Reviewed on 2026-12-27. The implementation uses the Node 24.22.2 local signature pack for createServer. Additional public references below inform design only. No authenticated access to an external account or live deployment was required. Recheck availability, price, eligibility, runner image, signing identity and current release documentation before any operational change.

- Workbench uses Next 16.4.6, React 19.3.1, TypeScript 5.9.3, Three 0.180.0 and Fontsource variable packages 5.3.0. The static export is served on a fixed loopback origin. The existing service controls all private responses. Webpack uses the TypeScript compiler API because this build could not parse the separate CLI configuration output.
- The independent live shell locks Next 16.5.3, Wrangler 4.177.0, Miniflare 5.20261217.1 and pnpm 10.12.1. Its own runbook describes the tested browser and relay lifecycle. The browser consumes generic static HTML. No SSR adapter is necessary. Ordinary live connections end when the room is evicted. Production transport and managed limits remain unqualified.
- Packaging observed npm 11.19.1, dpkg-deb 1.21.22 and GNU tar 1.34. GitHub is the proposed canonical origin and optional R2 would carry only public release bytes. No GitHub entitlement, R2 cost, custom domain, publisher or runner availability has been verified.
- TUF, SLSA, Sigstore and GitHub attestations are evaluation references. The local signed Exchange index is its own bounded offline preview. External metadata rotation, transparency and release identity verification are outstanding. No SLSA level, WCAG conformance or signing service eligibility is claimed.

- [nextjs.org · docs · app · guides · static-exports](https://nextjs.org/docs/app/guides/static-exports)
- [developers.cloudflare.com · workers · framework-guides · web-apps · nextjs · ](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/)
- [developers.cloudflare.com · workers · framework-guides · web-apps · opennext · ](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/)
- [developers.cloudflare.com · workers · best-practices · ](https://developers.cloudflare.com/workers/best-practices/)
- [developers.cloudflare.com · workers · platform · limits · ](https://developers.cloudflare.com/workers/platform/limits/)
- [developers.cloudflare.com · durable-objects · best-practices · websockets · ](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [developers.cloudflare.com · durable-objects · best-practices · rules-of-durable-objects · ](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- [developers.cloudflare.com · durable-objects · concepts · durable-object-lifecycle · ](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- [developers.cloudflare.com · workers · platform · storage-options · ](https://developers.cloudflare.com/workers/platform/storage-options/)
- [www.w3.org · TR · WCAG22 · ](https://www.w3.org/TR/WCAG22/)
- [refactoring.guru · design-patterns · catalog](https://refactoring.guru/design-patterns/catalog)
- [theupdateframework.io · docs · security · ](https://theupdateframework.io/docs/security/)
- [slsa.dev · spec · v1.2 · tracks](https://slsa.dev/spec/v1.2/tracks)
- [slsa.dev · spec · v1.2 · provenance](https://slsa.dev/spec/v1.2/provenance)
- [docs.github.com · en · actions · concepts · security · artifact-attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)
- [docs.github.com · en · actions · how-tos · secure-your-work · use-artifact-attestations · increase-security-rating](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/increase-security-rating) — page availability or version-specific eligibility unresolved.
- [docs.github.com · en · actions · how-tos · secure-your-work · use-artifact-attestations · verify-attestations-offline](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline)
- [docs.sigstore.dev · ](https://docs.sigstore.dev/)
- [spdx.dev · ](https://spdx.dev/)
- [cyclonedx.org · ](https://cyclonedx.org/)
- [semver.org · ](https://semver.org/)
- [nextjs.org · docs · app · guides · content-security-policy](https://nextjs.org/docs/app/guides/content-security-policy)
- [docs.github.com · en · repositories · releasing-projects-on-github · about-releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [developers.cloudflare.com · r2 · buckets · public-buckets · ](https://developers.cloudflare.com/r2/buckets/public-buckets/)
- [developers.cloudflare.com · cache · interaction-cloudflare-products · r2 · ](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/)
- [developers.cloudflare.com · r2 · pricing · ](https://developers.cloudflare.com/r2/pricing/)
- [learn.microsoft.com · en-us · windows · package-manager · winget](https://learn.microsoft.com/en-us/windows/package-manager/winget) — page availability or version-specific eligibility unresolved.
- [learn.microsoft.com · en-us · windows · apps · package-and-deploy · choose-distribution-path](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/choose-distribution-path)
- [learn.microsoft.com · en-us · windows · apps · package-and-deploy · code-signing-options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
- [developer.apple.com · documentation · security · notarizing-macos-software-before-distribution · ](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/)
- [threejs.org · docs · ](https://threejs.org/docs/)
- [fontsource.org · docs · getting-started · install](https://fontsource.org/docs/getting-started/install)
- [manpages.debian.org · bookworm · dpkg · dpkg-deb.1.en.html](https://manpages.debian.org/bookworm/dpkg/dpkg-deb.1.en.html)
- [github.com · dchest · tweetnacl-js](https://github.com/dchest/tweetnacl-js) — page availability or version-specific eligibility unresolved.

## Workbench interaction review · 27 December 2026

The changes use the local palette and components. The following living documentation was read for design and interaction guidance. Product and visual references confer no redistribution rights.

- [Linear UI refresh](https://linear.app/changelog/2026-03-12-ui-refresh) and [process notes](https://linear.app/now/behind-the-latest-design-refresh) informed consistent header placement, quieter navigation and emphasis on the active task.
- [Linear boards](https://linear.app/docs/board-layout) informed grouped workflow views. Squadron's local transition rules are unchanged.
- [TanStack design system](https://tanstack.com/ds), [Panel](https://tanstack.com/ds/panel), [Navbar](https://tanstack.com/ds/navbar) and [typography](https://tanstack.com/ds/typography) informed role-based typography, grouped utilities and progressive disclosure.
- [TanStack Table v8 pagination](https://tanstack.com/table/v8/docs/guide/pagination) informed filter reset, zero-based internal cursors and page boundaries. The adapter uses React state over bounded owner projections and has no new package dependency.
- [MDN Fullscreen API](https://developer.mozilla.org/en-US/docs/Web/API/Fullscreen_API/Guide) and [W3C focus visibility](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html) informed explicit entry, exit event handling, viewport fallback and keyboard review. Permissions and user activation still depend on the browser.

The local signature pack covers the server. The installed browser sources and Next, React and Three packages provided additional API evidence. The offline stack index by itself did not cover all client symbols.

### Activity rendering, 2026-12-27

Reviewed [Three.js WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html), [browser frame scheduling](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame) and [reduced motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion) against the installed renderer and browser. The local documentation search had no exact timer match. Browser behavior requires separate observation in the external harness.
