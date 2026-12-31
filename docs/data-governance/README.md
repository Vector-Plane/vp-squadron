# Project data, retention and recovery

## Scope and trust

Use these commands from an authorized parent directory on a single-user Linux machine. Each project owns its event journal and reviewed YAML projections. The private per-user Squadron data directory stores `backups/ID.yaml`, `backups/ID.sealed` and `exports/ID.yaml` separately from the projects. Keep both under the same trusted operator. Use IDs of 1–48 lowercase letters, digits or hyphens, starting with a letter or digit. A fresh ID creates a fresh file. Existing files and projects are preserved.

The CLI checks the project policy, including scoped denies, and current profile. Bulk operations require the applicable data action, all contributing read capabilities and `handoff.export`. Source snapshots require `backup.restore` too. The data directory and its children must be private to the current OS user. Only regular, single-link files are accepted. Snapshot content is limited to 64 MiB and an export to 16,000,000 bytes. Each directory has a preflight budget of 128 files and 128 MiB. Concurrent projects can race this check. There is no outbound transfer. Do not place the directory under a project, a shared writable parent or a synchronized folder.

Permissions provide local access control. Exports, handoffs and ordinary backups are plaintext. [Encrypted backups](#encrypted-backups) seal the snapshot content only. Protect the host and media independently. Never store credentials, transcripts, identifying data or restricted material in the journal. Parsing and pattern filters have limits. A backup containing RESTRICTED journal records is refused, even with encryption, because a restore writes plaintext. Source code, external artifact bytes, package binaries, the control pairing key, native sessions, setup, workspace registrations and live leases are outside the snapshot. Back up approved source and external artifacts separately.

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

[Data policy schema](../../schemas/data-policy.schema.json) also supports knowledge and the quoted wildcard `"*"` for holds. A hold keeps due records out of the ordinary review queue. The CLI reports counts including `retainedByHold` and performs no deletion. Review the recorded dependencies, retention holds and remaining copies separately before any externally managed archive or cleanup. There is no scheduled job, remote key service, secure erase or multi-tenant isolation. Setting `requireEncryption` to true refuses plaintext `backup create`, `export`, `import` and handoffs. `backup create --encrypt`, verification and reports stay available. The journal, runbook and restored copies remain plaintext.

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

Set `SNAPSHOT_SHA256` from the trusted creation receipt. Never rely on a digest supplied alongside an untrusted download. The [bundle schema](../../schemas/data-lifecycle.schema.json) fixes the format and permitted policy sections. Snapshot creation takes the project lease, checks projection consistency, records the event sequence and head, embeds the pre-receipt journal and known governance, skills, documentation, Foundry and data policies, and pins the distribution metadata, schemas and catalogs. The event history includes the recorded locks, source revisions, artifact hashes and checkpoints. Verification checks the creation receipt, source history prefix, effective policy, schema, ownership, canonical encoding, digest chain and trace references. A different release or changed effective profile can require a reviewed migration.

Recovery requires an empty disposable destination and independently trusted digest. It replays data, preserves project identity and checks the reconstructed projections. It appends a decision and recovery receipt after the captured head. `replayMs` measures validation and reconstruction through the post-replay check. It excludes manual reconciliation, receipt projection and application recovery. `eventsSinceSnapshot` in verification includes the creation receipt. Two copies can carry the same project identity. Keep one authoritative writer and avoid registering both.

An empty destination cannot independently observe source-side revocations after capture. Reconcile current policy, holds, revocations, locks, pending effects, workspace revision and artifact bytes before enabling work. Application files and referenced external evidence can still be missing. No activation, automatic resume or approval is implied by recovery. The restored copy stays in [import custody](#import-custody) until it is released. A crash can leave a partial file or partially initialized directory. Preserve the interrupted output for inspection. Retry only into a new empty target or fresh ID after reconciling the prior receipt.

## Encrypted backups

```sh
mkdir -m 700 ~/recovery-key
squadron backup key create --output ~/recovery-key/squadron.pem
squadron backup key create --output ~/recovery-key/squadron.pem --execute
squadron backup create --target app --id before-change --encrypt --execute
squadron backup verify --target app --id before-change
squadron backup verify --target app --id before-change --identity ~/recovery-key/squadron.pem
squadron backup restore --target recovered --id before-change --identity ~/recovery-key/squadron.pem --digest "$SNAPSHOT_SHA256" --execute
```

`backup key create` writes a new X25519 private key to a file outside every project and Squadron directory, then records the public half in `recovery-recipient.json` in the private configuration directory. Creating a backup needs only the public half. **If every copy of the private key is lost, the encrypted backups cannot be recovered.** Anyone who obtains the private key can open every backup sealed for it, including old ones. There is no key rotation yet, and an existing recipient is never replaced.

The key is always given as a file path. The file must be a regular file owned by you, with mode 0600 and no links. A drive whose file system cannot store these permissions needs a private copy on another disk while you use the key. The command never prints the key. An error can name the unused file that a failed creation left behind.

Create the key on a local disk, in a directory only you can open. FAT and exFAT drives cannot store owner-only permissions, so creation there fails and leaves an unused file to delete. Then copy the key:

1. Store the whole PEM file in a password manager, as an attachment or a multi-line note. A single-line field can break it.
2. Copy it to an offline drive that you keep elsewhere.
3. Bring each copy back as a 0600 file and run `backup verify --identity` with it. Continue only when both report `VERIFIED`.
4. Delete the original file and every copy brought back in step 3 from the machine. Deletion does not guarantee physical removal on an SSD, so prefer an encrypted disk.

Keep the `.sealed` file, its `digest` and the `recipient` fingerprint outside the machine too. Restore needs the digest from the receipt, and the receipt is lost with the machine.

`sameDevice: true` means that the key file shares a file system with the backups. `false` does not prove a separate physical disk, because partitions of one disk also differ. Temporary memory such as `/dev/shm` differs too, and it is erased at restart.

If the key is lost before the first encrypted backup, nothing is lost. Move `recovery-recipient.json` out of the configuration directory and create a new key. If encrypted backups already exist, keep that file and every backup until you are sure that no copy of the key remains. A new key cannot open them.

Each `.sealed` file holds one header line, the encrypted snapshot and a 16-byte authentication tag. A new ephemeral X25519 key pair, HKDF-SHA256 and AES-256-GCM protect each file. The header is readable without the key and shows the ID, creation time and recipient fingerprint. The file size is visible too. Any change to the header, content or tag is refused when the file is opened.

| Situation | Result |
| --- | --- |
| Verify without `--identity` | `CONTENT_NOT_OPENED` with exit code 2. Only the file digest and header were compared with the receipt. |
| Verify or restore with a different key | Refused before any write. |
| Both `ID.yaml` and `ID.sealed` exist | Refused. Review both files. |
| A crash between the file and its receipt | The file stays without a receipt and its ID is not reused. Create a new backup. |

Encryption keeps the content private. It does not prove who wrote the file, because anyone with the public key can seal another one. Restore therefore still requires the digest from the trusted receipt. The recipient file is not authenticated either. Compare the `recipient` fingerprint in a creation receipt with the one reported when you created the key. Encryption does not protect the running journal, process memory, swap or a restored copy. A backup on the same disk does not survive the loss of that disk.

The algorithm calls follow the [Node 24 crypto reference](https://nodejs.org/docs/latest-v24.x/api/crypto.html), consulted on 2026-12-29. The format has had no external cryptographic review.

## Restore drill

```sh
squadron backup drill --target app --id before-change
squadron backup drill --target app --id before-change --identity ~/recovery-key/squadron.pem --execute
```

Ordinary backups need no `--identity`. The drill takes the digest from the project's own creation receipt. It restores the backup into a new owner-only directory under `drills/` in the Squadron data directory, where the copy stays in [import custody](#import-custody). It confirms that the copy refuses a writer, that its sequence, head and projections match, and that `recovery inspect` accepts it. That observer reads databases of up to 64 MiB. For a larger one the result says `SKIPPED_OVER_64_MIB` and the other checks still apply. The drill then removes only the directory it created and records the result in `data/drills/`. It never releases the copy.

`PASSED` applies to that file, key, profile and build on that date. `FAILED` names the step (`file`, `key`, `open`, `restore`, `check`, `cleanup` or `record`) and exits 2. A `record` failure means that the result is not in the journal. `exposure` is the number of events, and the time, between the snapshot and the journal head when the drill started. It includes the creation receipt and earlier drills. `restoreMs` covers opening and restoring the backup, and `checkMs` covers the checks. Neither includes fetching the key, source files, external artifacts, human review or the custody release.

The drill needs free space for five times the backup size plus 16 MiB. The temporary copy is plaintext, like the journal. Removal is an ordinary deletion. It takes the database first and the custody marker last, so an interrupted removal leaves nothing that accepts a write.

If a drill is interrupted or its cleanup fails, the copy stays under `drills/`. The result or the next drill lists its path under `leftovers` and leaves it alone, because it may belong to a drill that is still running. Do not run commands inside it. After you confirm that no drill is running, you can delete that directory.

A backup restores the project policy it was created with. `policyDiffers` tells whether that policy differs from the current one, and `changedPolicies` names the sections (`governance`, `skills`, `documentation`, `foundry` or `data`). A difference does not fail the drill. Review it before a real recovery. The value is `UNKNOWN` in a preview of an encrypted backup without `--identity`, when the drill fails before the comparison, or when the project has an unrecognized policy file. A preview that can open the backup reads and verifies it. Repeat the drill after a change to the release or active profile, because a backup restores only with matching ones.

## Import custody

A copy cannot know about effects, revocations or reservations recorded at the source after it was made. `backup restore`, `runbook restore` and `handoff import` therefore place the destination in quarantine. The importer writes `.squadron/import-custody.json` and flushes it to disk before it creates a database, pin, extension or event. The marker binds the import ID, the destination path and directory, and the source sequence and head. An import interrupted at any later point stays quarantined.

Before that, an import compares the metadata of every event with what Squadron writes, because the digest chain covers only the content of an event. `Changed event events/000000062.yaml at metadata.classification` names the event and the field that differ, and nothing is written. Compare that event with another copy of the history. `backup create` and `backup verify` make the same comparison. The time of an event is not covered. A project that already imported such an event still opens, but it cannot be backed up, and its earlier backups are refused. Correct the field in a copy of the project without `.squadron`, then run `runbook restore` there.

| State | Behavior |
| --- | --- |
| No marker | Ordinary project. Projects that existed before this control, fresh `init` projects and released copies are unaffected. |
| Quarantined | Status, validation, listings, `doctor` and `recovery inspect` work. Journal writes, missions, plugins, Live, the Workbench and the supervisor are refused. `doctor`, `recovery inspect` and `workspace add` report `custody`. `recovery watch` reports `IMPORT_QUARANTINED` and exits 2. |
| Unreadable marker, or one bound to another directory | Refused as above, and it cannot be released. `recovery watch` reports `IMPORT_CUSTODY_UNREADABLE`. Import again into a new empty target. |

```sh
squadron recovery release --target recovered
squadron recovery release --target recovered --execute
```

The preview lists pending commands and attempts, agent calls with an open cost, unfinished missions, approvals and active plugins, and prints the `confirm` digest. `--execute` shows the same list and asks for [a new code that you type](../governance/README.md#decisions-with-a-typed-code). `--confirm` is optional and has to match. The digest covers the marker, journal head, effective policy and that list, so any change requires a fresh preview. `warnings` reports a backup restore that stopped before its final checks and receipt. Prefer a new restore in that case. If an interrupted SQLite transaction is present, the preview rolls it back in order to read. Stop the source writer and compare its later records before confirming. The command cannot see the source and reports `sourceAfterCopy: UNKNOWN`.

A release is refused with `UNKNOWN_EFFECT` when an outcome cannot be classified from the copy, for example a reserved commit grant or an approval or agent run status this build does not know. Settle it at the source and import a later copy. Pending effects with a known local meaning, including an unfinished plugin scaffold or package copy, do not block the release. An agent call with an open cost shows `AGENT_CALLS_BLOCKED_UNTIL_SETTLE`. After the release, new agent calls stay blocked until you check its cost at the source and declare it with `agents settle`. A task that an editor chat still had shows `CHAT_COPY_AT_SOURCE`. End it with `agents release`. A mission with an unresolved command still refuses to run afterwards, and `recovery watch` shows `SETTLE_IMPORTED_RECEIPT` as its next step. No local service closes a receipt from the source, because its result there is unknown. List them with `recovery settle`, check each request at the source, preview one with `recovery settle --id RECEIPT` and repeat with `--execute`, which also asks for a new code. The optional `--confirm` digest covers the receipt and effective policy. The receipt becomes `CANCELLED` and keeps its previous status, the policy decision and `sourceOutcome: UNKNOWN`. The mission is not resumed. The release does not deactivate plugins or resume missions.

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
