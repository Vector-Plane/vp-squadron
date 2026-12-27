# Plugin engine and SDK 1.0.0

The local runtime discovers package metadata and interprets a finite set of read operators. A package can name a capability, select a reviewed operator and declare dependency and resource limits. It has no callback into the shell, project files, network or SQLite. Core code owns operator implementations, validation, policy, activation, journal updates and output filtering.

## Run the included plugin

Use the compiled Squadron CLI with Node 24.14 or later in the 24.x line. Run these commands inside an adopted, disposable project. Review the [manifest](../../plugins/official/inventory/plugin.yaml) and [runtime pins](../../config/plugins/trust.yaml) before activating anything. The pin represents local operator policy for this constrained built-in. It does not attest publisher identity or provide independent acceptance.

```sh
squadron plugins discover --dry-run
squadron plugins discover
squadron plugins inspect --id squadron.inventory
squadron plugins validate --id squadron.inventory
squadron plugins activate --id squadron.inventory
squadron plugins activate --id squadron.inventory --execute
squadron plugins health --id squadron.inventory
squadron plugins capabilities
squadron plugins invoke --id squadron.inventory --run-id counts-1 --execute
squadron plugins conformance --id squadron.inventory --run-id check-1 --execute
squadron plugins audit
squadron plugins deactivate --id squadron.inventory --execute
```

Discovery records a private registry snapshot only when it changes. List and status rescan without activating anything. Omit --execute for a preview of eligible operations. The CLI cannot create trusted approvals. Calling plugins approve with --execute still requires an independent grant. Missing prerequisites may produce validation errors with a nonzero exit code.

The bundled inventory.summary capability reads the last recorded source snapshot and emits three counters. The inventory.consistency contribution compares its eligible and excluded counts with the stored arrays and checks that each file has a digest reference. It requires the locked squadron.discovery.inventory skill. It cannot inspect whether the underlying files subsequently changed. Refresh discovery before deciding from a snapshot. Conformance runs the second operator by default when present. Its result remains OBSERVED until independently evaluated.

## Create and inspect a local package

```sh
squadron plugins scaffold --type documentation.lookup --id workshop.coverage --dry-run
squadron plugins scaffold --type documentation.lookup --id workshop.coverage --execute
src=.squadron/plugins/local/workshop.coverage
squadron plugins validate --source "$src"
squadron plugins plan-install --source "$src"
squadron plugins install --source "$src" --execute
squadron plugins list
```

Scaffolding uses an original content-pinned [template](../../templates/plugin/plugin.yaml), private staging, digest verification and collision checks under the journal lease. It generates no application tests. No build, postinstall script, hooks or registry network access are needed. The newly created package remains quarantined. Its documentation.coverage operator counts the last documentation lock statuses. Current source validity requires a separate consultation.

### Package contract

Use exactly four regular UTF-8 files named plugin.yaml, operators.yaml, README.md and CHANGELOG.md. The total scope is 64 directories across all roots. The per-file limit is 65,536 bytes. No symlinks, hard-linked files, extra executable assets or archives are accepted. A restricted license identifier is metadata only. The [Community License](../../LICENSE.md) governs Squadron itself. Resolve third-party notices and distribution rights separately before preparing a release.

The [manifest schema](../../schemas/plugin.schema.json) binds namespace, owner, source class, version ranges, platform, empty privileges, bounded configuration, timeout, lifecycle and contribution contracts. Use the first segment of the ID as owner. Use canonical semantic releases. Stamp operatorHash with SHA-256 of the exact operators.yaml bytes. Copy the extension declarations into the manifest in matching order. Validate both before review. Package identity uses SHA-256 of UTF-8 JSON over ordered filename and SHA-256 pairs in the order CHANGELOG.md, README.md, operators.yaml, plugin.yaml. Preserve exact bytes including line endings.

The [TypeScript SDK](../../src/plugins/sdk.ts) is exported under the package subpath ./plugin-sdk. Example usage from trusted author tooling follows.

```ts
import { definePlugin, describeOperator } from "@vectorplane/squadron/plugin-sdk"

export function reviewPackage(parsedManifest: unknown) {
  const manifest = definePlugin(parsedManifest)
  const capability = describeOperator("documentation.coverage", "workshop.coverage")
  return { name: manifest.metadata.id, capability }
}
```

Use the safe Squadron CLI to parse package YAML. The SDK validates an already parsed object. The SDK contract includes a typed context, checkpoint, operator input and response mappings, and a bounded local event window. Describing an operator does not install or authorize a package.

### Trust and promotion

The runtime reads bundled metadata from plugins/official in the reviewed CLI package and inspects only .squadron/plugins/local, private and community plus their corresponding store roots in the product. It never walks a home directory. Rescan with plugins discover after changes. A folder, unsigned manifest, repository rule, or local installation cannot grant power. Exact trusted pins belong to the separately reviewed runtime distribution, outside the adopted project. The CLI and its installation directory must themselves be trusted. Keep them outside untrusted repositories.

An authorized distribution maintainer reviews all four assets, namespace and license obligations, dependency closure and restrictions. If accepted, the maintainer includes the exact digest, version, namespace owner, source class and license in config/plugins/trust.yaml in a newly reviewed distribution. Do not copy an unknown manifest into that file or modify the active runtime in place. No core changes are needed to compose existing operators. New operators require separate implementation and security review. Any changed byte invalidates the pin. Exact duplicate packages in one origin deduplicate. One identity with divergent contents blocks resolution. An untrusted collision may therefore deny availability. Resolve it by inspecting both sources, preserving the installed state and isolating the conflicting package.

The local install and import operations copy only eligible metadata packages into a content-addressed store. The store is checked on use. Filesystem immutability is not guaranteed. Transfer reviewed private packages using plugins export --id ID --execute, then manually place the resulting directory under the matching authorized source root in the destination. Use plugins import --source PATH --execute to quarantine that copy. Reserved official packages ship with the runtime. Private offline export does not permit publication. No remote installation, signature service or marketplace is enabled. A future catalog would require signed release evidence, namespace governance, permission disclosures, reporting and revocation controls before distribution.

### Capability matrix

| Extension point | SDK 1 runtime |
| --- | --- |
| discovery.code-analysis | inventory.summary returns recorded eligible, parsed and excluded counts |
| skills.validator | inventory.consistency validates count and digest reference structure |
| documentation.lookup | documentation.coverage reports recorded aggregate counts only |
| runtime.provider, agent.evaluation, tools.invoke | Reserved. Existing native adapters retain ownership |
| knowledge.retrieve, foundry.blueprint, workflow.quality | Reserved. No arbitrary knowledge, generation or scheduler writes |
| harness.evidence, security.supply-chain, git.integration | Reserved. No gate promotion or Git mutation |
| infrastructure.plan, observability.report, portal.view | Reserved. No deployment, external telemetry or client scripts |

Reserved names are rejected at runtime. Each supported contract accepts an empty JSON-compatible mapping, runs synchronously with one project writer and at most 20,000 records, and has a bounded output. File inputs must be safe relative YAML paths passed by the operator. Unknown argument fields fail closed. The package's operator timeout is a cooperative deadline checked around the bounded computation. Metadata resolution uses separate size and count limits. These controls do not provide OS sandboxing for hostile code. No untrusted executable plugin runs.

## Recovery and lifecycle

A logical active binding survives CLI exit. Each invocation uses an ephemeral instance. Status and capabilities recheck eligibility and readiness. There is no persistent background plugin process. Locks pin exact transitive versions, digests, policy, configuration, runtime, SDK and skill digest. The resolver refuses ambiguous dependency ranges and cycles, reports absent optional peers and rejects incompatible requirements. An unapproved candidate remains inactive. The same journal protects the operator start, observed output, transitions and final checkpoint.

If the process stops, preserve the project and all staging data. Wait for the 30-second lease to expire. Validate the runbook, reconcile interrupted projections and check the prior receipt. Resume an interrupted read with the same --run-id, mission, task and input scope only after checking source and locks. A completed receipt returns its recorded output without executing a second read. A pending read can resume for up to three total attempts. Failed reads and ambiguous package writes require manual review. Inspect pending staging records and compare the expected digest with the resulting destination before retrying. No automatic destructive rollback occurs.

Each invocation records three scoped topics. Synchronous host-side delivery suppresses duplicate IDs and limits observers to four, burst queue to eight, distinct IDs to 32 and causation depth to two. Failed listeners increment a counter. No durable broker, arbitrary subscriptions, automatic delivery retries or exactly-once claim.

Use plugins lock --id ID --execute to record a reviewed closure, and plugins verify --id ID to check an active binding. The plan-update, update and rollback commands return comparison plans only. Use --version to select a candidate. Keep the old version, finish pinned work, deactivate it and activate the reviewed replacement explicitly. No native hot replacement or cross-version state migration is available. Activation failure leaves prior records intact. The old package can be reactivated only if still approved and compatible. Revocation with plugins revoke --id ID --version VERSION --execute suspends matching active dependents, persists a version deny and preserves receipts. A later discovery cannot undo revocation. Deactivation preserves package data. Missing packages require reconciliation before any affected work. Keep project backups and matching reviewed runtime packages separately from exported event history.

## Reference scope

[Node 24 filesystem](https://nodejs.org/docs/latest-v24.x/api/fs.html), [Ajv validation](https://ajv.js.org/guide/getting-started.html) and [node-semver](https://github.com/npm/node-semver) informed the implementation. The runtime uses the repository lockfile and private consultation evidence. Runtime policy, tool availability and independent qualification remain separate checks.
