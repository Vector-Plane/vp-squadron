# Recovery and maintenance

## Inspect a stopped project

Use a trusted local Linux filesystem and the owner account. From the adopted project root, run the diagnostic with the supported Node 24 runtime. If the normal CLI cannot load, use the second command with the absolute path to a trusted matching build.

```sh
squadron recovery inspect --offline --json
node /path/to/vp-squadron/dist/recovery/inspect.js --offline --json
```

The standalone entry point uses only Node built-ins. It opens the existing local SQLite database read-only. It does not start the scheduler, load plugins, contact providers, stop a writer or grant permission. It requires a private owner directory and database, a quiet rollback journal and a local v3 index. Use a trusted build outside the affected workspace if its code is suspect.

| Result | Next step |
| --- | --- |
| `OBSERVED` (exit 0) | Review the current authority, workspace and original receipts. The check covers the local table layout, SQLite quick check, event chain, checkpoint ancestry and index sequence and head. Full policy, checkpoint content, projection files, process liveness and provenance still require independent inspection. |
| `STORE_NOT_QUIESCENT`, `WRITER_UNRESOLVED` or `STORE_CHANGED` | Check the actual owner, stop intent and pending work. Recheck after an authorized drain. Never delete a sidecar or infer permission from lease expiry. |
| `PROJECTION_UNVERIFIED` or `JOURNAL_UNVERIFIED` | Preserve the original files. Compare a trusted copy in isolation and check versions, custody and size limits before diagnosing corruption. |
| Other `BLOCKED` results (exit 2) | Check arguments, runtime, permissions and free space. Missing output, a timeout or an error leaves recovery unverified. |

Inspection refuses stores above 64 MiB, more than 16,384 events or individual event bodies above 16,000,000 bytes. The five-second elapsed budget is cooperative. Synchronous filesystem or SQLite calls can take longer. The check assumes no hostile concurrent local writer. It cannot authorize restart or restore.

## Recovery procedure

Stop additional writers and capture a restricted copy of the runbook, source revision, uncommitted changes, protocol and observations. Use an approved consistent backup process for the owner database. Never restore over changes you have not reconciled. The operational objective is to retain committed records and resume within a minute for the tiny local example. There is no production SLA.

1. Inspect mission status and checkpoint list with the same --mission ID. Confirm the journal head, source fingerprint, pending work, attempts and external effects. After a hard stop verify process ownership and reconcile the lease before considering a retry.
2. Run runbook validate. For missing projections or a prior materialized revision, use runbook reconcile and validate again. A conflict, stale checkpoint or invalid chain must stop processing. Preserve both versions. Compare against an independent backup and recover into a fresh directory. Never remove an event to make replay work.
3. Keep dispatch disabled. Only with owner approval, use `runbook restore --execute` in an isolated fresh checkout with an intact portable history and no database. Reconcile later effects, reservations and current revocations from independent records before any cutover. Automatic quarantine of restored projects is unverified. For a manual move export a handoff, transfer the reviewed YAML through an approved channel, then import in a fresh copy of the same source. Verify hashes and keep referenced HTTP artifacts separately. Handoffs are limited to 64 MiB. Transfer the file unedited. The journal can outgrow a single handoff.
4. Run mission resume only for unfinished repeatable actions. Known completed tasks retain their attempt IDs. Resolve drift by reviewing changes, refreshing discovery and planning a new mission identifier. An exhausted loop remains escalated. Stop if the effect of any external operation is unknown.
5. Recheck quality and record the result. Rebuild public artifacts only from approved summaries.

## Check a mission before resuming

From the authorized project directory, replace `demo` with the mission ID.

```sh
squadron mission status --mission demo --offline --json
squadron checkpoint list --mission demo --offline --json
squadron session list --mission demo --offline --json
```

The local CLI and Control Center expose a read-only `continuity` summary. Its checkpoint sequence identifies the recorded cut. The journal may have advanced since that cut. An operator can use the following checks before requesting a resume.

| Checkpoint status | Operator action |
| --- | --- |
| `MISSING` | Normal during initial planning. For interrupted work, preserve the journal and investigate the missing checkpoint. |
| `UNSUPPORTED` | Keep the historical record for inspection. Review missing version, policy or budget information before planning further work. |
| `INCONSISTENT` | Stop and compare the recorded task partition, session, wave and budget against the journal at publication. |
| `STALE` | Reconcile later changes to the mission, session, graph, policy lock and charges. |
| `CONSISTENT` | Check current permissions, source revision and outstanding receipts. The authority checks the live workspace again when admitting the command. |

After an interrupted terminal transition, a recovered queue claim remains held for review if its checkpoint is missing or inconsistent. A recorded `RUNNING` state can outlive its process. Check the current writer and actual progress. A control command may still be in flight. Inspect the original receipt before considering another action. A replay can return HTTP 200 with the original `REJECTED` outcome. A completed local run still needs evidence review. The summary cannot certify external outcomes, authorize automatic dispatch or verify an off-device backup.

Commands that open the journal for writing remember verified projection files in `.squadron/projection-seals.json`. Later checks hash an unchanged file instead of parsing it again. Changed files always get the full comparison. The seal file has the same owner-only custody as the journal and is not authenticated. Delete it to force a complete comparison. The next `runbook reconcile` rebuilds it.

Use a single controlling writer. Exports are snapshots and edited YAML cannot overwrite history. For curated updates place a new record outside runbook in a reviewed .yaml file inside the target. Use runbook append --file proposal.yaml --execute. Keep its ID and increment metadata.version for permitted updates. Changes to immutable kinds need a new ID. This release supports squadron/v3 only. For future migration retain a complete old copy and validate a separately converted history before switching.

| Symptom | Response |
| --- | --- |
| Missing node:sqlite | Select Node 24 with nvm before installing and invoking the CLI |
| Missing local database | Inspect whether the directory is new or has existing event YAML |
| Lease busy or stale sequence | Wait for an active operator or expiry, reopen and reconcile |
| Workspace drift | Inspect changed and excluded sources and review the baseline again |
| Large inventory or scan budget | Narrow the product root and review additional exclusions |
| Blocked route or verification | Inspect reasons and missing observations, use an approved independent handoff |
| Listener denied | Request local sandbox loopback permission, never expose a public binding |

See [HTTP](http.md), [portal](portal.md) and [security](../security/README.md).
