# Local workspace federation

A workspace groups adopted projects for a single local operator. Each project retains its own governance, knowledge, approvals, skill locks and event journal. A private user journal records references, focus, contract links and progress through **read-only inspections**. Cross-repository writes, shared credentials and remote scheduling are unavailable. Request changes separately inside each project.

## Register two projects

Run from the authorized parent of two already adopted directories. Use `squadron init --target DIR --dry-run` and review adoption separately for a new target. On a fresh checkout restore reviewed project history before registering. Each example uses a non-sensitive alias in the default `local` workspace. Pass `--workspace team` consistently to create a different group.

```sh
squadron workspace add --target "Local service" --id api --dry-run
squadron workspace add --target "Local service" --id api --execute
squadron workspace add --target web --id web --execute
squadron workspace list
squadron workspace select --id web --execute
squadron workspace inspect --id api
squadron workspace graph
```

Selection pins a preferred project in the private registry. The current project follows the working directory and stops at nested Git and Squadron boundaries. Always pass the intended target to project operations. Listing checks directory identity only. Inspection checks root device and inode, manifest identity, journal genesis and event integrity. It applies each member's workspace, inventory, mission and harness read policies. An explicit denial blocks that aggregate. Project counts, revision, monorepo classification, budget attempts, harness mapping and evidence come from recorded snapshots. Run authorized discovery inside each project to refresh source observations. The coordinator never scans other source trees for inferred contracts.

## Link and inspect dependencies

A candidate match means the two projects have a recorded Contract with the same ID, name, version and ordered operation list. It gives no proof of deployed compatibility. After reviewing the direction, create a local file named `link.yaml` with the two aliases and the shared Contract ID.

```yaml
provider: api
consumer: web
contract: shared
```

```sh
squadron workspace link --file link.yaml --dry-run
squadron workspace link --file link.yaml --execute
squadron workspace impact --id api
squadron workspace plan --mission inspect --dry-run
squadron workspace plan --mission inspect --execute
squadron workspace run --mission inspect --step --execute
squadron workspace resume --mission inspect --execute
```

The DAG rejects cycles. Impact follows documented links downstream and leaves unrelated or external dependencies unknown. The coordination plan pins member identities, registration paths, contract hashes, journal heads and effective policy digests. Inspections run serially. Each receipt is checkpointed under a fenced writer lease. The next process can revalidate inputs, skip completed receipts and continue. Repeated reads during validation are safe. No distributed transaction spans repositories. A changed pin requires fresh review and a new mission ID. A stale link blocks planning and export. Re-register a member and relink reviewed contracts to replace stale edges.

## Portable references and disconnection

```sh
squadron workspace export --execute > portfolio.json
squadron workspace import --file portfolio.json --dry-run
squadron workspace import --file portfolio.json --execute
squadron workspace reconcile
squadron workspace remove --id web --dry-run
```

Use a new private destination file for redirection. Export also checks each project's handoff policy. Treat aliases, project IDs, topology and hashes as private metadata. The [versioned schema](../../schemas/workspace.schema.json) excludes local paths, source, credentials, grants and executable content from descriptors. The SHA-256 digest covers the serialized group and detects corruption. It does not authenticate a sender. Preserve key order and review provenance before importing. The file must be a single YAML or JSON filename inside the target directory, at most 256 KiB. Import merges matching references, rejects conflicts and leaves new entries unbound. Rebind each alias with an explicit add targeting the same adopted identity. Removal with `--execute` disconnects only the selected alias and its links. Prior journal history and project files remain.

## Recovery and limits

The private data directory holds `federation/.squadron/state.sqlite` and a sequence-linked YAML projection in `federation/runbook/`. Keep this directory private and outside all registered roots. The projection contains absolute paths. Protect it with the account's storage controls. Use `workspace reconcile --execute` to repair interrupted projections from the private journal. If a root moves, review the old identity, unregister it and rebind explicitly. Restore a missing registry from a trusted private backup or import a reviewed descriptor in a fresh user data directory. A descriptor alone cannot recover prior checkpoints.

Local limits are 32 workspaces, 32 members per group, 64 bound roots, 128 directed links per group and 64 MiB per journal read. Symlinked roots, overlapping roots, duplicate identities and active SQLite sidecar files are rejected. Allow project writers to finish before retrying. This assumes a trusted OS account and private storage. Independent tenants, hostile concurrent filesystem swaps, encrypted backups and distributed failover require separate controls.

The implementation consults the scoped Node 24.22.2 local DatabaseSync signature for task `dx-federation` and the [Node SQLite API](https://nodejs.org/api/sqlite.html) for read-only connection semantics. Project journals are opened read-only with query-only mode and trusted schema disabled.
