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
| HTTPS, EXACT | A page whose address contains the same full commit that the workflow uses. A workflow on another commit stays unresolved. |
| LATEST_ONLY | A general candidate or provisional guide. Never use it alone to approve a version-dependent change. |
| MISMATCH | The observed release conflicts with the selected version or the reviewed guide covers a different range. Resolve the conflict before relying on it. |
| DISCOVERED, UNAVAILABLE, BLOCKED, STALE, EXCLUDED | Metadata only, a failed lookup, a policy restriction, expired evidence or a platform constraint. Inspect the reason. |

Local npm package checks read only bounded, catalog-specified reference files. The resolver compares the package name, declared repository, package version and known symbol names. A lexical hit cannot prove a call signature or rule out a compromised package. Verify the lock and installation independently. The npm manual is the one bundled alongside the selected Node executable. Verify the actual package manager separately. Node evidence covers the current process. Flutter and Dart evidence comes from installed Flutter SDK metadata, selected declarations and file hashes. No package script, SDK tool or linked executable runs during lookup. A newer global guide never replaces a matching local reference.

The lexical lookup selects matching symbols and topics and returns bounded original notes. If there is no lexical hit it reports the remaining source scope. It does not answer arbitrary questions or establish that all relevant sources agree. Compare multiple component versions explicitly. Keep the original task, version, retrieval time, hash, gaps and evidence locator with the reviewer.

## Coverage counts

`docs status` places every source in one group. Verified, unresolved and not applicable add up to the total. Stale sources stay in the unresolved group. Platform constraints, font packages marked `exempt` in the catalog and private packages of the same project linked by path are not applicable. They never count as verified and a mission task that names one stays blocked. `directVerified` over `directApplicable` leaves out transitive packages, which remain unresolved until a task needs one reviewed.

## Search the local text

```sh
squadron knowledge query --text "backup restore"
squadron knowledge query --text "quarantine" --kind ADR
squadron knowledge query --text "createSourceFile" --kind Documentation
```

The search covers decisions, specifications, findings, changes, plans, milestones, evidence, owner lessons and documentation source metadata. It does not read Markdown files, prompts, events or records classified as RESTRICTED. Every word must match. Accents and case are ignored and a joined term such as `read-only` matches adjacent words. A query takes one to eight words, always as plain text. At most 20 results appear, with the total.

Each result shows its origin, version, state and validity. Installed references are rechecked on every search. Only a current verified source reads VERIFIED. The index lives in memory for one command and nothing is written. A match shows where a text is, not that it is right.

## Keep lessons from finished work

A lesson is short advice that you write after a run, mission or decision. Squadron shows the recorded facts and never writes or summarizes a lesson.

```sh
squadron lesson evidence --mission demo
squadron lesson propose --file lesson.yaml --execute
squadron lesson approve --id check-types
squadron lesson approve --id check-types --execute
squadron lesson list
squadron lesson revoke --id check-types --execute
```

```yaml
id: check-types
when: Changing a shared type
advice: Update every consumer in the same change and run the type check.
origin: { mission: demo }
appliesTo: [src/contract.ts]
days: 90
```

With `--mission`, `candidates` lists recorded failures that may deserve a lesson:

| Rule | What the history shows |
| --- | --- |
| `REPEATED_FAILURE` | The same reason stopped two or more attempts. |
| `FIXED_AFTER_RETRY` | An attempt failed, or you refused it, and a later attempt of the same task was accepted. |
| `CHECK_FIXED` | A check failed in one delivery and passed later in another that failed no check. |

A candidate is not a lesson and not a proposal. It names the reason, task or check in `subject`, and each event in `lines`. It does not say what to learn, and two failures with the same reason can have different causes. Its `form` has only the origin filled. `lesson propose` refuses it until you write the rest. Reading candidates records nothing.

An empty list means that no rule applies. `incomplete` says that some records could not be read, as in [mission summary](operations/README.md#read-what-happened-in-a-mission). `candidates: null` comes with the reason in `unavailable`.

`origin` names one recorded `run`, `mission` or `decision`. `appliesTo` lists 1 to 10 files. A lesson lasts 90 days unless `days` says otherwise, 180 at most, counted from approval. Approval shows the whole text and asks for [a new code that you type](governance/README.md#decisions-with-a-typed-code). A terminal does not prove that a person is there: a program can open one. New text under the same ID needs a new approval and withdraws the earlier one. `lesson propose` then shows the digest of the earlier text in `withdraws` and the runs that received it in `sentTo`. A revoked ID cannot be used again.

While a mission runs, `lesson revoke` answers `Maestro lease busy`: the mission keeps the journal until it stops. Wait or use `mission pause`, then revoke. A lesson revoked in that pause is not sent after the resume. Full-width and other compatibility forms in a lesson are checked as the plain characters.

| State | Meaning |
| --- | --- |
| `ACTIVE` | Approved here, still valid and its files are unchanged. |
| `PROPOSED` | Waiting for your approval. |
| `EXPIRED`, `REVOKED` | No longer counts. Expired text can be approved again. |
| `NOT_YET_VALID` | Approved while the clock was ahead of the current one. Approve it again. |
| `STALE` | A file in `appliesTo` changed. Propose the lesson again. |
| `IMPORTED` | Approved in the source of a restored or imported copy. Approve it again here after `recovery release`. |
| `INVALID` | The record does not match its digest or limits. |

Text with control or invisible characters, `://`, shell symbols such as `$`, `|`, `<`, `>` and `&&`, or a known credential format is refused. This is not a filter for addresses or commands: `example.com/x` and a plain command still pass, and so does a plausible but wrong sentence. Read each one. A clock set back does not revive an expired lesson once a later event is recorded. An event dated in the future can expire a lesson early. Approve it again. A lesson is advice and never grants permission, spending or scope. An agent receives lessons only if the project opt-in sends them, as described in [lessons for agents](adapters/README.md#lessons-for-agents). `lesson revoke` lists the runs that already received that text in `sentTo`. It cannot take the text back.

### Consider a suggestion from an agent

With `context: { proposals: true }` in the opt-in, the prompt tells the agent that it may end with one suggested lesson. The suggestion stays in a private file beside the diff and the run record keeps only its digest. It is not a lesson, does not appear in `lesson list` and no agent receives it.

```sh
squadron lesson evidence --run-id RUN
```

`suggestedByAgent` shows the text. Treat it as unverified. To use it, write your own lesson file with that run as `origin`, propose it and approve its digest as usual. If you copy both lines of any recorded suggestion unchanged, `source` says `agent` in the proposal, the approval and `lesson list`, whatever `origin` names. Any other text says `operator`.

A suggestion is dropped if the run was not ready for review, or if its text breaks the rules above. `UNAVAILABLE_OR_CHANGED` means that the file is missing or no longer matches its digest.

`agents clean` removes the working copy of a run and keeps its diff and its suggestion. Nothing deletes a suggestion by itself. To delete one, remove `lesson-proposal.json` from the folder of the run, beside `changes.diff`, under `agent-runs/` in the Squadron data directory. The digest stays in the run record. A lesson that you proposed from it is separate: use `lesson revoke`.

## Mark a consultation

`docs query` returns the `id` of the recorded pack. `docs rate --id ID --useful yes|no` stores your mark in that record and `docs status` counts the marks. The last mark counts and earlier ones stay in the history. A mark changes no source status or gate. Text searches are not recorded, so they take no mark.

## Network and cache boundaries

Only the package-pinned catalog can enable a network destination. No URL, search term, project identifier, path, private package name or source code is interpolated into a request. TLS requests use a vetted public IPv4 answer and the publisher hostname for certificate validation. Non-public answers, redirects, unsupported media, oversized bodies, credentials and unreviewed paths fail closed. These controls assume a trusted runtime, network and certificate store. Use operating-system egress controls as defense in depth.

The adapter checks robots.txt before retrieval. It conservatively honors relevant disallows and unsupported crawl delays. A 404 for robots.txt indicates absent directives under [RFC 9309 section 2.3.1.3](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.3.1.3). Other errors block retrieval. The [Node site policy](https://nodejs.org/robots.txt) restricts its versioned docs directory. Retain local Node evidence when the page cannot be fetched. Review publisher terms separately before enabling any URL. The project does not grant permission to reproduce third-party content.

One request lane serializes downloads, with at least 500 ms between starts on the same hostname, a two-million-byte response ceiling, six-second request timeout and at most one retry for selected transient failures. Negative entries expire in five minutes. Positive entries expire within a day or earlier under server cache directives. GitHub allows five minutes for raw files, so an action page becomes STALE soon after the lookup and needs a new one before use. An online request with no reviewed page to fetch is refused before anything is requested or recorded. Last-Modified and ETag permit conditional revalidation. Restricted responses produce blocked metadata. Raw documentation and embeddings are never archived. The journal keeps hashes, retrieval metadata, symbol names and curated summaries. Restoration assumes a trusted reviewed export. Stop if a cache or catalog was altered unexpectedly.

## Extending coverage

1. Confirm an exact ecosystem identity with authoritative publisher metadata and an independently reviewed source. For example compare [TypeScript 5.9 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html) with the [5.9.3 release](https://github.com/microsoft/TypeScript/releases/tag/v5.9.3).
2. Add a metadata-only entry to the catalog. Include its publisher, authority evidence, topics and independently confirmed references. Leave unknown versions unresolved.
3. If allowed, add a specific local reference path and symbols or one static HTTPS URL with checked markers, applicable range and an original note. A range must be backed by actual documentation. Never enable redirects, arbitrary links or template commands.
4. Have an independent reviewer inspect the resulting file and update the LF-normalized SHA-256 pin in the [catalog loader](../src/resolver/catalog.ts). Rebuild and exercise disposable projects with matching, mismatched and unavailable versions. A catalog revision invalidates dependent cache authority.
5. Keep internal technology records private. The current adapter has no automatic sitemap, llms.txt, MCP, authenticated portal or secondary-source crawler. Use the offline pack for manual continuation.

The [Node HTTPS API](https://nodejs.org/api/https.html), [DNS API](https://nodejs.org/api/dns.html), [npm lockfile guide](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/), [Flutter architecture guide](https://docs.flutter.dev/app-architecture/guide), [YAML documentation](https://eemeli.org/yaml/) and [Ajv guide](https://ajv.js.org/guide/getting-started.html) informed the adapter and catalog.
