# Recovery and maintenance

Use a trusted local filesystem. Stop additional writers and capture a restricted copy of runbook, the application revision and its uncommitted changes, the matching protocol, and the sibling observations. Stop the coordinator before copying the SQLite file and its sidecars. Never restore over changes you have not reconciled. The operational objective is to retain committed records and resume within a minute for the tiny local example. There is no production SLA.

1. Inspect mission status and checkpoint list with the same --mission ID. Confirm the journal head, source fingerprint, pending work, attempts and external effects. After a hard stop allow the 30-second mission or generation lease to expire.
2. Run runbook validate. For missing projections or a prior materialized revision, use runbook reconcile and validate again. A conflict, stale checkpoint or invalid chain must stop processing. Preserve both versions. Compare against an independent backup and recover into a fresh directory. Never remove an event to make replay work.
3. On a fresh checkout with an intact portable history and no database use runbook restore --execute. For a manual move export a handoff, transfer the reviewed YAML through an approved channel, then import in a fresh copy of the same source. Verify hashes and keep referenced HTTP artifacts separately. Bundles are limited to 16 MB. The journal can outgrow a single handoff.
4. Run mission resume only for unfinished repeatable actions. Known completed tasks retain their attempt IDs. Resolve drift by reviewing changes, refreshing discovery and planning a new mission identifier. An exhausted loop remains escalated. Stop if the effect of any external operation is unknown.
5. Recheck quality and record the result. Rebuild public artifacts only from approved summaries.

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
