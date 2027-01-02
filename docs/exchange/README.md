# Squadron Exchange · offline developer guide

This is a local catalog for an adopted project. There is no registry connection, account, submission queue, automatic update or arbitrary extension runtime. The local CLI and Workbench read the same inventory. Keep registry inputs, audit records, staging and private evidence on the owner's machine. Do not put these files into public release assets.

## Inspect before changing anything

Use the project's Node 24 build. Run from an adopted disposable project with the CLI on PATH. Without an installation, replace `squadron` with `node /path/to/vp-squadron/dist/cli/index.js`.

```sh
squadron exchange search inventory
squadron exchange search --kind skill
squadron exchange info plugin:squadron.inventory
squadron exchange validate --all
squadron exchange list
squadron exchange registry list
squadron exchange doctor
squadron exchange audit
squadron exchange outdated
```

Search uses local identifiers, publisher labels, license labels and requested capabilities. Limit results with `--kind`, `--origin` or `--channel`. The installed list includes pinned selections. Outdated compares locally visible versions at the same origin and channel. It does not contact publishers. Doctor reports malformed assets, stale roots and unavailable operations. Audit returns up to 100 journal event references. Validation covers schema, compatibility, local integrity and dependency resolution. A clean result grants no authority or grade.

Use each option once. Supply a single handle, either as a positional argument or with `--id`. Include an exact version after `@` or omit the suffix. Empty filters and competing selectors stop the read with exit 2. Choose one target or `--all` for validation. Search and inspection run against the read-only project journal. A denied policy or unavailable scope returns a redacted reason. Malformed Exchange YAML and unsafe links during validation retain their fixed diagnostics and exit 1.

| Kind | Canonical source | Supported operations |
| --- | --- | --- |
| Plugin | [SDK](../plugin-engine/README.md), plugin.yaml and operators.yaml | Scaffold, inspect, stage restricted files under quarantine. Only reviewed, pinned, installed official operators can activate. |
| Skill | [Skill Engine](../skill-engine/README.md), SKILL.md and skill.yaml | Inspect, validate dependencies, quarantine receipt for external packages. Bundled execution remains subject to skill policy. |
| Pack | [Pack schema](../../schemas/exchange-pack.schema.json) | Resolve a local reviewed selection and pin the exact graph of already installed trusted members. |
| Blueprint | Foundry catalog | Metadata only. Use Foundry for reviewed generation. |
| Specialist | Agent profiles | Metadata only. Unversioned profiles cannot install or grant a grade. |
| Other kinds | No Exchange handler | Blocked. No loading of scripts, URLs, container images, arbitrary archives or browser modules. |

## Local author workflow

```sh
squadron exchange init --kind plugin --id example.coverage
squadron exchange init --kind plugin --id example.coverage --execute --confirm PLAN_ID
squadron exchange validate plugin:example.coverage
squadron exchange install plugin:example.coverage --plan
squadron exchange install plugin:example.coverage --execute --confirm PLAN_ID
squadron exchange publish plugin:example.coverage --plan
```

Substitute each plan's actual `planId` only after reviewing the exact effect, target, permissions, policy, provenance and current workspace. A changed journal head, registry, package or policy requires a new preview. Consent confirms the reviewed plan under the existing operator policy. It cannot grant a refused action. An explicit quarantine receipt returns status QUARANTINED and exit 2. Dry runs and successful allowed operations return 0. A denied gate can return BLOCKED with exit 2 or a validation error with exit 1. Do not retry a mutation on exit 2 without inspecting the reported status.

For skills, review [impact-notes](../../templates/skill/impact-notes) and place your adapted package under `.squadron/skills/<folder>` in a disposable project. Use a namespace you control, declare license and provenance, and keep executable assets out. Supply `--kind skill` or `--kind pack` to init for a read-only template reference. TypeScript authors can use the [portable SDK](../../src/exchange/sdk.ts) for Target, Pack, PackageView, ExchangeIndex, Root, RegistryPort and handle. Only the file adapter is connected. The declarative plugin SDK remains the source of callable operator contracts.

For a pack, review [the sample](../../templates/exchange/inventory.yaml) and place it at `.squadron/exchange/packs/inventory.yaml` in a disposable project. The filename must match the segment after `local.`. Preview with `squadron exchange install pack:local.inventory --plan`. Review the ordered entries, permission union, missing optional dependencies and open missions. Executing a reviewed selection records one private lock, with no member activation or implicit grants. `exchange pin plugin:squadron.inventory@1.0.0` previews a single exact selection. `exchange pack export` emits a proposed manifest to stdout with the packages this project selected through `exchange pin`, up to 32 bundled or official members. Save it as `.squadron/exchange/packs/selection.yaml` in the other project. No private or third-party registry entries are included. Build larger selections explicitly.

`exchange enable` and `exchange disable` accept an exact plugin handle. Use a dry run before confirming. The canonical engine checks the execution lock, dependencies, policy and health before activation. `update`, `rollback`, `package`, `uninstall`, `publish` and registry add/remove are planning surfaces. Mutation through these paths is unavailable. Preserve installed files and old locks. Do not use a downgrade to undo registry revocation. Check the audit and canonical staging records after interruption. Reconcile a pending operation against its recorded digest and destination before any further action.

## Private registries and signed offline metadata

An operator can delegate independent namespaces to private, separately controlled local indexes. Never copy keys from a repository into your trust roots. There is no default registry. Review changes to the operator configuration independently, with explicit ownership and a separately authenticated fingerprint for every public key.

1. Use a private operator-owned Squadron config directory outside all projects, mode 0700. On Linux this is `$XDG_CONFIG_HOME/squadron`, defaulting to `~/.config/squadron`. The optional `exchange.yaml` file must have mode 0600. Follow the [trust schema](../../schemas/exchange-trust.schema.json). Specify a unique origin, delegated first ID segments, threshold and distinct canonical Ed25519 SPKI DER public keys encoded in base64. A platform without the ownership checks must use the unconfigured local catalog.
2. Place an independently reviewed static [index](../../schemas/exchange-index.schema.json) and detached signatures in `.squadron/exchange/<origin>/targets.yaml` and `signatures.yaml`. Sign the exact UTF-8 bytes of targets.yaml with existing trusted tooling. Each signatures.yaml array position corresponds to a pinned key. Use its base64 signature or null. Do not add private keys. Each accepted signed index lasts at most 31 days from the verifier's clock.
3. Targets refer to local canonical plugin or skill packages. Use the existing engine digest and summed file bytes from a clean local inspection. Stage sources under authorized plugin or skill roots. The index carries no download URL, README or grant. Missing bytes confer no new search result. A signed index cannot promote its contents. The [expired sample](../../examples/exchange/expired-index.yaml) and adjacent public keys and signatures are disposable negative fixtures. Their signing keys were generated in memory and discarded. Never authorize these public keys.
4. Preview `squadron exchange registry refresh --origin ORIGIN`. Independently verify the digest, threshold, sequence, namespace delegation and revocations. After approval repeat with `--execute --confirm PLAN_ID`. A newer index remains pending until explicitly accepted. Refresh reads local files only. Accepting a valid index appends its high-water mark and accumulated revocations to the existing project journal.
5. Use `exchange info` to inspect the local match. VERIFIED_INDEX authenticates signed metadata for matching local bytes. The package may still be quarantined. Check current signature, publisher, release, install status and policy separately. Snapshot files must remain available offline. An unavailable or changed source blocks affected selections. Removing trust roots preserves historical denials.

The local project journal and secure operator config are required trust boundaries. Restoring an old project backup also restores its earlier high-water marks. Reconcile signed metadata and current revocations with the operator independently before using a restored workspace. See [design, review and incident policy](decisions.md).
