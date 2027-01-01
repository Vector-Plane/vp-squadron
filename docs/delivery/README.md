# Delivery

A delivery turns the accepted diffs of one finished mission into one commit in your current branch. The commit exists before you approve it, so you confirm one exact identifier. Push, pull requests and deployment are outside this feature.

```sh
squadron delivery prepare --mission web --file message.txt --execute
squadron delivery check --id web-1a2b3c4d --execute
squadron delivery commit --id web-1a2b3c4d --execute
```

`mission advance --file message.txt --execute` can take the first two steps for you. It never takes the third.

Every command without `--execute` is a preview. `delivery status` lists deliveries and their receipts.

1. `prepare` needs a finished mission, an approved request with no undecided change, current `agents allow` consent and at least one check in the opt-in. It applies each accepted diff in dependency order in a private repository and requires the same bytes back. It then creates the commit there, with your name, email and message. Your project stays unchanged.
2. `check` runs the commands of the opt-in on copies of that commit, in the sandbox and without network. Every check has to pass. The writer is free meanwhile.
3. `commit --execute` shows the whole diff, message, author, checks and their limits, then a new code of six digits, and asks you to type it. A pasted code [does not count](../governance/README.md#decisions-with-a-typed-code), within the limits described there. It refuses with `CI` set, `--json` or `--non-interactive`. The typed code is your authorization. It is recorded as a local operator decision, not as an independent approval, and nobody can store it for later.

The checks go in `.squadron/policies/agent-runner.yaml`. A change there needs `agents allow` again.

```yaml
checks:
  - { id: typecheck, command: [npm, run, typecheck], wallMs: 120000 }
dependencies: [node_modules]
```

`dependencies` lists installed directories to mount read-only. Squadron installs nothing and does not compare them with the lockfile.

## Refusals

| Reason                                 | Meaning                                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `REQUEST_NOT_APPROVED`                 | The request is not approved, has an undecided change or was replaced. `detail` names the cause.                            |
| `MISSION_NOT_FINISHED`                 | A task still waits, runs or was rejected.                                                                                  |
| `INPUT_*`                              | An accepted diff cannot be used. The [adapter guide](../adapters/README.md) lists these reasons.                           |
| `CONFLICT`, `BASE_CHANGED`             | The accepted diffs do not fit each other or the current commit exactly. Squadron does not merge text.                      |
| `PROTECTED_PATH`                       | The diff changes a path that Squadron or the opt-in protects.                                                              |
| `HOOKS_ACTIVE`, `SIGNING_REQUIRED`     | Your repository has rules that this commit would skip.                                                                     |
| `OWNER_CHANGES`                        | You changed one of the same files, or an untracked or ignored file is in the way. Changes in other files stay as they are. |
| `SENSITIVE_CONTENT`, `MESSAGE_REFUSED` | The diff looks like it holds a credential, or the message breaks the commit rules.                                         |
| `IDENTITY_MISSING`                     | Git has no `user.name` or `user.email` for you here.                                                                       |
| `OTHER_DELIVERY_OPEN`                  | Another commit was interrupted. Reconcile it first. Missions do not run until then.                                        |
| `CONFIRMATION_MISMATCH`                | The record of the delivery does not match its content. Prepare a new delivery.                                             |
| `APPROVAL_REVOKED`                     | You revoked the approval of this delivery with `approval revoke --id delivery-NAME`. Prepare a new delivery.               |
| `CANDIDATE_CHANGED`, `REVIEW_CHANGED`  | A Git object behind the preview is damaged, or the private files differ from what was checked. Prepare a new delivery.     |
| `PROJECT_OBJECT_MISSING`               | Your repository lost an object that the preview needs. Bring it back and repeat. The delivery stays ready.                 |

`STALE` means that the request, the opt-in, a policy, the branch or its commit changed after `prepare`. Nothing was written. Prepare a new delivery. Binary files, new modes and text that is not UTF-8 are refused in this version.

## Take a delivery back

`delivery revert --id NAME --execute` prepares a new delivery with the inverse of a delivered commit. Its output gives the ID of that delivery. Check and commit it like any other, with its own preview and a new code. The history keeps both commits. Squadron never resets, amends or rewrites one.

Each file has to be exactly as the first commit left it. A later change in one of them, also by you, refuses with `CONFLICT` and names the files. Changes in other files stay. The mission needs an approved request, as for any delivery, so a mission that another one replaced cannot be taken back here. A commit that deleted an executable file is refused with `FILE_MODE_CHANGED`. Use Git for these cases.

The new commit has a standard message that names the first one. `--file` gives your own. `delivery status` lists completed reverts in `revertedBy` of the original.

## After an interruption

Checks can start again with `delivery check`. If `prepare` stops before its record, the next `prepare --execute` of the same mission removes the private directory that it left. A directory with a name that you chose with `--id` goes only when you use that name again. A commit is reserved in the journal before Git changes anything. If the process stops after that, use `delivery reconcile --id NAME`. With `--execute` it waits up to 35 seconds for the writer lease of the stopped process. If the journal reports a missing projection, run `runbook reconcile` first. The preview says whether the branch already has the commit, whether it can still be finished, or what is in the way. With `--execute` it finishes that same commit, never a second one. `delivery discard` closes a delivery whose commit is not in the branch and leaves your files alone.

After the commit, planned, running or suspended missions that started from the previous commit cannot continue. The preview names them. A delivery from an imported copy cannot be checked or committed. Prepare it again from a local mission.

## Decision: a commit made by the command line

`src/skills/authorization.ts` reserves commits for a trusted host with an external key. The delivery is the one exception, chosen by the project owner: the local operator types a new code for one exact commit in a terminal. This prevents accidents and scripted use. It does not prove who typed, because another process of the same user could imitate a terminal. Agents run in the sandbox and cannot reach the command. Every receipt says `review: OPERATOR`, `verification: MECHANICAL` and `independentAcceptance: ABSENT`.

## What a check can prove

The project opt-in names the commands that check a delivery. The agent must not choose what they run. Squadron compares the candidate commit with its parent before it starts a check.

| Change in the commit                                                                            | Result                                  |
| ----------------------------------------------------------------------------------------------- | --------------------------------------- |
| `scripts` in a `package.json`                                                                   | Refused with `CHECK_DEFINITION_CHANGED` |
| A file that a configured command names, or that a `package.json` script of this command names   | Refused with `CHECK_DEFINITION_CHANGED` |
| The recipe file of a tool that a command calls, such as `Makefile`, `justfile` or `gulpfile.js` | Refused with `CHECK_DEFINITION_CHANGED` |
| A name that starts with a dot, such as `.npmrc`, or a path in `node_modules`                    | Refused earlier with `PROTECTED_PATH`   |
| Other tests and known settings files                                                            | Allowed and listed in `notices`         |

The owner applies a refused change outside the delivery. A command that names a common source file, such as `node --check src/a.js`, also refuses changes to that file. Prefer a directory or a pattern for tools that read sources.

### Accepted commands

Squadron reads the scripts from the root `package.json` of the parent commit. It follows nested calls, `pre` and `post` scripts to a depth of eight. It accepts only these forms and refuses any other with `CHECK_SCRIPT_UNRESOLVED`:

- `npm`, `pnpm` or `yarn` with `run`, `run-script`, `test`, `start`, `stop` or `restart`, a script name and the options `-s`, `--silent` or `--if-present`. Arguments for the script can follow `--`.
- `node` with a file, a directory, `--test`, `--eval` or `--run`, and a fixed list of options
- `sh`, `bash`, `dash`, `python`, `python3`, `tsx` or `ts-node` with a file as the first argument, and `python -m` with a known tool
- a file of the project, or a known tool such as `tsc`, `eslint`, `prettier`, `jest`, `vitest` or `make`
- these commands after `env`, `cross-env`, `npx`, `c8` or `nyc`, with common variables such as `NODE_ENV` or `CI`

Scripts can join commands with `&&`, `||`, `;`, `|` or `&` and can use quotes. A path through a symbolic link is not accepted, and neither is a pattern as the value of an option that loads code or settings, such as `--test-reporter` or `--config`. Variables, substitutions, redirections, groups, `cd`, `sh -c`, workspaces and tools that select scripts by pattern are not accepted.

For another tool, the owner can add `definedBy` to the check in the opt-in, with the exact paths of the files that define it. The tool then runs, and a change to one of these files is refused with `CHECK_DEFINITION_CHANGED`. Each path must be a file in the parent commit. Squadron cannot confirm that the list is complete. The owner answers for it, and the result says so. This applies only to the configured command, not to a tool inside a script, and it does not replace the reading of the commands above.

### Limits of the checks

This reading finds names. It does not run a shell and does not analyze code. The commit can still change:

- files that a named file or a recipe imports, opens or starts, such as a Python module that hides one of the standard library
- files that the text of `node --eval` uses
- files reached through a pattern, such as `tests/*.test.js`, or through a directory that a tool reads
- files that a pattern gives to an option that Squadron does not know as one that loads code
- settings that a tool finds by itself, such as `eslint.config.js`. The names in `notices` are common ones. The list is not complete.

Review these changes in the diff. Every check result carries this limit for the preview.

The stored log withholds output in which the search for sensitive values finds a match, also across terminal codes, backspaces and line breaks. Other encodings of a value can pass.

## Commit

The operator types a new code in a terminal. Squadron then checks everything again, records a single-use grant and puts the prepared commit in the current branch. It never pushes, stashes, resets or resolves a conflict.

| State            | Meaning                                                                                                                  | Next step                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `READY`          | The checks passed. Nothing in the project has changed.                                                                   | Commit or discard                                                |
| `STALE`          | The branch, the base, the request, the opt-in or a policy changed before the commit started. The project did not change. | Prepare a new delivery                                           |
| `COMMITTING`     | The commit started and its end is not recorded. The process may have stopped.                                            | `delivery reconcile`                                             |
| `NEEDS_DECISION` | Squadron cannot finish by itself. Files of the delivery can be staged.                                                   | Read the reason, then `delivery reconcile` or `delivery discard` |
| `COMMITTED`      | A reference of the project has the commit.                                                                               | None                                                             |
| `DISCARDED`      | The operator gave up. Squadron did not change files.                                                                     | Prepare a new delivery                                           |

`delivery reconcile` shows what it finds. With `--execute` it records a commit that is already in the project. Otherwise it finishes the same commit with the same grant and without a new code, but only when the request, the opt-in and the policies are those that the code covered. After a crash, it waits up to 35 seconds for the lease of the stopped process to expire.

| Reason                                                                 | Meaning                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `BASE_MOVED`, `BRANCH_CHANGED`                                         | You committed or changed the branch while the commit was in progress                             |
| `OWNER_CHANGES`                                                        | A file of the delivery has a change of yours                                                     |
| `REQUEST_CHANGED`, `OPT_IN_CHANGED`, `POLICY_CHANGED`, `POLICY_DENIED` | The code that you typed no longer covers this delivery                                           |
| `INDEX_LOCKED`, `BRANCH_LOCKED`                                        | Git left a lock or is still running. Squadron never removes a lock                               |
| `INDEX_NOT_OBSERVED`                                                   | The index did not show the files of the delivery                                                 |
| `ARTIFACT_MISSING`                                                     | The private files are lost or damaged, or the project has another path                           |
| `ARTIFACT_UNREADABLE`                                                  | The private files cannot be read. Preserve them and the reservation while restoring read access. |
| `HOOKS_ACTIVE`, `SIGNING_REQUIRED`                                     | A rule of yours that this commit would bypass                                                    |

### Files of a delivery that stay staged

If the outcome is undecided and inspection returns no file states, preserve the reservation. Review the journal and the repository with an authorized operator before discarding or retrying anything. An empty list cannot establish whether a commit landed. Use the steps below only for confirmed file states.

1. The files listed with `disk` and `index` both `CANDIDATE` are staged and hold only the text of the delivery. If you committed after that, your last commit may already include them. Check it with `git show --stat HEAD`.
2. Remove those that `git status` still shows: `git restore --source=HEAD --staged --worktree -- PATHS`. This command discards their content.
3. Review the other files by hand. `OTHER` marks a change of yours, so no printed command touches it. With `disk: CANDIDATE` and `index: BASE`, the file has the text of the delivery but is not staged.
4. Run `delivery discard`, then prepare a new delivery.

The command prints these steps in `next`, with the paths. If `ARTIFACT_UNREADABLE` persists, keep the private directory in place. Ask an authorized operator to restore read access, then inspect the delivery and journal before deciding how to reconcile.

### Limits of the commit

- Squadron uses `/usr/bin/git`. If you use another Git, its system settings, and the hooks that they define, are not seen.
- A project with an active hook, a `hook.*` setting, `core.hooksPath` or required signing is refused.
- Before the preview, Squadron compares the content of every Git object behind the shown change with its name. It does not check older history or files that the commit leaves alone. Run `git fsck` for that.
- The typed code is the authorization of the operator. It is not an independent approval.
