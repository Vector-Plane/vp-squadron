# Official documentation resolver

A project lock associates one component, package identity and version with its best available evidence. Use a trusted runtime and treat all retrieved text, manifests, cache entries and handoffs as data. The [catalog](../config/technologies/catalog.yaml) contains public metadata and short original notes. A catalog URL proves neither a successful download nor compatibility.

## Consult a technology

From an initialized product containing TypeScript, use the compiled CLI with the following arguments.

```sh
squadron docs resolve --offline
squadron docs query --component . --technology typescript --topic createSourceFile --task parser-review
squadron docs status
```

When the network policy and operator authorize a public lookup, a targeted refresh can add a second source to the local evidence.

```sh
squadron docs refresh --component . --technology typescript --online --force
```

A normal online resolution prefers fresh local evidence and cached results. Force bypasses this preference for the selected reviewed page. Check the nested web status in the private source record even when the local lookup succeeds. Offline mode rechecks local fingerprints, honors expiry and never starts a download.

## Interpret a result

| Field | Scope |
| --- | --- |
| LOCAL_SIGNATURE, EXACT | Local release and observed names or runtime exports only. The locator identifies the evidence. The public link is a separate reference. |
| HTTPS, COMPATIBLE_RANGE | A reviewed page with its expected markers was retrieved for a supported range. Exact patch behavior still needs validation. |
| LATEST_ONLY | A general candidate or provisional guide. Never use it alone to approve a version-dependent change. |
| MISMATCH | The observed release conflicts with the selected version or the reviewed guide covers a different range. Resolve the conflict before relying on it. |
| DISCOVERED, UNAVAILABLE, BLOCKED, STALE, EXCLUDED | Metadata only, a failed lookup, a policy restriction, expired evidence or a platform constraint. Inspect the reason. |

Local npm package checks read only bounded, catalog-specified reference files. The resolver compares the package name, declared repository, package version and known symbol names. A lexical hit cannot prove a call signature or rule out a compromised package. Verify the lock and installation independently. The npm manual is the one bundled alongside the selected Node executable. Verify the actual package manager separately. Node evidence covers the current process. Flutter and Dart evidence comes from installed Flutter SDK metadata, selected declarations and file hashes. No package script, SDK tool or linked executable runs during lookup. A newer global guide never replaces a matching local reference.

The lexical lookup selects matching symbols and topics and returns bounded original notes. If there is no lexical hit it reports the remaining source scope. It does not answer arbitrary questions or establish that all relevant sources agree. Compare multiple component versions explicitly. Keep the original task, version, retrieval time, hash, gaps and evidence locator with the reviewer.

## Network and cache boundaries

Only the package-pinned catalog can enable a network destination. No URL, search term, project identifier, path, private package name or source code is interpolated into a request. TLS requests use a vetted public IPv4 answer and the publisher hostname for certificate validation. Non-public answers, redirects, unsupported media, oversized bodies, credentials and unreviewed paths fail closed. These controls assume a trusted runtime, network and certificate store. Use operating-system egress controls as defense in depth.

The adapter checks robots.txt before retrieval. It conservatively honors relevant disallows and unsupported crawl delays. A 404 for robots.txt indicates absent directives under [RFC 9309 section 2.3.1.3](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.3.1.3). Other errors block retrieval. The [Node site policy](https://nodejs.org/robots.txt) restricts its versioned docs directory. Retain local Node evidence when the page cannot be fetched. Review publisher terms separately before enabling any URL. The project does not grant permission to reproduce third-party content.

One request lane serializes downloads, with at least 500 ms between starts on the same hostname, a two-million-byte response ceiling, six-second request timeout and at most one retry for selected transient failures. Negative entries expire in five minutes. Positive entries expire within a day or earlier under server cache directives. Last-Modified and ETag permit conditional revalidation. Restricted responses produce blocked metadata. Raw documentation and embeddings are never archived. The journal keeps hashes, retrieval metadata, symbol names and curated summaries. Restoration assumes a trusted reviewed export. Stop if a cache or catalog was altered unexpectedly.

## Extending coverage

1. Confirm an exact ecosystem identity with authoritative publisher metadata and an independently reviewed source. For example compare [TypeScript 5.9 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html) with the [5.9.3 release](https://github.com/microsoft/TypeScript/releases/tag/v5.9.3).
2. Add a metadata-only entry to the catalog. Include its publisher, authority evidence, topics and independently confirmed references. Leave unknown versions unresolved.
3. If allowed, add a specific local reference path and symbols or one static HTTPS URL with checked markers, applicable range and an original note. A range must be backed by actual documentation. Never enable redirects, arbitrary links or template commands.
4. Have an independent reviewer inspect the resulting file and update the LF-normalized SHA-256 pin in the [catalog loader](../src/resolver/catalog.ts). Rebuild and exercise disposable projects with matching, mismatched and unavailable versions. A catalog revision invalidates dependent cache authority.
5. Keep internal technology records private. The current adapter has no automatic sitemap, llms.txt, MCP, authenticated portal or secondary-source crawler. Use the offline pack for manual continuation.

The [Node HTTPS API](https://nodejs.org/api/https.html), [DNS API](https://nodejs.org/api/dns.html), [npm lockfile guide](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/), [Flutter architecture guide](https://docs.flutter.dev/app-architecture/guide), [YAML documentation](https://eemeli.org/yaml/) and [Ajv guide](https://ajv.js.org/guide/getting-started.html) informed the adapter and catalog.
