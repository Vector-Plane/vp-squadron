# Exchange v1 decisions and verification

Implementation draft, reviewed acceptance pending. Checked 2026-12-27. Exchange is a local filesystem adapter for Squadron 3.0.0. Its metadata contract is versioned separately from the existing v3 skill schema and plugins/v1 package contract. Breaking metadata changes require an RFC, a migration preview, preserved audit and lock records, an independent fixture campaign and explicit approval.

## Scope and acceptance contract

| ID | Authoritative input and decision | Evidence |
| --- | --- | --- |
| EX-S1 | Owner reads authorized catalog metadata. No code, external fetch, grade or badge from an extension. | EX1, EX2, EX3, EX11 |
| EX-S2 | Operator pins public keys and namespaces separately. Validate detached signatures, validity, ownership, immutability and sequence before accepting a local snapshot. | EX4–10, EX16–17 |
| EX-S3 | Operator reviews a deterministic preview before changing state. A permission request is never an execution grant. | EX12–15 |
| EX-S4 | Exact, bounded pack selection uses the existing dependency engines and a single local lock transaction. Cycles and unsafe manifests block. | EX18–21 cover planning and rejection. Lock recovery drill pending. |
| EX-S5 | Journal records project history. No private registry publication. | EX22 covers projection validation. Independent review pending. |

### ADR EX-01 · authority and distribution

Use a Facade over the existing plugin and skill engines and an Adapter for a static local index. This keeps staging, revocation, leases, permission decisions and quarantine in the existing control plane. A parallel installer or remote search service would require another authorization and recovery boundary. Direct engine commands keep their original governance. Exchange adds restrictions to its own actions. Operator roots are private and external to the project. Only reviewed official plugin pins have an activation path. Untrusted code, third-party UI execution, registry downloads and remote install are unavailable. Cross-origin referrals, redirects and implicit namespace fallback have no implementation.

### ADR EX-02 · trust and release integrity

The [TUF threat model](https://theupdateframework.io/docs/security/) and [specification](https://theupdateframework.github.io/specification/latest/) informed the update review. A full TUF client remains a prerequisite for an online distribution channel. This local adapter verifies a single bounded, immutable snapshot with [Node 24 Ed25519 verification](https://nodejs.org/docs/latest-v24.x/api/crypto.html), canonical distinct public keys, threshold, expiration, explicit namespace bindings and journaled high-water marks. No online roots, automatic rotation, independently signed timestamp/snapshot roles or delegated TUF metadata exist. Protect the local clock and journal. Offline state cannot establish the latest remote revocations. YAML parsing rejects duplicate keys, aliases, unknown tags and undeclared fields. Detection of suspicious text is heuristic. No package's own validator receives tools.

[SemVer](https://semver.org/) version and range interpretation uses the existing [node-semver](https://github.com/npm/node-semver) lock. Registry namespace and exact version integrity take precedence over version ordering. Candidate selection is bounded to one concrete resolution per identity. Ambiguous dependency versions require operator review. Optional plugin dependencies use the canonical resolver. No peer resolution or automatic migrations. Reject unknown package types and unsafe assets without extraction. Exchange performs no package lifecycle scripts.

### ADR EX-03 · transaction and recovery

The command boundary binds confirmation to journal sequence, head, policy and the reviewed plan. The project lease fences journal changes. Snapshot receipts under `exchange/catalog` retain historical digests, sequence and cumulative revocations. Desired selections under `exchange/locks` do not mark plugins active. Canonical activation records reflect the health-checked binding. Use the existing approved backup procedure before migration. Never recover by lowering a signed sequence. Inspect missing or conflicting projections with the operator before reconciliation. No automatic restart, removal, application update, emergency privilege grant or network job.

## Contributor and incident policy

Apply [community governance](../../GOVERNANCE.md), [community license](../../LICENSE.md), [code of conduct](../../CODE_OF_CONDUCT.md) and [private security reporting](../../SECURITY.md). Do not imply OSI approval, trademark rights or permission to redistribute private code. An UNLICENSED package or unresolved asset right blocks release. Retain author notices and required signoff. The publisher retains ownership of independent work. Namespace assignment and transfer require evidence of ownership, maintainer review and conflict disclosure. Reject impersonation, hidden trackers, deceptive instructions, undeclared access or setup hooks, obfuscation and unverifiable binaries. New maintainers should reproduce the disposable workflow, disclose conflicts and obtain independent approval before any signing role. The author cannot approve their own elevated access.

For public submission, prepare a minimal separate registry PR with immutable reviewed source, package digest and length, publisher and namespace proof, dependencies, human review and synthetic conformance evidence. Keep candidate CI read-only without signing credentials. Require independent review of workflow changes and pin actions. Verify expected identity, issuer, subject digest, source commit and workflow against retained [SLSA 1.2 provenance](https://slsa.dev/spec/v1.2/provenance), [GitHub attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations) or an approved [Sigstore](https://docs.sigstore.dev/) process. Preserve an [offline verification bundle](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline) and a reviewed [CycloneDX](https://cyclonedx.org/) or [SPDX](https://spdx.dev/) inventory. These are release requirements, not implemented approvals. No public registry, publisher key, hosted release, eligibility badge, SBOM verification or SLSA claim is provided here.

Suspend publication and affected execution on suspected compromise. Preserve local evidence, record impacted digest, date and rationale privately, then distribute a reviewed higher-sequence revocation. Omission or deprecation alone is insufficient. Re-establish compromised roots out of band with independent approval, verify all affected releases and preserve high-water marks. A false positive can be appealed privately with a reproducible synthetic case. Require reviewed remediation with a new immutable version. Never reactivate a known revoked digest. Publish only sanitized advisories with explicit authorization. No hosting or infrastructure cost was measured.

## Reproduction and limitations

From the Squadron root, use Node 24.22.2 and the pinned dependencies. The separate Linux CLI observer creates a private temporary project, operator configuration and disposable signing keys. It writes only local evidence and exercises real CLI commands. Review the printed evidence directory after each run. Preserve unresolved results under owner retention policy. No HTTP, UI, browser or cloud conclusion follows from these subprocess observations.

```sh
npm run typecheck
npm run lint
npm run build
node ../vp-squadron-harness-e2e/exchange/observe.ts --execute local-review
```

The first CLI observer attempted piped process capture and returned unparsed results under sandbox restrictions. A repeated pre-integration run with private file descriptors observed unknown command errors for EX1 and EX2. A disposable CLI snapshot with a temporary dispatch shim then matched 23 expected observations on Linux x64, Node 24.22.2, from 16:22:35 to 16:26:58 UTC. Single recorded subprocess intervals ranged from 6,229 to 14,086 ms, including startup and validation. This is a single campaign on a shared host. No throughput or saturation conclusion. Private rows JSONL SHA-256 was `d766d8d00fd7b6ac5ad99d3b7742e4408f2d73da827f652ef5f8f68d0c128c62`. The red baseline SHA-256 was `d9c9b4d4ec4cc76ca40374923d6283b540f5f176577c0c99493a162ba2cfe988`.

The initial EX15 showed missing plan confirmation. The retained sibling observer now requests a confirmed preview to isolate the trust gate. An integrated CLI check with the actual confirmation ID then rejected activation with “Independent plugin review and local trust pin required”. The integrated CLI initially rejected the dry-run switch. After the dispatch fix, the sample pack resolved exactly three entries, the local inventory query returned both kinds and validation checked 43 records in the disposable project including the sample pack. A complete rerun of the revised observer, independent verifier, cross-host evidence, private registry key rotation, sandboxing, grading and release qualification remain open.
