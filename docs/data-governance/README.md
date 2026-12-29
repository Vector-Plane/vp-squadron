# Project data, retention and recovery

## Scope and trust

Use these commands from an authorized parent directory on a single-user Linux machine. Each project owns its event journal and reviewed YAML projections. The private per-user Squadron data directory stores `backups/ID.yaml` and `exports/ID.yaml` separately from the projects. Keep both under the same trusted operator. Use IDs of 1–48 lowercase letters, digits or hyphens, starting with a letter or digit. A fresh ID creates a fresh file. Existing files and projects are preserved.

The CLI checks the project policy, including scoped denies, and current profile. Bulk operations require the applicable data action, all contributing read capabilities and `handoff.export`. Source snapshots require `backup.restore` too. The data directory and its children must be private to the current OS user. Only regular, single-link files are accepted. Bundle size is limited to 16,000,000 bytes. Each directory has a preflight budget of 128 files and 128 MiB. Concurrent projects can race this check. There is no outbound transfer. Do not place the directory under a project, a shared writable parent or a synchronized folder.

Permissions provide local access control. The format is plaintext. Protect the host and media independently. Never store credentials, transcripts, identifying data or restricted material in the journal. Parsing and pattern filters have limits. The adapter refuses a backup containing RESTRICTED journal records. Source code, external artifact bytes, package binaries, the control pairing key, native sessions, setup, workspace registrations and live leases are outside the snapshot. Back up approved source and external artifacts separately.

## Inventory and retention

```sh
squadron data inventory --target app
squadron data retention --target app --execute
```

The inventory counts event versions by purpose and classification, including historical versions. Backup and transfer counts refer to receipts. Run verification to check whether a specific file is present and intact. Without `--execute`, these views are previews. Execution records private Operation entries and policy decisions in the project journal.

The user profile sets the review interval. A project can shorten it per class and place classes on hold. For example, a reviewed `app/.squadron/policies/data.yaml` may contain the following settings.

```yaml
version: 1
windows:
  snapshots: 14
  exports: 7
  sessions: 21
holds: [audit, evidence]
requireEncryption: false
```

[Data policy schema](../../schemas/data-policy.schema.json) also supports knowledge and the quoted wildcard `"*"` for holds. A hold keeps due records out of the ordinary review queue. The CLI reports counts including `retainedByHold` and performs no deletion. Review the recorded dependencies, retention holds and remaining copies separately before any externally managed archive or cleanup. There is no scheduled job, remote key service, secure erase or multi-tenant isolation. Setting `requireEncryption` to true blocks bundle operations and report persistence until an approved encrypted adapter is available.

## Snapshot drill

Start with an adopted project. Pause running missions and sessions, then drain active plugin bindings. Unrecognized project config or policy files need separate review. Review the journal and destination. Keep the SHA-256 from creation in an independent trusted record. The digest binds the exact bytes and has no publisher signature.

```sh
squadron backup create --target app --id before-change --dry-run
squadron backup create --target app --id before-change --execute
squadron backup verify --target app --id before-change
mkdir recovered
squadron backup restore --target recovered --id before-change --dry-run
squadron backup restore --target recovered --id before-change --execute --digest "$SNAPSHOT_SHA256"
squadron runbook validate --target recovered
squadron recovery release --target recovered
```

A snapshot holds up to 64 MiB of compact JSON, a YAML subset, in the usual `.yaml` file. Snapshots written as YAML by earlier builds of the same release remain readable. The snapshot directory stops accepting files above 128 MiB in total. Handoffs use the same encoding and 64 MiB limit, and YAML handoffs from earlier builds remain readable up to 16,000,000 bytes. Transfer the file unedited, because a reformatted one is refused. Exports keep their 16,000,000-byte limit.

Set `SNAPSHOT_SHA256` from the trusted creation receipt. Never rely on a digest supplied alongside an untrusted download. The [bundle schema](../../schemas/data-lifecycle.schema.json) fixes the format and permitted policy sections. Snapshot creation takes the project lease, checks projection consistency, records the event sequence and head, embeds the pre-receipt journal and known governance, skills, documentation, Foundry and data policies, and pins the distribution metadata, schemas and catalogs. The event history includes the recorded locks, source revisions, artifact hashes and checkpoints. Verification checks the creation receipt, source history prefix, effective policy, schema, ownership, canonical YAML, digest chain and trace references. A different release or changed effective profile can require a reviewed migration.

Recovery requires an empty disposable destination and independently trusted digest. It replays data, preserves project identity and checks the reconstructed projections. It appends a decision and recovery receipt after the captured head. `replayMs` measures validation and reconstruction through the post-replay check. It excludes manual reconciliation, receipt projection and application recovery. `eventsSinceSnapshot` in verification includes the creation receipt. Two copies can carry the same project identity. Keep one authoritative writer and avoid registering both.

An empty destination cannot independently observe source-side revocations after capture. Reconcile current policy, holds, revocations, locks, pending effects, workspace revision and artifact bytes before enabling work. Application files and referenced external evidence can still be missing. No activation, automatic resume or approval is implied by recovery. The restored copy stays in [import custody](#import-custody) until it is released. A crash can leave a partial file or partially initialized directory. Preserve the interrupted output for inspection. Retry only into a new empty target or fresh ID after reconciling the prior receipt.

## Import custody

A copy cannot know about effects, revocations or reservations recorded at the source after it was made. `backup restore`, `runbook restore` and `handoff import` therefore place the destination in quarantine. The importer writes `.squadron/import-custody.json` and flushes it to disk before it creates a database, pin, extension or event. The marker binds the import ID, the destination path and directory, and the source sequence and head. An import interrupted at any later point stays quarantined.

| State | Behavior |
| --- | --- |
| No marker | Ordinary project. Projects that existed before this control, fresh `init` projects and released copies are unaffected. |
| Quarantined | Status, validation, listings, `doctor` and `recovery inspect` work. Journal writes, missions, plugins, Live, the Control Center and the supervisor are refused. `doctor`, `recovery inspect` and `workspace add` report `custody`. `recovery watch` reports `IMPORT_QUARANTINED` and exits 2. |
| Unreadable marker, or one bound to another directory | Refused as above, and it cannot be released. `recovery watch` reports `IMPORT_CUSTODY_UNREADABLE`. Import again into a new empty target. |

```sh
squadron recovery release --target recovered
squadron recovery release --target recovered --execute --confirm "$CONFIRM"
```

The preview lists pending commands and attempts, unfinished missions, approvals and active plugins, and prints the `confirm` digest. The digest covers the marker, journal head, effective policy and that list, so any change requires a fresh preview. `warnings` reports a backup restore that stopped before its final checks and receipt. Prefer a new restore in that case. If an interrupted SQLite transaction is present, the preview rolls it back in order to read. Stop the source writer and compare its later records before confirming. The command cannot see the source and reports `sourceAfterCopy: UNKNOWN`.

A release is refused with `UNKNOWN_EFFECT` when an outcome cannot be classified from the copy, for example a reserved commit grant or an approval status this build does not know. Settle it at the source and import a later copy. Pending effects with a known local meaning, including an unfinished plugin scaffold or package copy, do not block the release. A mission with an unresolved command still refuses to run afterwards. The release does not deactivate plugins or resume missions.

A release is refused with `WRITER_FENCE_UNUSABLE` when the history records a fence that is not a safe integer or leaves no room for later writers.

Execution moves the writer fence above every fence recorded in the imported history, commits a `CUSTODY_RELEASED` receipt and then removes the marker. If it stops between those two steps, the copy stays quarantined. Preview and confirm again to finish. Later fences used at the source are unknown, so the fence does not exclude a source writer that is still running.

An interrupted `runbook restore` can be repeated in place while no event has been imported and the runbook is unchanged. If the runbook changed since that attempt, before or after its events were imported, restore it in a new checkout and preserve the interrupted copy. A restore that finds a database created by another import removes only its own marker and stops. Repeat an interrupted backup or handoff import in a new empty target. Imports need a file system that supports hard links. Move or copy the project only after its release.

The marker prevents accidental execution. It is not authenticated. Anyone who can write to the private `.squadron` directory can delete it, and a copy without the marker behaves as an ordinary project. Earlier Squadron builds ignore it.

## Scoped transfer

```sh
squadron export --target app --id docs-review --scope public --execute
squadron import --target recipient --id docs-review --dry-run
squadron import --target recipient --id docs-review --digest "$TRANSFER_SHA256" --execute
```

Set `TRANSFER_SHA256` from the trusted export receipt. Both projects must already be adopted. The default `summary` selection contains the count of allowlisted public pages. The `public` selection also contains page IDs, versions, titles and summaries. The renderer validates explicit PUBLIC copies and their allowlist. Review the text before export. No source path, registry, script, approval, private graph or policy is transferred. Import validates the projection again, records a PRIVATE selection for review and never registers public pages. An identical repeat is unchanged. A different digest under the same ID is a conflict.

### Verification context

The implementation uses the existing Journal replay and lease rules. The offline `dx-lifecycle` documentation query for Node 24.22.2 found the local `DatabaseSync` signature on 2026-12-27. This checks local symbol availability only. The [Node SQLite reference](https://nodejs.org/api/sqlite.html) and [file system reference](https://nodejs.org/docs/latest-v24.x/api/fs.html) describe the underlying APIs. The module observations apply to disposable Linux x64 projects and the tested build. Cross-platform permissions, hostile same-user races, distributed storage and signed artifacts remain unverified.

### Observed module behavior

On 2026-12-27, direct TypeScript module builds ran on Node 24.22.2 under Linux x64. These are local observations pending independent acceptance. HTTP and native model recovery are outside this drill.

| Scope | Observation |
| --- | --- |
| DX-13 | An audit hold and seven-day window appeared in the retention report. A RESTRICTED entry blocked snapshot creation. An explicit scoped handoff denial left no file. |
| DX-14 | A 43,970-byte owner-only snapshot replayed all 26 captured events in 818 ms. The restored journal reached sequence 28 with the new decision and receipt. Byte changes, symlinks, nonempty targets, wrong project and missing or mismatched pins were rejected. |
| DX-14 profile | A bound offline profile recovered 21 events in 855 ms. Changing its attempt ceiling blocked recovery before destination writes. The preview left the source database hash unchanged. |
| DX-15 | An allowlisted page summary reached another project as a private record. A private marker was absent. Duplicate import returned UNCHANGED. Added script fields and HTML in summaries were refused. |
