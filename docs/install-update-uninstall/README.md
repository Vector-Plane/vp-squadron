# Private local distribution

The managed launcher targets Linux x64 on Node 24.14 through 24.x. The measured host used Node 24.22.2 and npm 11.19.1. Keep a trusted Node 24 first on PATH. Other operating systems, native binaries, registries, remote updates and signing are outside this installer. Keep a working reviewed checkout or an independently verified previous distribution for recovery.

[Community License](../../LICENSE.md) applies to Squadron. Preserve credits, the license and third-party notices. Review bundled packages and their own terms before any redistribution. There is no automatic upload, publication, package script execution, service installation, PATH edit, global npm install or privilege escalation in the installer.

## Prepare a local build

From a reviewed source tree, record the source revision, local changes, operating system, Node and npm versions, lock hash and validation results. Use a clean checkout with no stale build output. These commands require the exact dependencies to be present in the npm cache. Obtaining missing packages requires a separately approved networked preparation step.

```sh
node --version
npm --version
sha256sum package-lock.json
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run lint
npm run build
cli="$PWD/dist/cli/index.js"
stage="$(mktemp -d)"
npm pack --offline --ignore-scripts --json --pack-destination "$stage"
cd "$stage"
artifact=vectorplane-squadron-3.0.0.tgz
sha256sum "$artifact"
```

Review the npm file list, bundled dependencies, permissions, source provenance and validation evidence. Independently approve the digest for this exact release. A hash computed from an unknown download establishes no publisher identity. The launcher will execute the package with your account's permissions. Use only reviewed code.

## Plan, approve and verify

Use a dedicated staging directory outside any repository. Set `approved` to the reviewed SHA-256 value, then inspect the JSON plan.

```sh
node "$cli" distribution verify --file "$artifact" --sha256 "$approved"
node "$cli" install --file "$artifact" --sha256 "$approved" --dry-run
```

Before proceeding, back up each affected workspace and user configuration, verify the backups, stop active work and close local services. Examine compatibility and disk space. Ensure there are no pending migrations. The installer does not drain workers, migrate user data or restart services. Update and rollback run the [preflight](#check-active-work-and-backups) below. Install and uninstall do not. The switch affects future launches.

```sh
node "$cli" install --file "$artifact" --sha256 "$approved" --execute
node "$cli" distribution inspect
bin="${XDG_DATA_HOME:-$HOME/.local/share}/squadron/distribution/bin"
"$bin/squadron" --version
"$bin/squadron" doctor --json
```

The terminal shows both releases with their whole SHA-256, the plan ID, what changes and what stays. Then it asks for [a new code](../governance/README.md#decisions-with-a-typed-code). Type it within 30 minutes, or press Enter to stop. If the installation or the package changes meanwhile, nothing is applied. Without a terminal, in CI or with `--json` the answer is `TERMINAL_REQUIRED`. `--confirm PLAN_ID` is optional. It stops the command when the plan is not the one you reviewed, and it never replaces the code. The code shows that somebody typed it in a terminal, not who did. To use `squadron` by name, opt into a session-only shell change with `export PATH="$bin:$PATH"`.

## Update, reverse and remove

With a newly reviewed local package and digest, plan an update. A different build of the same release needs its own approval. Only the previous retained release is a rollback candidate. Version downgrades through update and journal schema changes are rejected.

```sh
node "$cli" update --file "$artifact" --sha256 "$approved" --dry-run
node "$cli" rollback --dry-run
node "$cli" uninstall --dry-run
```

Choose one action. For that action only, replace `--dry-run` with `--execute` after reviewing its own plan and completing the preflight above. Inspect again and run the version and doctor checks after a switch. Check active mission and adapter compatibility before resuming work. If postflight fails, use the trusted checkout to plan rollback. A binary rollback cannot reverse a project or database migration.

Uninstall removes only the exact managed launcher. Installed trees, receipts, project files, runbooks, harnesses, backups, preferences, secrets and other tools remain. It never removes source checkouts or independent package manager installations.

## Check active work and backups

Update and rollback look for unfinished work before the code is shown and again after you type it. Name every project that uses this installation. Repeat `--project` for each one, up to 32.

```sh
node "$cli" update --file "$artifact" --sha256 "$approved" --project ~/work/one --project ~/work/two --dry-run
node "$cli" rollback --project ~/work/one --dry-run
```

A running supervisor of any project on the host blocks the change. In a named project, so does an active command, a mission in RUNNING or VERIFYING, an open agent run, an agent cost that was never declared, a task that an editor chat still has, an open command receipt of a mission, a receipt with an unknown status, a claimed or stalled queue, a quarantined import or a journal that cannot be read. The result is BLOCKED, lists each reason with its next step and changes nothing. The installer only reads. Drain the supervisor with `squadron maestro drain --offline --execute` in its project, or pause the mission, and plan again.

A supervisor in another network namespace, such as a container, is not visible to this check. Stop it yourself. `preflight.orphanedQueues` lists work left in the queue of a replaced journal. It does not block the change, because no supervisor runs it.

Projects that you do not name are not checked. The plan and the confirmation say so. Repeat the same `--project` options with `--execute`, because the plan ID does not include them. Work that starts after the last check is not seen, so keep the projects idle until the change ends.

A snapshot opens only in a build with the same package file, protocol, catalogs and schemas. A new version number is enough to change that. The plan compares both releases and reports `preflight.backups`:

| Field | Meaning |
| --- | --- |
| `status` | UNCHANGED, CHANGED, or UNCONFIRMED when the pinned files match and the code differs. Only a target with the same code as the running installer can be confirmed |
| `stopOpening` | Written by the current release. The target refuses them |
| `openInTarget` | The target has the code of the running installer and accepts the content, recorded build and policy |
| `otherBuild` | Refused by the target and not written by the current release |
| `encrypted` | The build is not readable without the key. Treat them as `stopOpening` if the current release wrote them |
| `unconfirmed` | Damaged, renamed, unreadable or not comparable, open to other users, sharing an ID with an encrypted copy, or with a recorded policy that blocks a restore. The target may refuse them |

Older backups stay usable with the release that wrote them. It is kept under `distribution/releases/SHA256`. Run its `dist/cli/index.js` with Node to verify or restore. After the change, create and verify a new backup in each project. No backup is converted or deleted. Backups in `openInTarget` passed the content checks of restore. The other groups are sorted by recorded identifiers only, and no backup is compared with its creation receipt. Try a restore into an empty target before you depend on one.

The switch never copies or restores a journal, a queue, a consent or a cost. What was recorded in the newer release remains after a rollback.

## Storage and recovery

The installer validates SHA-256 before parsing the gzip stream. Input is limited to 12 MiB compressed, 48 MiB expanded and 4,096 regular USTAR files beneath `package/`. It accepts a flat npm dependency tree with exact direct pins. Links, traversal, install hooks, unsupported paths, incompatible journal contracts and unexpected dependency versions block installation. This validates structure and compatibility metadata. It cannot detect malicious behavior in an otherwise valid application.

The private owner-only `distribution/` directory under the Squadron data root stores the local SQLite journal, YAML receipts in `runbook/installation/distribution.yaml`, a content-addressed `releases/` tree and `bin/squadron`. History is limited to 1,024 local journal events. Keep backups of this directory while idle. Protect it with filesystem permissions. No disk encryption, hostile same-user isolation, per-launch integrity verification or automatic release pruning is provided.

If interrupted, inspect from the reviewed checkout. When `pending` is null and `active` is the release you wanted, the change is complete. Do not plan the rollback again, because a new rollback plan returns to the other release. `--confirm` with the original plan ID is refused in that case, so add it when you repeat an action. Wait for the 60-second writer lease to expire. Repeat the original dry run with the identical package, digest and Node runtime. Review the pending operation and type a new code. The pending record allows matching staged files and an already-switched launcher to be reconciled. An altered tree, launcher or conflicting partial file requires manual inspection. Preserve evidence and restore a compatible verified snapshot into a fresh private location if necessary. Never overwrite the active store to force a retry.

## Implementation references

The offline `dx-distribution` consultation for Node 24.22.2 returned partial evidence without a `statfsSync` lexical hit. The local build and staging exercise supplement the [Node 24 filesystem API](https://nodejs.org/docs/latest-v24.x/api/fs.html) and [zlib output limits](https://nodejs.org/api/zlib.html). The package uses [npm 11 bundled dependencies](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#bundledependencies) and [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/).

## DX-7, DX-9 and DX-17 local observations

The disposable Linux x64 drill invoked the exported distribution function in separate Node processes with a temporary data root. Two offline npm packs from engineering snapshots exercised the same-version update path. These hashes identify disposable inputs only. Never use them as release approval.

| Stage | Observed result | Local SHA-256 |
| --- | --- | --- |
| Install A | Generation 1, 1,325 files | `ce9fbd15f13a4069e7de34acd397c4c2d6d078f2a8711e40f40f5409355e53e9` |
| Update B | Generation 2, 1,326 files | `6ba44aa8e5444a8731d476e29e7bed628174b93d86e087afb71b879ae4dbd477` |
| Rollback | Generation 3, active A | Same as A |
| Uninstall | Generation 4, launcher absent | Both trees retained |

The dry run and the rejected noninteractive attempt left the personal directory absent. A disposable pseudo-terminal supplied the exact local consent phrases. The installed launcher returned exit 0 for `--help` after each switch. Wrong digest, traversal and symlink archives were rejected. The local JSONL observation digest was `b0c1e5f9d41908a3575b39f6064e706939c3338a29e0bb4d5583e3982bfbdcab`. This exercise covered the installer and launcher. It preceded final CLI integration and does not establish independent review, publisher identity, crash recovery, platform portability or production readiness.
