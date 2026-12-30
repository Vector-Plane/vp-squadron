# Technology inventory and change impact

Use the CLI in an adopted target. The root component is `.`. Nested components use case-sensitive paths relative to that root. For example, in a monorepo with `apps/web/package.json` inspect the local release of a package before changing it.

```sh
squadron foundry discover --dry-run
squadron stack inspect --component apps/web --technology axios
squadron stack drift --dry-run
squadron stack resolve
squadron docs query --component apps/web --technology axios --topic timeout --task review-http
squadron runbook validate
```

Inspect the dry run before resolving. Resolve stores the current inventory and scoped documentation locks. Use `--version` for a specific resolved or observed release. A missing match means that the selected version has no scoped evidence. Never treat it as authorization to install a package. Review the prior event snapshots for historical values.

## Scope

Discovery respects Git exclusions, nested ignore rules, protected names, links and the file limits in [recognition](adapters/README.md). Only allowlisted dotfiles such as .nvmrc and regular workflow YAML under .github/workflows enter discovery. Every parsed manifest is reopened read-only with a matching content hash. Filenames, asset exclusions and AGENTS.md paths are evidence for operator review. No script, local package, template hook or CI workflow is executed. Read each applicable AGENTS.md before authorizing work.

The lifecycle records a reason and candidate component roots. An empty product or guidance-only workspace can be GREENFIELD. Existing code or a contract makes the parser conservative about edits. An unexplained manifest, ignored data or assets can result in UNKNOWN. MONOREPO requires checking component boundaries. MIGRATION requires distinct observed roots supplied explicitly and never changes files on its own. A lifecycle classification is independent from write authorization. Review implementation maturity and generated starter code manually.

## Reading the records

- The inventory in runbook/discovery/technology-stack.yaml has stable IDs based on component, ecosystem, normalized name, scope and slot. The same package can have separate versions in different components, roles and nested npm locations. Treat the identity as an internal ecosystem key. It does not authenticate the publisher.
- Declared stores a version constraint or a pin. Resolved records a release or image digest from a recognized lock or digest. Observed records local CLI Node and applicable CPU or OS values. A range, tag, CI setting or declaration alone never establishes a running release. Even a fully pinned declaration without corroborating lock or observation remains RANGE_ONLY. Platform deployment remains unknown. Review local SDK signature evidence in the documentation registry separately.
- A language extension is an inferred hint. IMPORTED indicates a JS or TS static import candidate only. Dynamic, dead or conditionally loaded code requires runtime review. All other associations remain UNVERIFIED. Lock-only package records are grouped under transitive when the direct relationship cannot be established. This can include workspace entries, orphaned locks or a project itself.
- Runbook discovery coverage counts technology records, exact versions, locked versions, direct/transitive scopes, observed values, exclusions and explicit parser gaps. Read the per-path gaps alongside the inventory and source exclusions. The stack fingerprint covers extracted items, edges and gaps. The recognition fingerprint separately covers eligible project files.
- The dependency graph captures npm package, engine, optional and peer constraints. SATISFIES_RANGE means only the declared semver expression matches the recorded release. UNKNOWN includes unsupported or unproven checks. Resolve a MISMATCH against official release guidance and a reproducible build before proposing an edit. The compatibility view cannot independently establish deployment, advisory or end-of-life status.
- `stack drift` lists each added, changed or removed technology in `changes`, with its component and the release before and now. `null` means that it was not there.
- A changed lockfile updates its evidence hashes. The impact calculation compares individual version, identity, usage, evidence paths and graph relationships. It propagates through previous and current incoming edges. Unrelated entries in the same file can reuse their documentation. Missing edges limit propagation. Review baseline drift separately from current incompatibilities. No automatic upgrade is performed.

## Detector coverage and limits

| Input | Static evidence |
| --- | --- |
| npm manifests and shrinkwrap or package-lock | Scope, engines, nested locations, common workspace hoisting and exact package versions. Review aliases, overrides and missing targets manually. |
| pnpm and Yarn | Partial importer and descriptor support. Dynamic resolutions and peer suffixes need package-manager confirmation. |
| Pub, Python, Cargo and Composer | Common manifest and lock forms, including TOML, simple requirements, Pub and Composer scopes. No feature, marker or platform evaluation. |
| Go, Ruby, Swift, CMake, .NET and JVM | Selected literal declarations, SDK hints and supported lock forms. No interpreter execution, project evaluation or general constraint solver. Go checksums alone never choose a version. |
| Docker, CI, Kubernetes, Terraform and API schemas | Literal image references, selected workflow declarations, provider locks and protocol versions. No deployed resources queried. |
| Other sources | Language hints, unsupported-extension gaps and excluded-file ledger. Unknown formats cannot be assumed safe to parse. |

A record can be valid while its source mapping, release or compatibility is unknown. An inventory can be partial due to the recognition limits, malformed input, restricted metadata or unsupported formats. The detector caps total extracted claims at 20,000. Narrow the approved scope if a journal projection exceeds the storage limit.

## Extending detection

Edit the reviewed [language catalog](../config/detectors/languages.yaml) for new extension hints. The core discovery allowlist must also admit the file type. A trusted TypeScript integration can register a detector through `new Detectors().register(plugin)` and pass it to `inspect(root, snapshot, previous, {registry})`. Implement the [Detector contract](../src/stack/types.ts) with a unique ID, a path matcher and a bounded parser. Emit only public-format identifiers and constraints, classify ambiguity with the gap callback, and retain no raw values beyond parsing. Plugins run in process with the operator's permissions. Only reviewed built-ins are wired into the CLI. Project-supplied executable plugins are never loaded. Add a matching official source only after independently verifying identity, ownership, version applicability and permissions.

### Primary references

- [GitHub dependency graph supported ecosystems](https://docs.github.com/en/code-security/reference/supply-chain-security/dependency-graph-supported-package-ecosystems) for distinctions among package manifests and lockfiles.
- [npm package-lock](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/) and [node-semver](https://github.com/npm/node-semver) for package locations and constraint semantics.
- [Cargo manifests and locks](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html), [Pub dependencies](https://dart.dev/tools/pub/dependencies), [Python dependency specifiers](https://packaging.python.org/en/latest/specifications/dependency-specifiers/) and [Go module reference](https://go.dev/ref/mod) for ecosystem-specific evidence.
