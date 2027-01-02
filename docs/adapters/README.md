# Recognition and capability routing

Use Node 24 in the authorized workspace. The examples assume an installed `squadron` binary and an adopted target. Route and evaluation commands record decisions under `runbook/runtime/capabilities.yaml`. Prior decisions remain in the journal.

```sh
squadron doctor --target .
squadron agents list
squadron discover --target . --incremental
squadron capabilities evaluate
squadron route explain --role discovery --domain typescript --effort LOW --illustrate
squadron route explain --role discovery --exclude local-ast
squadron route explain --role security --critical
```

The last two commands should report `BLOCKED` on a stock installation. A separate control interface can launch independent reviewers if the host allows that. The Node CLI cannot infer those permissions.

## Trust and product scope

Set the target to the authorized product root. Use separate adoption and harness directories per product. The scanner distinguishes Git root, repository subtree and standalone folder. Package manifest paths and workspace declarations indicate potential product boundaries. Confirm them before assigning work. Nested repositories, protocol files, sibling harnesses, root operational records, generated content, vendor directories, hidden paths, special files and links are excluded. Exclusions count directory roots once.

Put additional denials in `.squadronignore` before initialization. It uses Git-style patterns relative to its directory. A child cannot relax a parent denial. The scanner checks nested ignore files conservatively, including in non-Git directories. Git workspaces additionally use [git check-ignore](https://git-scm.com/docs/git-check-ignore) with index overrides disabled. The scanner reads HEAD, never executes build scripts, and never imports product modules. Review the repository and its Git configuration before granting access. Use a stable local snapshot, since filesystem checks cannot prevent all races against a hostile concurrent writer.

Only allowlisted text types are read. Filenames and content are screened for common sensitive patterns. The scanner records private structural labels, hashes and paths. Filtering is heuristic. Protect sensitive source trees explicitly and inspect metadata before transfer. Excluding a path keeps its contents outside the workspace fingerprint. An unchanged fingerprint establishes equality of the covered file bytes only.

Budgets cap inventory at 30,000 directory entries, 5,000 eligible files and 64 MiB. Individual files over 1 MiB are excluded. Narrow the scope on exhaustion. JavaScript and TypeScript use the [TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API). Package JSON contributes dependency names and available baseline scripts. Other allowlisted files have hashes and optional path-based signals. Per-file symbol groups cap at 100 entries and candidate route and event lists at 80. The scanner resolves common relative imports, collects function call names, static route literals and event names, and flags likely identity, tenancy and deployment surfaces. Dynamic code, path aliases, import re-exports through complex package maps and cross-language calls require review. Symbol extraction can be partial for invalid syntax.

Incremental discovery re-hashes inputs, reuses unchanged analysis for the same engine version, and rebuilds edges. The affected set follows reverse imports in both snapshots to account for removals. Check coverage and unresolved assumptions in `runbook/discovery/inventory.yaml`, collect authorized build baselines separately, then obtain the appropriate independent review. The discovery outcome remains `REVIEW_REQUIRED`. Inferred critical paths and candidate terms are starting points for the reviewed architecture and glossary.

## Adapter matrix

| Adapter         | Capability                                  | Stock gate                              |
| --------------- | ------------------------------------------- | --------------------------------------- |
| local-ast       | Native TypeScript inventory                 | G0 only after fresh calibration         |
| manual          | Portable YAML through handoff export/import | Human transfer, no automatic assignment |
| CLI descriptors | Executable lookup on absolute PATH entries  | UNKNOWN when found, BLOCKED when absent |
| External API    | Registration boundary                       | BLOCKED without an approved connector   |
| Illustrations   | Two profiles under examples/sample-config   | Permanently ineligible                  |

`config/profiles/specialists.yaml` defines role requirements. Minimum grade, policies and skills constrain the assignment. Profile text and evidence references grant no grade by themselves. IDs and roles must be unique. The loader rejects unexpected properties, duplicate YAML keys, aliases and invalid role contracts. Add new descriptors to `Registry` only in reviewed code. A new executor needs a real access check, a bounded execution implementation, scenario-specific independent grading, audit records and human authorization for outbound access. Changing these files cannot enable a model. Discovery, evaluation and routing contact no provider. Only an [experimental agent run](#experimental-agent-runs) can, and its opt-in file alone starts nothing.

The native capability harness creates a temporary private synthetic TypeScript workspace, measures first-pass inventory latency, and reopens the recognition input with cached analysis. A separate deterministic symbol-set comparison evaluates the analyzer against a fixed reference. Quality is set overlap divided by union. Reliability indicates a complete first extraction in this one trial. Recovery measures successful incremental reuse. Domain fit indicates the exact TypeScript inventory task match. Compatibility requires the AST to be available. Cost counts external model fees only. This limited sample cannot qualify a model or critical reviewer.

Routing filters grade, role, domain, exclusions, permissions, availability, residency, tools, fees, capability and freshness. Critical tasks raise the minimum to G3. The policy under `config/routing/default.yaml` holds class weights, freshness, sample target and effort-specific latency scales in milliseconds. The weighted mean uses inverse normalized latency and remaining budget fraction. Confidence multiplies the square root of the capped sample ratio by remaining freshness fraction. Higher score wins, then stronger confidence and stable ID. Re-run with `--exclude` and comma-separated failed executor IDs after a failure. No external switch occurs. Routing never selects an agent run. Live model calibration, routed provider execution and automatic cross-provider recovery require additional reviewed adapters.

## Experimental agent runs

`squadron agents run` starts one installed agent program, Claude Code or Codex, on a synthetic project and returns a diff for review. A mission can make the same call, as described in [agent tasks](#agent-tasks-in-a-mission). It needs Linux, `/usr/bin/bwrap` and Git, and refuses to run without them.

```sh
squadron agents allow
squadron agents allow --execute
squadron agents run --agent claude --file task.md --files src/a.ts --path src --budget 0.25 --id first
squadron agents run --agent claude --file task.md --files src/a.ts --path src --budget 0.25 --id first --execute
squadron agents settle --id first --budget 0.02 --execute
squadron agents clean --id first --execute
```

`agents allow` shows the project opt-in, then records consent for its digest. With `--execute`, `agents allow`, `agents settle` and a higher `agents limit` need [a code that you type](../governance/README.md#decisions-with-a-typed-code). `--digest` and `--confirm` are optional there and have to match. `agents run` without `--execute` is a preview and starts nothing. With `--execute` it sends the prompt and any offered file the agent reads to the provider, and uses the account that is signed in on this machine. State what it may see, in the preview and again with `--execute`: `--files` offers exactly the listed committed files, without the files they import, and `--reach commit` offers the whole revision. Without either the answer is `REACH_REQUIRED`. If a listed file cannot be offered, the run is refused with `FILES_NOT_OFFERED`. Both refusals happen before anything is reserved. The preview and the run record show the choice and the `base` revision, with each file and its digest for `--files` and the number of files for `--reach commit`. Repeat the reviewed revision with `--base SHA` to refuse the run if `HEAD` has changed since. `agents settle` declares a cost that the program did not report. `agents clean` removes a worktree that a run left behind, as described in [working copies](#working-copies).

### Project opt-in

The base policy denies `network.send`. The operator lifts that default for one project in two steps. `.squadron/policies/agent-runner.yaml` states the limits. `agents allow` then records consent in the private Squadron configuration directory, outside the project. An explicit denial in the governance policy still wins.

The consent binds the project path, its journal and the exact opt-in. A cloned repository can carry an opt-in but not the consent. Editing the file, or removing it, ends the consent. Backups leave the opt-in out, and a restore never brings it back. An opt-in that Git tracks, or a `.squadron` directory that is itself a repository, is refused as well.

```yaml
version: 1
enabled: true
data: SYNTHETIC
totalUsd: 5
perCallUsd: 0.25
maxWallMs: 180000
maxOutputBytes: 1048576
paths: [src]
require: [hostFiles, processes, environment, allowedPaths]
agents:
  claude: { model: claude-haiku-5-5 }
```

The optional key `context: { decisions: true, lessons: true }` states which journal text may go to the provider. Both are off by default. `lessons` is explained in [lessons for agents](#lessons-for-agents). `proposals: true`, also off by default, lets an agent [suggest a lesson](../resolver.md#consider-a-suggestion-from-an-agent). `decisions` is explained in [what an agent is told about its mission](#what-an-agent-is-told-about-its-mission).

`data` accepts only `SYNTHETIC`. Squadron cannot check that statement. `require` lists boundaries that must hold outside the agent program. A run is refused when its adapter cannot provide one.

### What is contained

| Boundary                                                                 | Claude Code                                     | Codex                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------- | -------------------------------------- |
| `hostFiles`: only system files, the program and the worktree are visible | Enforced                                        | Enforced                               |
| `processes`: every process ends with the run, detached ones included     | Enforced                                        | Enforced                               |
| `environment`: a fixed list of variables and an empty home               | Enforced                                        | Enforced                               |
| `allowedPaths`: changes are compared with the allowed paths              | Checked after exit                              | Checked after exit                     |
| `network`: only TLS that names the provider host, no local service       | Enforced                                        | Enforced                               |
| `credential`: the login copy inside the sandbox                          | Program policy: file tools stay in the worktree | None: shell commands can read it       |
| `spend`: stop at the call ceiling                                        | Program policy: `--max-budget-usd`              | None: no such option                   |
| `resources`: CPU, memory, processes and temporary files                  | Enforced, needs a systemd user manager          | Enforced, needs a systemd user manager |
| `disk`: a floor of free space                                            | Monitored                                       | Monitored                              |

The preview shows the value that holds on this machine. `disk` cannot be required, because Squadron only samples it. `network` covers the address and TLS name of each connection, not a different host named inside TLS. Read [how the sandbox isolates a run](../security/README.md#agent-run-isolation) and its limits.

The program receives a copy of the login without the refresh credential. Squadron refuses to start when the login could expire during the run. Open the program once to renew it. A result that contains the login value is rejected and its diff is not stored. The scan covers the output, file contents, the names of files and directories, and link targets. It finds exact copies only, in plain or UTF-16 text: a value that is encoded in another way or split passes, and so does one in an extended attribute of a file. `credentialScan: INCOMPLETE` means that at least one item was not read, such as a hard link or a nested repository, so do not assume that the worktree was clean. A Codex login that uses an API key, or holds one next to an account login, is refused.

### Protected paths

An agent result that changes a protected path is rejected with `PROTECTED_PATH` before you are asked to review it, even when the task allows that path. Creating, editing, deleting, renaming in either direction, linking and changing the executable mode all count. The built-in list covers these names in any folder:

- names that start with a dot, such as `.git`, `.github`, `.squadron`, `.claude` and `.husky`
- agent instructions: `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and their local or override forms
- `SQUADRON.md` and `CODEOWNERS`
- dependency lock files, such as `package-lock.json`, `yarn.lock` and `go.sum`
- other pipeline and hook files: `Jenkinsfile`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `buildspec.yml`, `cloudbuild.yaml`, `appveyor.yml`, `lefthook.yml`, `githooks` and `*.code-workspace`, also with their other usual endings
- a file named `HEAD`, because its folder can be a Git repository without a `.git` name
- `node_modules`, and `runbook` at the top of the project

Letter case, equivalent Unicode forms and invisible characters do not avoid a match. A different letter that only looks the same is a different name. `package.json` is not on the list, because ordinary tasks change it.

Add your own files or folders with `protect: [src/governance, package.json]` in the opt-in. Use exact paths from the top of the project, without patterns. `agents allow` lists entries that the current commit does not have in `protectNotInCommit`. A link is protected by its own name only, so add its target too, and the folder that `core.hooksPath` names. You can only add. A change needs a new `agents allow`, like any other edit of the opt-in. A run that names a protected path in its allowed paths is refused before the call.

The result keeps its cost, its diff file and up to 50 of the refused paths in `protectedPaths`. There is no diff file when the result also has a link, a nested repository or a hidden path. Characters outside plain ASCII appear as `\u{...}`. In a mission the task waits for `retry` or `reject`, and nothing repeats by itself. Make such a change yourself. This check covers what the agent leaves in its worktree. It does not limit other programs of the same user.

### Cost and uncertain results

The call ceiling is reserved in the journal before the program starts. The reported cost replaces it afterwards. For a subscription login, treat the figure as the program's own estimate. Without a reported cost, or with a reported zero although tokens were used, the value stays `UNKNOWN` and every later run in the project is refused until `agents settle` records a declared cost. A declared cost can be corrected later. The preview and the screen with the code warn about a value above the reservation and about one that replaces an earlier declaration. The program checks the call ceiling itself and can exceed it. Squadron then counts the full cost and rejects the result. Codex reports tokens but no price, so it needs `allowUncapped: true` and a declared cost after each run.

A run must fit the call ceiling, the project total and the operator limit. The operator limit covers every project that uses this private configuration directory. It is US$ 5 until `agents limit --budget USD --execute` changes it, and only raising it needs the code. Projects reserve one at a time, so two of them cannot use the same balance. A cost that no project here holds, such as a call made with other Squadron directories, is declared with `agents settle --id NAME --agent claude --budget USD --execute`.

Runs with a call ceiling can overlap. A program without one runs alone: it waits for every active run of any project, and it holds the others back until its cost is declared. While another run is active, it is refused with `UNCAPPED_RUN_NEEDS_EXCLUSIVITY`, before any call or cost. In a mission the task then waits. Nothing is wrong with it: when the other run has ended, use `mission resume`. A run whose Squadron process ended without a result blocks its project until it is settled.

`agents usage` reads the ledger and stores nothing. It keeps confirmed and unconfirmed cost apart, so a total with an open run is never shown as final. Tokens are listed by model and by category: fresh input, cache writes, cache reads and output. A count that the program did not give is `missing`, not zero. The quota lines count local calls, tokens and time in windows of 5 hours and 7 days. A percentage appears only after you state a limit with `agents limit --agent claude --window 5h --calls N --execute`. `OBSERVED` means that the program itself reported an exhausted limit. None of this reads the provider account.

If a command answers `RUNBOOK_NEEDS_RECONCILE`, Squadron stopped inside a journal change. Run `squadron runbook reconcile`, then repeat the command. That writes the missing YAML and starts no agent. If it reports a conflicting projection, a runbook file was changed. Review that file before you continue.

Squadron also keeps the last journal position and the last known cost of each run in the private configuration directory. Each reservation, result and settlement updates them. A journal that no longer contains that position, for example after an older copy, `runbook restore` or `handoff import`, gives `JOURNAL_HISTORY_CHANGED`. The same happens when Squadron stops just before it writes a run change. Review the known spending with `agents allow` and record consent again. That keeps the known cost, including runs that the journal lost (`notInJournalMicroUsd`). A lost run without a final cost still blocks until you settle it. Copies of one journal at other paths count the same known runs, at their latest value. A damaged file there stops agent runs in every project until you review it. Deleting this private directory, or moving to another machine, leaves only the costs in the journal. Read the [known gaps](../security/README.md#agent-run-spending-record) before you rely on this total.

A mission keeps the journal while it runs. An `agents run` that ends meanwhile waits up to 30 minutes to record its result and cost, and the command returns after that. Leave it running. A line on stderr says so and shows the measured cost. If the wait ends first, the error states the cost and the `agents settle` command to use once the mission has ended.

A deadline, a crash, excessive output or an interrupted Squadron gives `INCONCLUSIVE`. No run is repeated automatically, and a run ID is used once per project. An interrupted Squadron can leave the worktree on disk until `agents clean`. The journal keeps digests, counts and metadata. It never keeps the prompt or the output. The diff is written under `agent-runs/` in the private Squadron data directory. `REVIEW_REQUIRED` means that a change is ready for review. Nothing is applied, committed or merged.

A login found in the output or files of a run gives `LOGIN_LEAKED` for every agent of the project, in missions and outside them. The consent ends as soon as the call ends, even while the result still waits to be recorded. Until then the refusal says `OPERATOR_CONSENT_MISSING`. Replace the login at its provider first. Then review `agents allow` and record consent again. Squadron cannot check that the login was replaced.

### Working copies

Each run works in its own detached worktree under the private Squadron data directory. Your checkout is never used. A run ID is accepted once, so a copy never passes from one run or task to another.

```sh
squadron agents copies
squadron agents clean --id RUN
squadron agents clean --id RUN --digest SHA256 --execute
```

`agents copies` lists each copy with its run, mission, task, owner process and expiry. The expiry is the reservation time plus the time limit of the call and 30 seconds.

| State         | Meaning                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `HELD`        | The owner or its agent process is alive.                                                                                             |
| `EXPIRED`     | The time is over, but the owner is alive. Nobody can release the copy yet. Let it record its result, or end that process first.      |
| `LEFT_BEHIND` | The owner has ended and the copy is still there, for example after a crash. Review it with `agents clean`.                           |
| `UNKNOWN`     | No run is recorded for it, or the state of its processes cannot be read. Squadron does not remove it. Review the directory yourself. |

Nothing removes a leftover copy by itself. `agents clean` without `--execute` lists up to 200 changed files, their total and a digest. Deleting changed files needs that digest, and a later change of the copy makes it invalid. The digest covers the content of hard links and nested repositories too, and Squadron compares it again just before it deletes. If the files cannot be compared, for example because one is a socket or the tree is too large, `uncommitted` is `null` and the removal needs `--confirm` with the run ID. That confirmation covers whatever the copy holds at that moment.

Names are shown in ASCII with `\u{...}` for other characters. `withheld` replaces them when one contains the current login of that agent, or when that login cannot be read. An older login is not recognized, and the content of the files is not searched for a login here.

A run that ends normally removes its copy after the diff is saved. If its changes are in no diff, for example because it left a symbolic link, the copy stays and `worktreeRemoved` is `false`. When the run ends, a copy in which the login was found is always removed. So is one that could not be searched to the end, because the login may be in it: a hard link, a nested repository, a name that is not valid UTF-8, or a tree that is too deep or too large. Its changes are lost, the run says so in `notice`, and its record and `mission decide` show `copyRemoved: NOT_VERIFIABLE`.

The copy of an interrupted run has not been searched. It can hold the login of the agent in plain text until you remove it with `agents clean`, so do not share or back up that directory. The same limits of the search apply to a copy that stays after a normal end.

`doctor` and `mission status` show `keptCopies` with the number of copies that nobody works in and the disk space of their directories. A value is `null` if it could not be read. `mission status` counts only its own mission. There is no limit on the number or the total size of these copies, and they do not stop new runs. Remove them with `agents clean`. The cost of a run does not depend on its copy, so settle it separately.

### Advice on a finished diff

Before you decide on a diff, you can ask for another agent call that reads it and records findings.

```sh
squadron agents inspect --id RUN --agent claude --budget 0.25
squadron agents inspect --id RUN --agent claude --budget 0.25 --execute
squadron agents findings --id RUN
```

`RUN` is a run in `REVIEW_REQUIRED` with a diff, in a mission or outside one. The reviewer gets the exact diff in its prompt and a separate copy with the changed files after that diff. The diff goes to the provider that you name, with the lines that the change removed and the whole text of a deleted file. Squadron therefore checks each changed file as it was before and after the change, with the exclusions and protection of today, and refuses the review with `FILES_NOT_OFFERED` if one of the two could not be offered. The preview lists every file of the diff under `changes`, deleted ones included. Without `--execute` nothing starts. The opt-in, consent, policy, ceilings and sandbox of `agents run` apply unchanged. A reviewer receives no [lessons](#lessons-for-agents), so its call needs no `--lessons`. It is never asked to [suggest a lesson](../resolver.md#consider-a-suggestion-from-an-agent) either.
The cost of a review counts in the project total and the operator limit, never in the budget of a mission, even when the diff comes from a mission task. The preview states this under `cost`. `agents usage --mission ID` leaves it out, and `agents usage` lists it under `withoutMission`. A review can still use up the project total that the mission needs for its next call, and a review with an open cost blocks that call until `agents settle`.

Each finding has a file and line of the change, a severity (`LOW`, `MEDIUM`, `HIGH` or `CRITICAL`) and a reason. Squadron checks the whole result before it records it:

| Reason                                            | Meaning                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `FINDINGS_RECORDED`                               | The findings are in the run record. An empty list is valid and is not an approval.                                             |
| `FINDINGS_MISSING`, `FINDINGS_INVALID`            | The reviewer left no result, or not in the exact form. Unknown fields and control characters are refused.                      |
| `FINDINGS_EXCESSIVE`                              | More than 50 findings or 32 KB.                                                                                                |
| `FINDINGS_OUTSIDE_CHANGE`                         | A finding names a file outside the change or a line that the file does not have.                                               |
| `PATH_OUTSIDE_SCOPE`                              | The reviewer changed or created another file.                                                                                  |
| `NO_FINISHED_DIFF`, `DIFF_UNAVAILABLE_OR_CHANGED` | There is nothing to review, or the kept file differs from the recorded digest. Nothing starts.                                 |
| `DIFF_TOO_LARGE`, `DIFF_UNSUPPORTED_OR_SENSITIVE` | The diff has more than 64 KB, is not UTF-8 or holds a known credential format. Nothing starts.                                 |
| `FILES_NOT_OFFERED`, `PROTECTED_PATH`             | A changed or deleted file is excluded or protected now, before or after the change, or there are more than 40. Nothing starts. |

A refused result keeps its cost and none of its text. A reason that looks like it quotes a credential is stored as `WITHHELD`. If the program gives no price, the findings are recorded and the cost waits for `agents settle`.

This is advice. It accepts or rejects nothing, changes neither the reviewed run nor its task, and is not an independent review. No diff of the reviewer is kept. Text in the change can still mislead a model, so a short or empty list proves nothing. Read the diff and answer with `mission decide` yourself.

### Agent tasks in a mission

A `handoff` task with an `agent` section runs one isolated call. The opt-in, consent, ceilings and boundaries above apply unchanged.

```yaml
budgetUsd: 2
tasks:
  - id: fix
    action: handoff
    depends: []
    writes: [src]
    acceptance: The change is reviewed
    agent:
      providers: [claude]
      prompt: task.md
      paths: [src]
      budgetUsd: 0.25
      totalUsd: 0.75
      wallMs: 90000
```

```sh
squadron mission decide --mission demo --task fix
squadron mission decide --mission demo --task fix --answer accept --execute
squadron agents review --id RUN --decision accept --execute
squadron mission resume --mission demo
```

To say why a diff goes back, add `--reason` to `reject` or `retry`, in either command:

```sh
squadron mission decide --mission demo --task fix --answer retry --reason "Keep the old name of the export"
```

It is optional, takes one line of up to 200 characters, and is recorded with the answer for good. It cannot be added or changed later, and it also travels in exports and backups, so never put a secret in it. Text that looks like a credential or a personal folder is refused with `REASON_NOT_ACCEPTED`. Any other answer is refused with `REASON_NOT_OFFERED`. The reason decides nothing. `mission summary` and `mission handoff` show it. After `retry`, the agent of the next attempt and of every later attempt of the same task also receives it if the project [tells agents about their mission](#what-an-agent-is-told-about-its-mission). Its room is reserved next to your constraints and non-goals. If they and your earlier reasons leave no room for it, no agent receives it and the next attempt starts without it. `answerReason` in the preview, with `nextAttempt` and `noRoom`, and `who reads it` in the terminal say which one applies before you confirm.

A task with the reason `START_NOT_RECORDED` was about to start, and nothing was reserved or called. Another project may have used the balance first. `mission resume` tries again.

The plan pins the task, the prompt and the opt-in. A later change to any of them stops the mission before a call. `totalUsd` covers every attempt of the task and `budgetUsd` at the top covers the mission. `wallMs` is at most 120000. Calls of one mission run one at a time, each in one slot, while other tasks use the remaining slots. `mission status` explains an empty slot with `PROVIDER_LIMIT`.

An agent task can depend on another one, directly or through other tasks. It then starts from the committed revision with the accepted diffs of those tasks, applied in a private copy. Your project stays unchanged. `startsFrom` in the plan names these tasks, because their code also goes to the provider of the later task. The planned file counts cover the committed revision only. The call selects its files again with the accepted code included, under the same exclusions and protected paths. `providers` lists every provider that can receive these files and this code, because the task can change provider. The accepted code can bring files outside the `paths` of the later task into its copy.

Only a diff that you accepted, with its exact digest, enters the starting point. The run records them as `inputs`, and the resulting tree as `startTree`. Its own diff contains only the later changes. These reasons hold the task before any reservation or call:

| Reason                              | Meaning                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `INPUT_NOT_ACCEPTED`                | A diff has no matching accepted answer in this mission.                                                                               |
| `INPUT_IMPORTED`                    | The answer came with an import. Repeat the work in a new mission of this project.                                                     |
| `INPUT_BASE_CHANGED`                | A diff was made from another revision.                                                                                                |
| `INPUT_DIFF_UNAVAILABLE_OR_CHANGED` | The kept file is missing or its bytes differ.                                                                                         |
| `INPUT_CONFLICT`                    | Two accepted diffs changed the same place, and the second agent did not see the first change. This holds even if the diffs would fit. |
| `INPUT_PROTECTED_PATH`              | A diff changes a path that is protected now.                                                                                          |
| `INPUT_UNAVAILABLE`                 | The private copy could not be built, for example with a full disk, a missing Git object or a Git failure. Resume to try again.        |

Squadron does not merge or repair a conflict. Make one of the tasks depend on the other in a new mission. `mission resume` checks again, and `reject` ends the task. Apply the diffs to your project only after the mission has finished, because a changed project stops the mission.

By default the agent receives only a selection of the committed files: those named in `files`, the task paths and `writes`, then files up to two imports away in either direction. At most 40 files are offered. Protected or unsupported files, nested projects and files that `.squadronignore`, `.gitignore` or `.git/info/exclude` exclude in the project now never are, even if the revision holds them. The list of names added to the prompt is limited to 16 KB. Files beyond that limit are not offered and count as `TEXT_LIMIT`.

`mission plan`, with or without `--dry-run`, and `mission status` show `agentTasks`: the `reach` of each task, the number of files and how many were left out for each reason. The run record lists each file with its digest. Digests are of the bytes after the checkout, so line-ending conversion set by the project attributes is included and they can differ from the Git object. The record shows what was offered, not what the program read. If the agent creates a file where the project has one that was not offered, or writes inside a submodule, the result is rejected with `HIDDEN_PATH` and without a diff. Use `reach: commit` to give it the whole revision, with every committed file.

A finished call holds its task until you answer. Independent tasks continue, and dependents and later writers of the same files wait. When nothing else can run, the mission is `SUSPENDED` and its clock stops. `mission decide` without `--execute` shows the diff file, its digest, the changed paths and the possible answers. With `--execute`, every answer needs [a code that you type](../governance/README.md#decisions-with-a-typed-code). The terminal first shows the whole diff. `--digest` is optional and has to match. If the kept diff is missing or changed, `accept` gets no code. An answer counts only for that exact digest. `accept` completes the task, `reject` blocks it and `retry` allows one more attempt. The answer is yours and is not an independent approval. Nothing is applied. Apply the diff yourself after the mission, because a changed project stops the resume.

Any task can also ask before it starts, with `decide: {question: TEXT, options: {KEY: MEANING}}`. The answer releases the task and is recorded. It is not added to a prompt.

If Squadron stops during a call, the cost is `UNKNOWN` and the task waits for `agents settle`. The call is not repeated without an explicit `retry`. If the journal proves that no call started, the resume tries again. `mission pause` waits for the call. `mission pause --cancel-agents` ends it, and its cost can stay unknown.

With more than one provider in the list, the next one is tried only after a known cost, no changed file and a reported quota, outage or login failure. Every other result waits for you. A missing program or login before the call also leads to the next one. Claude Code reports those reasons. Codex gives no price, so its result waits for `agents settle`.

### What an agent is told about its mission

With `context: { decisions: true }` in the opt-in, the agent of a mission task also receives the recorded facts that concern it: how its earlier attempts ended, your answers to them, the results of the tasks before it, and the constraints and non-goals of the request. Codex and Claude Code receive the same text. It is off by default, and only a project that states `data: SYNTHETIC` sends it. `agents run` never does.

```sh
squadron mission summary --mission ID --task TASK
```

This shows the exact `text`, also while the switch is off. `sent` says whether the next call would carry it, and `notSent` why not. `mission plan` shows it in `agentTasks` for each task. What ends later enters by itself, but only in these forms: a code from a fixed list, a task name, an attempt number, text that is already in your plan or request, or the reason that you gave with `retry`.

The text is one line of JSON after the prompt and the lessons, marked as data. It holds no diff, file name, output, cost, command or run ID, and nothing that an agent wrote. Only the task that you sent back receives your reason. It changes no path, cost, time or review. The attempt that is starting is not in it, because it has not ended.

It takes at most 4,096 bytes. A constraint or a non-goal is never cut and never left out. When there is no room, older results of the tasks before go first, then older facts of the task itself. The agent and the run record are told how many in `leftOut`. Your reasons for a new attempt go only after all of these, and the earliest one is kept first. `reasonsLeftOut` in the run record counts those that found no room.

A constraint with a personal folder, something like a credential or an invisible character is not sent. The agent then reads `WITHHELD` in its place, so it knows that a constraint exists. `mission plan` and `mission summary --task` show you which one in `withheld`, by its position in the request, and `rewrite` says what to do. Look there before you run the mission.

When nothing can be sent, the call goes on without it, and `context.summary.omitted` in the run record, in `mission status` and in `mission decide` says why:

| `omitted` | Reason |
| --- | --- |
| `NOTHING_RECORDED` | There is nothing to tell yet. `imported` counts facts that came with an import, if there are any. |
| `TOO_LARGE` | The constraints and non-goals alone take more than 4,096 bytes. `mission context` shows the size before the call. |
| `INCOMPLETE` | The mission has records that this version cannot describe, or a restricted one. |
| `CHANGED` | A fact changed between the preparation and the start of the call. |
| `NOT_SYNTHETIC` | The project does not state `data: SYNTHETIC`. |
| `NOT_STARTED` | The program never started. |
| `RESTRICTED_CORE_RECORD`, `SUMMARY_INCONSISTENT`, `IMPORT_CUSTODY_UNREADABLE` | No summary of the mission can be made. |

A policy that denies `mission.inspect` or `docs.read` is not an omission. It refuses the call with `SUMMARY_DENIED`. The records of the plan and of the call keep the line IDs, the size and the digest of the text, not the text. Facts that came with an import are left out, and `imported` counts them.

### Tasks for an editor chat

The whole path was checked with a stand-in for the chat: plan, copy, return, decision, update and a return to the earlier version. Use of this version by a real editor chat is not verified yet.

A mission can leave one task to the chat of your editor instead of an agent that Squadron starts. It is off until you name the chats in the [project opt-in](#project-opt-in) and record consent with `agents allow`:

```yaml
require: []
agents:
  chat: { clients: [claude-code, copilot, cursor], maxMinutes: 60 }
```

`clients` has no default, and only the chats that you list are allowed. `maxMinutes` is 60 unless you state 1 to 240. `agents allow` shows each chat and its company before you type the code. A change of the opt-in stops every open mission with agent tasks, so turn the chats on before you plan.

```yaml
agent:
  providers: [chat]
  prompt: task.md
  paths: [src]
```

**Squadron enforces nothing while a chat works.** The chat runs with your own rights and can read or change anything that you can. Squadron cannot see its cost, its tokens or its model. The plan says so with `GUIDED`, `NOT_ENFORCED` and `NOT_METERED`, and lists the chats, the offered files and the lessons. It gives the size of the text that the chat reads. The preview of `agents chat` shows the whole text. The data must be `SYNTHETIC`, as for every agent.

| Refusal of the plan         | Meaning                                                                           |
| --------------------------- | --------------------------------------------------------------------------------- |
| `CHAT_NOT_IN_OPT_IN`        | The opt-in names no chat.                                                         |
| `CHAT_MUST_BE_ALONE`        | `providers` lists `chat` together with an agent program.                          |
| `ONE_CHAT_TASK`             | A mission can have only one task for a chat.                                      |
| `CHAT_NEEDS_SELECTED_FILES` | `reach: commit` would offer every committed file.                                 |
| `CHAT_HAS_NO_LIMITS`        | The task states `budgetUsd`, `totalUsd` or `wallMs`, and nobody could apply them. |
| `CHAT_TEXT_TOO_LONG`        | The text for the chat has more than 40,000 characters.                            |
| `CONTAINMENT_UNENFORCEABLE` | The opt-in requires a boundary. A chat provides none, so there is no exception.   |

`POLICY_DENY` also applies when the policy denies `mcp.read`, because the chat reads its task through a tool.

After `mission run` the task waits with `hold: CHAT` and `CHAT_WORK`. Independent tasks continue. Dependents and later writers of the same files wait. When nothing else can run, the mission is `SUSPENDED` and its clock stops. A resume does not repeat or charge anything for this task. To give it up, answer `reject` with `mission decide`. If the mission can resume, use `mission resume` to apply the answer. The mission ends as `BLOCKED`, and an open hand-over ends in the same record.

If another task has already blocked the mission, the answer stays recorded. Check `mission status` and release any open reservation. Only the current hand-over can supply task text or return new work. If the records disagree about which copy is current, stop and reconcile them before continuing. Reading a recorded return does not submit the work again.

```sh
squadron agents chat --mission NAME --client claude-code
squadron agents chat --mission NAME --client claude-code --execute
squadron agents release --id RUN --execute
```

`agents chat` without `--execute` shows the chat, its company, the folder, the whole text for the chat, the exact tool file and how to undo it. It writes nothing and shows no key. `--client` is needed when the opt-in allows more than one chat. With `--execute` Squadron creates a separate copy under its private data directory. The copy holds the offered files, no Git repository and one tool file for that task: `.mcp.json` for Claude Code and Copilot, `.cursor/mcp.json` for Cursor. Then it prints one sentence with a key. Open the folder in a new window and paste the sentence in that chat. Squadron never writes in the settings of an editor, and the project stays as it is.

If `mission status` reports a `CHECKPOINT` refusal, [check the mission before resuming](../operations/README.md#check-a-mission-before-resuming). New hand-overs, replacement keys, task reads and first returns are blocked. You can still inspect status and use `agents release`.

The key is shown once, and the journal keeps only its digest. Anyone who can read the conversation can read the key. While the mission remains eligible, repeat the command before expiry to replace a key or move the task to another chat. The copy and the work in it stay, and the earlier key stops working. After an interruption, check mission status and the reservation before requesting another key.

The time is `maxMinutes` from the first hand-over, and a repeat does not extend it. The end of the time deletes nothing and offers nothing by itself. Use `agents release` to end a hand-over at any moment. It works without the opt-in, the consent or an open mission. The copy stays until `agents clean`. A new hand-over requires an eligible task and mission. `mission status`, `mission decide` and `agents copies` show how far it is.

| Refusal of `agents chat`                   | Meaning                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| `CHAT_CLIENT_REQUIRED`                     | The opt-in allows more than one chat. Name one with `--client`.                |
| `CHAT_RUN_EXPIRED`                         | The time is over. Use `agents release` first.                                  |
| `CHAT_COPY_MISSING`, `CHAT_TOOLS_OUTDATED` | The copy is gone, or it names another Node or Squadron. Use `agents release`.  |
| `MCP_CONFIG_EXISTS`                        | Another file is where the tool file belongs, or the project commits one.       |
| `MCP_CONFIG_CHANGED`                       | The tool file is not as Squadron wrote it. Restore it or use `agents release`. |
| `COPIES_TO_CLEAN`                          | Three copies of this task are left. Review them, then `agents clean`.          |
| `LOCK_CHANGED`, `BASE_REVISION_CHANGED`    | The mission could not be resumed with the current rules or commit.             |
| `GIVEN_UP`                                 | You answered `reject`. Check `mission status` before resuming.                 |

The copy names one local MCP server for this hand-over, `squadron mcp serve --chat RUN --target PROJECT`, with two tools. `task_take` gives the text of the task and changes nothing. `task_return` reads the copy once, judges those bytes and records the diff for you. Both ask for the key and check the opt-in, the consent, the policy and the mission again. The plain `mcp serve` does not have these tools. No tool can reserve, release, accept, resume or apply.

| Answer to the chat       | Meaning                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEEDS_FIX`              | The copy has something that cannot be returned. The chat gets the reasons and at most five names. Nothing is recorded, and it can correct and return again. A secret is reported without its place. |
| `NOTHING_CHANGED`        | No file changed yet. Nothing is recorded.                                                                                                                                                           |
| `REVIEW_REQUIRED`        | The diff is stored and waits for your answer.                                                                                                                                                       |
| `ALREADY_RETURNED`       | The recorded result for the same key, subject to current access checks. Later edits to the copy have no effect.                                                                                     |
| `REJECTED`, `NO_CHANGES` | The time was over and the copy had a problem or no change. Check eligibility before a new hand-over.                                                                                                               |
| `REFUSED`                | `RECEIPT_UNAVAILABLE` can follow a recorded return. The owner must check the journal and current access before any retry. Other codes identify the refusal. |

#### Local chat return limits

The local adapter stages changed files in batches. It starts a new batch when the next file would take the total above 16 MiB. This threshold applies to staging, separately from the size limits for the copy and the diff.

| Code | Meaning |
| --- | --- |
| `COPY_TOO_SLOW` | A Git operation timed out while reading the copy. |
| `TOO_LARGE` | The copy or the diff exceeded its size limit. |
| `COPY_OUTPUT_LIMIT` | Git output other than the diff exceeded its limit. |
| `JOURNAL_BUSY` | Another writer or a database lock blocked the lease. |
| `JOURNAL_UNCERTAIN` | Renewal failed without confirmed contention. Check custody and the journal before retrying. |

To repeat a recorded receipt with the same valid key, Squadron checks current consent, `mission.inspect`, mission-scoped `git.read` and `mcp.read`. The journal determines whether the return was recorded. A crash can leave a private draft or diff on disk before the journal records a receipt. Check the journal before acting on an interrupted return. Recovery after a crash and behavior in a live IDE remain unverified.

A return checks the allowed and protected paths, files that the chat was not given, links and special files, names, sizes and known formats of secrets, also in UTF-16 text. Any text with the words `PRIVATE KEY` in capitals counts as a secret. New files in `.claude`, `.cursor` and `.vscode` stay out of the diff, and only their names are recorded. A changed tool file is refused. If it was deleted, the work can still be returned, because the key is what counts. Work that comes after the time can still be returned, and the decision says so.

Answer with `mission decide`. Use `mission resume` only when the mission can proceed. The answers are `accept` and `reject`. More work needs a new mission. A `--reason` with `reject` stays with your answer and in the handoff. No chat receives it. The screen says how the diff was made. While the project differs from the plan, `accept` is refused with `PROJECT_CHANGED` and `reject` works. An accepted diff is not applied to the project.

The work of a chat is in no total and no limit. `agents usage`, `agents limit` and `agents allow` say so each time, because they cannot tell whether another project used a chat.

#### Updates, imports and the earlier version

`update` and `rollback` stop with `CHAT_RUN_OPEN` while a chat still has a task, because its copy names the installed version. The refusal gives the command that ends the hand-over. No cost is declared. An imported copy of the project shows an open hand-over as `CHAT_COPY_AT_SOURCE`. End it there with `agents release` after you release the copy.

A version without this option can open the project. It counts every hand-over there, also one that ended, as a run without a known cost. So it starts no new agent call in that project, and its own `update` asks you to declare a cost. Do not declare one. Update from the checkout of the newer version, as the [installation guide](../install-update-uninstall/README.md) does. Other projects continue.

### Lessons for agents

With `context: { lessons: true }` in the opt-in, an agent also receives the [lessons that you approved](../resolver.md#keep-lessons-from-finished-work). A lesson is sent when it is `ACTIVE`, one of its `appliesTo` files is offered to that agent, and the revision of the run, with the accepted diffs, still holds the approved bytes of all its files. At most 6 lessons and 8192 bytes are sent, in the order of their IDs. They are added after the prompt as data. They change no path, cost, time or review.

`mission plan`, with or without `--dry-run`, and `mission status` before the first call show in `agentTasks` the exact text, version, digest and expiry of each lesson, and count the others by reason. Only those can be sent when the task starts. A lesson approved after the plan counts as `NOT_REVIEWED` until you plan a new mission. One that has expired, was revoked or has a changed file by then is left out, no other takes its place, and the task goes on without it.

After a call, `lessons` in `mission status` and `mission decide` comes from the record of that `run`: the ID, version and digest of each lesson it received in `sent`, and the number left out for each reason in `omitted`. For a call that is open or was interrupted, `sent` means that the agent may have received it. Before the first call, `lessons` shows the plan. `lesson list` has the text.

`agents run` shows the same in its preview, with one digest for the whole set. Repeat it to send them:

```sh
squadron agents run --agent claude --file task.md --files src/a.ts --id second --lessons DIGEST --execute
```

Without the digest, or if the set has changed since, the answer is `LESSONS_NOT_REVIEWED` and nothing is reserved. If the policy denies `docs.read`, it is `LESSONS_DENIED`. The run record keeps the ID, version and digest of each lesson that was sent, not its text.
