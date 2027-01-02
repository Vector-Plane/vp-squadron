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
2. Run runbook validate. For missing projections or a prior materialized revision, use runbook reconcile and validate again. A conflict, stale checkpoint or invalid chain must stop processing. Preserve both versions. Compare against an independent backup and recover into a fresh directory. Never remove an event to make replay work. If it answers that a write stopped before it finished, a process ended during a commit. Readers never repair this. Every command that writes, such as `runbook reconcile`, and `maestro serve` first undo the write on a private copy, check the history against the runbook and only then change the journal. A live writer keeps its lock and is never interrupted. If the check fails, nothing changes. Preserve `.squadron` and `runbook`, including `state.sqlite-journal`, and compare a trusted copy. Never delete that file by hand. See [Interrupted writes](#interrupted-writes).
3. Keep dispatch disabled. Only with owner approval, use `runbook restore --execute` in an isolated fresh checkout with an intact portable history and no database. Reconcile later effects, reservations and current revocations from independent records before any cutover. A restored or imported project stays in [import custody](../data-governance/README.md#import-custody) until `recovery release` is previewed and confirmed. For a manual move export a handoff, transfer the reviewed YAML through an approved channel, then import in a fresh copy of the same source. Verify hashes and keep referenced HTTP artifacts separately. Handoffs are limited to 64 MiB. Transfer the file unedited. The journal can outgrow a single handoff.
4. Run mission resume only for unfinished repeatable actions. Known completed tasks retain their attempt IDs. Resolve drift by reviewing changes, refreshing discovery and planning a new mission identifier. An exhausted loop remains escalated. Stop if the effect of any external operation is unknown.
5. Recheck quality and record the result. Rebuild public artifacts only from approved summaries.

## Interrupted writes

A process that ends during a commit leaves `.squadron/state.sqlite-journal`. The next command that opens the project for writing undoes that write. It first does it on a private copy in `.squadron/undo-*`, and it changes the project only when the copy holds a valid history that agrees with the runbook. Without that file the check costs one look for it. A running Workbench or Control Center shows `WRITE_INTERRUPTED` and does the same check on its own every five seconds. No request to it undoes a write.

| Reason | Meaning and next step |
| --- | --- |
| `WRITE_INTERRUPTED` | Run `runbook reconcile`. If the message says that the write cannot be undone safely, preserve `.squadron` and `runbook` and compare a trusted copy. |
| `WRITER_ACTIVE` | The journal of an imported copy still shows an active release, and the undo would erase its lease. Wait until it ends, usually within 30 seconds, and try again. |
| `STORAGE_FULL` | The disk has no room for the private copy. It needs the size of `state.sqlite` and its journal plus 1 MiB. |
| `STORAGE_DENIED`, `STORAGE_READ_ONLY` | The files or their folder cannot be written. Check the owner, the permissions and how the disk is mounted. |
| `STORAGE_UNAVAILABLE` | Another storage problem stopped the check. Look at the disk and the open file limit. |

After a refusal, a running supervisor remembers the answer and makes no other copy until one of the files changes. After a storage problem it tries again after a minute at the earliest. A process that is killed during the check leaves its private copy. The next `runbook reconcile` or `maestro serve` removes a copy when its name, owner and content prove that Squadron made it and that its process ended. `doctor` lists the copies under `undoCopies`, also those it cannot prove. This proof needs Linux, `/etc/machine-id` and a `/proc` that belongs to the same PID namespace.

Limits of the check:

- A SQLite journal does not name its project. While the history records no writer fence, a journal from another project with the same page layout can replace the writer row. An older journal of the same project can return the lease expiry to an earlier value when nothing else changed since. The recorded history stays exact.
- SQLite samples one byte in every 200 of each page. Damage between those bytes is found only if it breaks the history, the database structure or the writer fence.
- The check reads the files in small parts, but it loads the whole history into memory, as every command does. The disk holds the copy until the check ends.
- Squadron compares the files again just before it changes them. Another program that replaces them in the instant after that comparison is not detected.
- A write that stops while another command already waits for its turn is undone by SQLite without the private copy. With an intact journal the result is exact. In the worst case, when the journal is also damaged or was replaced, the database is corrupted or keeps part of the write. Then stop every writer, preserve `.squadron` and `runbook`, and recover into a new checkout with `runbook restore` from the reviewed runbook, or with `backup restore`.
- Cloned virtual machines can share one `/etc/machine-id`. If two of them work on the same shared folder, one can take a copy that the other still uses for abandoned and remove it. The other then stops its check without changing the project. Give each clone its own machine ID, and do not share a project folder between machines.

## Watch for stalled work

Run the observer from the adopted project root, as the same user and with the same `HOME` and `XDG_STATE_HOME` as the supervisor. The first command takes one sample. The second follows for ten minutes. The third works when the normal CLI cannot load.

```sh
squadron recovery watch --offline --json
squadron recovery watch --offline --json --for 600
node /path/to/vp-squadron/dist/recovery/watch.js --offline --json
```

The observer is a separate process that uses only Node built-ins. It reads the journal and the private queue, and sends the supervisor the same request as `maestro doctor`. It does not write to the project, signal a process, renew or clear a lease, or start work. Output can name a mission, so keep it with the project owner. The [VS Code and Cursor preview](../../extensions/vscode/README.md) is an extension that displays these readings. It has not run in a real editor yet.

| State | Meaning | Operator action |
| --- | --- | --- |
| `IDLE` | The journal and queue were read and hold no pending work. | None. |
| `PAUSED` | `MISSION_PAUSED`: an operator paused the mission. `MISSION_WAITING`: the mission waits for a decision or for a limit to change. `PLAN_RULES_CHANGED`: the rules of its plan changed or could not be read. | Resume a paused mission only when you decide to. For a waiting one, read `waiting` and `vacancy` in `mission status`. For changed rules, see [Rules that change during a run](#rules-that-change-during-a-run). |
| `SCHEDULED` | Queued work is waiting to start. | Keep the supervisor running. |
| `WAITING_WRITER` | Work is waiting for another writer, or a restarted supervisor is waiting for an interrupted lease to expire. | Wait. Do not clear the lease. |
| `PROGRESSING` | The mission has a current lease and is within its deadline. | None. |
| `STALLED` | A running mission lost its lease, its deadline passed without a result, or a slot stayed empty with ready work. | Confirm that its process ended. Review mission status before you resume. |
| `REVIEW_REQUIRED` | The project is an import in quarantine, a mission stopped as blocked, the supervisor holds its queue, a start window was missed, a request was set aside, or a replaced journal left work in its queue. | Review [`recovery release`](../data-governance/README.md#import-custody), the blocked mission, the journal, the missed occurrence, [the request that was set aside](#requests-set-aside) or the orphaned queue. |
| `SUPERVISOR_UNRESPONSIVE` | The supervisor did not answer within five seconds. | Check whether its process is suspended or overloaded. Do not start a second one. |
| `SUPERVISOR_ABSENT` | Work is queued, or a recurring schedule is active, and no supervisor is running. A drain or service shutdown can leave this state. | Start `maestro serve` only if you want that work to run. |
| `UNKNOWN` | A required source is missing, locked, damaged, rewritten or refused the request. | Follow `reason` and `guidance`. This is never a healthy result. |

Each observation includes `reason`, `nextAction`, `guidance`, `observedAt` and `observationAgeMs`. It also includes `attention`, a list of every mission that is stalled, blocked or unreadable. It is `null` when the journal could not be read or the project is in import custody, because imported missions describe the source. Work that is waiting or progressing keeps its own state while other missions need review, and `attention` still names them. Exit 0 requires one of the first five states and an empty `attention` list. Everything else exits 2. In a released copy, a mission with an open receipt from the source shows `SETTLE_IMPORTED_RECEIPT` as its `nextAction`. Close the receipt with [`recovery settle`](../data-governance/README.md#import-custody) before you resume. A blocked mission stays in the list, so a project that keeps one always exits 2.

`STORAGE_FULL` means that no free block is left on the disk of the project or of the Squadron state directory. The observer only reads the free space, so it does not see a quota, a disk without free inodes or a disk with a few blocks left. With no space, `maestro submit` and `maestro resume` answer `STORAGE_FULL` with `outcome: NOT_QUEUED`. For `pause` and `stop` the outcome is `UNKNOWN`. Free space, check `maestro status` and repeat the request. A mission that was running when the disk filled does not continue by itself. It shows `RECONCILIATION_REQUIRED`, and freeing space is not enough: reconcile it as after a crash.

`QUEUE_ORPHANED` means that the journal file was replaced, for example by a manual copy, while its queue still held work. The queue belongs to the earlier file, so the supervisor starts with an empty one. `recovery watch` lists the old file in `queue.orphaned`, and `maestro doctor` reports the same reason. Squadron never runs, adopts or deletes it, and other missions keep running. Compare its missions with the journal, submit again what you still want, and then move the file out of the Squadron state directory to clear the notice. A mission that is `FINISHED` in this journal is left out, so the notice also clears when all of them have finished. A queue saved by an earlier build does not record its project. It counts only when this journal has one of its missions in `PLANNING` or `SUSPENDED`, so it can belong to another project that uses the same mission name. A moved project directory and an old queue file that is damaged or larger than 32 KiB are not detected.

`SLOT_IDLE` means that a running mission has had ready work and an empty slot for over 60 seconds without a recorded reason. It reports `STALLED`, with `slotIdleSince` and `slotIdleMs`. A conflict between tasks, a limit, a pause or an open review is a reason, so it does not alert. A recorded reason counts only while a task that causes it, or one that such a task waits for, is still at work. If the deadline of the mission or of a running task has passed as well, the reason is `DEADLINE_PASSED`, and the same two fields and one more sentence in `guidance` report the slot. With `--for`, a slot that passes its limit after that line was printed does not print another one. Squadron only reports the slot. It does not restart the mission. The recorded wait of a slot starts once the end of the previous task is in the journal. The time to write that record is not included, and it reached 1.6 seconds on a heavily loaded machine.

`COMMIT_UNSETTLED` means that a confirmed [delivery](../delivery/README.md) has no recorded result, for example because its process was killed. It reports `STALLED`, with the ID in `delivery`. Run `delivery reconcile --id ID`, which previews what the branch has. The alert appears after the writer lease ends, within 30 seconds. A delivery that waits for its checks or for your code is not reported.

With `--for`, from 1 to 3600 seconds, the observer samples about every five seconds. It prints one JSON line when the state, reason or mission changes, when another mission needs review, and a final `END` line. An unchanged condition is not repeated, including an old blocked mission. Ctrl+C ends the watch and leaves the project and supervisor as they are. The observer does not restart itself or run in the background.

A follow run compares recorded history with everything it has already read at each sample where the journal changed. A change undone between two samples is not visible. `JOURNAL_REWRITTEN` means that history changed or moved back. `JOURNAL_REPLACED` means that another file took its place. Either result stays until the watch ends, even if the original content returns. A single sample has no earlier observation to compare with and checks only the event chain. Comparison cost grows with the journal. On the measured host, a 60 MB journal took about two to three seconds of processing per changed sample.

The observer keeps at most one supervisor request outstanding. A reply must arrive within five seconds and remain current when the observer checks the journal. A late reply cannot restore a healthy state. The next check requires a fresh reply. Check the supervisor and local storage if the observer repeatedly reports `NO_REPLY`. A slow journal read can also exhaust this interval.

The observer checks the endpoint and journal identities, the observation time, instance identifier, phase and queue depth. It rejects incomplete replies and frames over 16 KiB including the newline. These checks assume a trusted local account. An older supervisor that omits required fields can leave the reading inconclusive.

If the supervisor refuses a request, the observer still reports a mission outside the queue that holds a current lease. For a queued mission it reports `UNKNOWN`, because a lease can outlive the process that held it.

`PROGRESSING` shows a current lease and an unexpired deadline. It does not prove that the result will be correct. A mission that stops can take up to 30 seconds to appear as `STALLED`, because its lease must expire first. The observer reads a journal of up to 64 MiB on a local Linux filesystem.

## Mark a failure as seen

A blocked mission alerts until you mark that failure as seen. The mark is not a fix.

```sh
squadron mission acknowledge --mission demo --reason "Known fixture gap"
squadron mission acknowledge --mission demo --reason "Known fixture gap" --execute --confirm DIGEST
```

The first command is a preview and writes nothing. Repeat it with the `confirm` value that it returns. The Workbench offers the same action as **Mute alert**. Both use the same receipt, so a repeated request returns `UNCHANGED` and adds no event, also when two arrive together. A request with another reason is refused, because the first one stays. After a crash, run `runbook reconcile` first.

- The mark covers one failure, not the mission. If the mission blocks again, or another mission blocks, the alert returns.
- The mission stays `BLOCKED`. Nothing is resolved, released, resumed or retried. `recovery watch` still counts it in `missions.blocked`, and also in `missions.acknowledged`.
- The reason is optional, one line of up to 200 characters. It stays in the journal and goes into its backups and exports.
- A mark that arrived with a restored or imported copy does not count. Review the failure again in that copy.
- The mark is refused while another mission holds the writer lease.

Only a blocked mission can be marked. Stalled work, a held queue and a missed start window keep their alerts.

## Recurring schedules

A schedule runs the same local mission again at a fixed UTC interval. It starts as a draft, and nothing runs until you activate it.

```sh
squadron schedule plan --id nightly --file graph.yaml --start 2027-01-10T03:00:00.000Z --every 1440 --window 30 --until 2027-01-20T00:00:00.000Z --runs 9 --execute
squadron schedule activate --id nightly
squadron schedule activate --id nightly --execute
```

The activation shows the tasks, the interval and the limits, and then needs [a code that you type](../governance/README.md#decisions-with-a-typed-code). `--confirm DIGEST` from the preview is optional and has to match. Hold and end need no code.

- The interval is 15 minutes or more. `--until` is at most 30 days away. `--runs` limits how many occurrences are started. All of them are required.
- It works only while `maestro serve` runs in this project. It installs no timer or background service.
- Each occurrence is its own mission, such as `nightly-20270110T0300`, planned from the source at that moment, with its own limits, receipt and start window.
- Only `inventory`, `digest` and `wait` tasks are accepted. Agent tasks and handoffs are refused.
- Times are UTC, so the local hour moves by one when daylight saving changes. A clock that goes back repeats nothing. After a clock that jumped ahead is corrected, the schedule waits until time catches up.

One occurrence at most can wait. A missed one never runs late, and `schedule list` counts the skipped ones by reason. A skipped occurrence does not stop the next one. The same supervisor counts each earlier window it tried and could not start once as `START_REFUSED`, even if the clock jumps or it recovers a plan. Earlier windows with no observed attempt count as `NOT_SERVED`. Only recorded decisions survive a supervisor restart.

| Reason | Meaning |
| --- | --- |
| `NOT_SERVED` | No supervisor handled the start window. |
| `START_REFUSED` | Another writer, a full queue or an unreadable source prevented every attempt in the window. It does not use up one of the `--runs`. |
| `PREVIOUS_OPEN` | The previous occurrence was still waiting, running or paused. |
| `NOT_STARTED` | It was queued but never began: another writer was busy, its window ended, its plan no longer matched, or `maestro stop` or a new activation cancelled it. |
| `SOURCE_CHANGED` | The source changed between its plan and its start. |
| `ALREADY_RUN` | Its mission had already been started by hand. |

The supervisor holds the schedule after `OCCURRENCE_BLOCKED`, `OUTCOME_UNKNOWN`, `POLICY_CHANGED`, `DEFINITION_CHANGED`, `PLAN_BLOCKED`, `MISSION_ID_TAKEN` or `JOURNAL_REPLACED`. It never resumes by itself. Review the reason and activate the schedule again, which is a new consent. `JOURNAL_REPLACED` also covers an older journal put back in place. When the journal file was replaced, `QUEUE_ORPHANED` also names the schedule.

`recovery watch` reports `SCHEDULE_HELD` for a schedule that the supervisor held, and `SCHEDULE_UNSERVED` for an active one with an occurrence left while no supervisor is running. `schedule list` shows the state of each schedule and of the queue. A `HELD` queue starts nothing: an execution that had already begun failed or has an unknown result. Review it, use `maestro stop` and start `maestro serve` again.

`schedule hold` pauses a schedule and `schedule end` retires it. History stays in the journal, so a name cannot be used again. Once either is recorded, nothing of that schedule starts, not even an occurrence that was already queued. Both are refused while a mission is running. To stop at once, use `maestro stop`, wait for it to end and repeat the command. It pauses the current mission and cancels all queued work. After `maestro stop` the queue is empty and free, but the paused occurrence stays open. Later occurrences of that schedule are skipped as `PREVIOUS_OPEN` until you resume that mission and it finishes. After a crash of the supervisor during an occurrence, the next supervisor holds its queue for review. Neither repeats the interrupted occurrence.

## Foreground supervisor startup

Run `squadron maestro serve --offline --execute` from the adopted project only when queued work may start. On Linux, the supervisor acquires the private file lock at `.squadron/maestro.lock` and the original project socket address before starting the queue. Older builds use the address alone. Another account can occupy it and prevent startup even when the file lock is free.

Keep the project in a trusted owner directory on a local filesystem that supports file locking. Run all versions in the same Linux network namespace. Cross-version exclusion in separate namespaces, a hostile owner and shared storage across hosts are outside this protection. Mixed-version verification is pending.

When startup reports `BLOCKED` with `outcome: NOT_STARTED`, the refusal applies to this launch. Another supervisor may still be running. Earlier builds may return a generic error.

| Reason | Operator action |
| --- | --- |
| `SUPERVISOR_ADDRESS_IN_USE` | Confirm who owns the address. If another account holds it or ownership is unclear, leave it in place and contact the administrator. |
| `SUPERVISOR_LOCK_HELD` | Check the existing supervisor. The presence of a lock file alone cannot identify its holder. |
| `SUPERVISOR_LOCK_UNAVAILABLE` | Preserve the files. Have the project owner inspect directory ownership, permissions and storage before trying again. |

Inspect the service from the same project.

```sh
squadron maestro status --offline --json
squadron maestro doctor --offline --json
```

Before showing a reply, `maestro status` and `maestro doctor` recheck the private socket and journal identity. If either changed during the request, inspect the current owner before acting. A missing reply does not prove the service stopped. Confirm ownership before draining your supervisor. Preserve the lock, locator, sockets, queue and journal. Never remove or rename them to clear contention, choose an alternate address to bypass the guard or signal an unidentified process.

## Large journals

Nothing removes old events, so the supervisor and the read commands take longer as the journal grows. In local tests with two processor cores, the slowest answer took about 4 seconds in a project with about 10,000 events. With about 20,000 events and constant requests, one answer took 5.7 seconds when a mission started. An answer slower than five seconds makes `recovery watch` report `SUPERVISOR_UNRESPONSIVE` and `maestro doctor` report `BLOCKED`, although the supervisor is healthy. Repeat the reading before you act on it.

Before each mission, the supervisor compares every file in `runbook/` with the journal. If `maestro drain` arrives during that comparison, the supervisor ends without starting the mission. The mission stays queued. It starts when you run `maestro serve` again, unless its request has expired, 16 hours after you submitted it.

## Stop the service or cancel the queue

Confirm that the supervisor belongs to your project before using these controls. Starting `maestro serve` again can start queued work.

| Control | Current mission | Remaining requests |
| --- | --- | --- |
| Ctrl+C or SIGTERM | Pauses at a safe point and the service ends. | Stay queued. |
| `maestro drain --offline --execute` | Finishes before the service ends. | Stay queued. |
| `maestro pause --offline --execute` | Pauses on your request. The service keeps running. | The next eligible request can start. |
| `maestro stop --offline --execute` | Pauses on your request and the service ends. | Cancels the queue and keeps a private `.stopped-` copy. |

Repeated signals do not force an earlier exit. A running agent call can delay the pause. SIGKILL counts as a crash. In `mission status`, `stoppedBy` distinguishes a request from the owner and a service shutdown. A signal identifies no sender. An unknown origin requires an operator decision.

### Requests set aside

Check the mission and reason before following any suggested command. The reader rejects an unrecognized command or a mission argument that differs from the notice. For `agents settle`, confirm the run in the local journal. The reply only identifies the run. The `USD` placeholder supplies no spending authority.

`maestro status --offline` and `maestro doctor --offline` list the first 16 still-applicable requests under `setAside` with the reason and the next inspection or recovery step. The queue reserves one of 64 retention slots for each active request. At capacity, inspect the outstanding missions before submitting more work. An explicit request can replace its own notice. Other notices remain until their missions finish or move to a new session. Older queues above the combined limit retain their records and hold new execution until capacity is available. A scheduled occurrence, an uncertain checkpoint or a second crash can still hold the queue.

| Reason | Meaning |
| --- | --- |
| `SERVICE_STOPPED` | The service ended while the mission was running. |
| `REQUEST_EXPIRED` | The request passed its 16-hour limit. |
| `PLAN_CHANGED` | The plan, policy or journal changed. |
| `AGENT_CALL_UNSETTLED` | An agent call has an unknown result or cost. |
| `OPERATOR_PAUSED` | The operator requested a pause. |
| `NOT_STARTED` | The service ended before the mission began. |
| `NOT_ADMITTED` | Admission failed. Inspect `mission drift` for the mission. |

### After a crash or a shutdown

After a crash without a signal, the next supervisor can recover an eligible interrupted request once. This rule is independent of the shutdown setting. Expiry, changed rules, a pending pause, a start window or an unsettled agent call prevent automatic recovery.

After a service shutdown, the mission waits for the owner by default. Use `maestro autoresume` to inspect the setting and `maestro autoresume --mode ON` or `--mode OFF` to preview a change. Recording a change requires `--execute`. Turning it on also requires [a code typed in a terminal](../governance/README.md#decisions-with-a-typed-code). The setting applies to the current journal and policy.

With the setting on, a restart can continue the interrupted mission only when all of these conditions hold.

- The system reported a shutdown or session end and the computer or session restarted. Stopping the service alone is insufficient.
- The request is valid and the plan, policy, consent and agent limits still match.
- No question, review, unknown cost, uncertain effect, block or emergency remains.
- The mission has progressed since its last automatic return.

When the supervisor cannot establish these conditions, the mission waits. Check `setAside` and its `waits` reason. Shutdown detection requires systemd. A different boot ID or a change in the identity of the user’s systemd manager indicates a restart. The manager alone cannot prove a new login. The earlier observation used a simulated restart. A real shutdown remains unverified.

## Choose who takes the next step

`mission autonomy --mission ID` shows the mode of a mission and the next allowed step or the reason to stop. It writes nothing. It reads the policy, the agent limits and the revision once for all tasks, and refuses with `Stale mission policy` if the policy changed meanwhile. A command with `--execute` reads them again before each effect. `mission advance --mission ID --execute` takes that step, in the foreground.

| | `ASSISTED`, the default | `CONTINUOUS` |
| --- | --- | --- |
| Steps taken by one `mission advance` | One. A complete run or resume of the mission is one step | Repeats until something stops it |
| Accept a diff, settle a cost, take a decision | You | You |
| Raise a budget, a deadline, a scope or a permission | Never by the mode | Never by the mode |

A step starts or resumes the mission, prepares its [delivery](../delivery/README.md) or runs the checks of that delivery. No step puts a commit in your branch, in either mode. You do that with `delivery commit` and a new code that you type.

A finished mission has a delivery step when it has agent tasks and the opt-in names checks. The commit message is yours, so `mission advance --mission ID --file message.txt --execute` is needed for the preparation. A resume refuses a project that changed after the plan. Write the file before the plan, or after the mission finishes. The prepared commit stays in a private repository outside the project.

 A mission with agent tasks needs an approved request.

An unanswered diff or question holds its own task, the tasks that depend on it and later writers of the same resources. The others continue. An answered one counts as ready, and the next step applies your answer.

Preview the change with `--mode CONTINUOUS`. Then repeat with `--execute` in a terminal. It shows the whole plan and needs [a code that you type](../governance/README.md#decisions-with-a-typed-code). `--confirm DIGEST` from the preview is optional and has to match. The mode lasts 24 hours at most. `--mode ASSISTED --execute` returns to the default without a code. `CONTINUOUS` needs a stopped mission, so use `mission pause` first. `ASSISTED` is accepted at any time, also while this or another mission runs or when the agent limits cannot be read. It applies before the next step. `REQUESTED` means that the journal could not record it yet. The request stays valid.

Both modes stop for the same reasons. The mode, the state and the limits are read again before each step.

| Reason to stop | What to do |
| --- | --- |
| `PAUSE_REQUESTED` | You used `mission pause` while `mission advance` was between two steps. Nothing else started. The request ends with that command, so use `mission advance` again to continue. |
| `MISSION_PAUSED` | Check the stop origin and `resumeRefusal` in mission status before resuming. Earlier builds also used this label for other suspensions. |
| `MISSION_BLOCKED` | A pause can coincide with a terminal task failure. If `resumeRefusal` is `TASK_BLOCKED`, inspect the affected task and reconcile outstanding effects before planning a new mission ID. A recorded answer cannot reopen the mission. The chat bridge refuses new handovers, renewals, task reads and first returns. Use `agents release` for an open reservation. Earlier return receipts remain available under their existing access checks. |
| `MISSION_STOPPED_BY_SERVICE` | The supervisor suspended this mission. Check its `setAside` reason and any pending receipt before continuing. |
| `MISSION_INTERRUPTED` | The last run ended without a result. Follow [Check a mission before resuming](#check-a-mission-before-resuming). |
| `CHECKPOINT_UNSETTLED` | Check the checkpoint and receipts in `mission status`. A waiting mission cannot advance while the checkpoint prevents resumption. |
| `INTENT_NOT_APPROVED`, `INTENT_CHANGED` | Read `intent history --mission ID` and decide the request or its change. |
| `POLICY_CHANGED`, `LOCK_CHANGED` | The mission keeps the policy, agent limits, prompts, skills and plugins of its plan. Consent to other limits does not change that. See [Rules that change during a run](#rules-that-change-during-a-run). |
| `LOGIN_LEAKED` | The mission stops. Replace the exposed credential outside Squadron. Check `agents usage` and mission status. Settle any outstanding cost separately. Fresh consent cannot reopen the compromised attempt. |
| `UNRESOLVED_COST`, `CONSENT_MISSING`, `POLICY_DENIED` | The whole mission stops. Review each task and reason in `refused`. Settle costs or review the applicable policy and consent before continuing. |
| `REVIEW_DIFF`, `DECIDE` | Nothing else can run. Answer with `mission decide`, then use `mission advance` again. |
| `CHAT_WORK` | Only the task of an [editor chat](../adapters/README.md#tasks-for-an-editor-chat) is left. No mode does it for you, and `--wait` does not wait for it. |
| `COST_CEILING`, `OUT_OF_SCOPE`, `AGENT_UNAVAILABLE` | Only the tasks in `refused` are stopped, and nothing else can run. |
| `MESSAGE_NEEDED` | Repeat `mission advance` with `--file` and your commit message. |
| `CONFIRM_COMMIT` | The checks passed. Read the change and type the new code of `delivery commit --id ID --execute`. |
| `APPROVAL_REVOKED` | You revoked the approval of the last delivery, so it cannot be committed. Use `delivery prepare` when a new one makes sense. |
| `CHECKS_FAILED`, `DELIVERY_STALE`, `DELIVERY_DISCARDED` | The last delivery ended without a commit. Use `delivery prepare` when a new one makes sense. |
| `RESOLVE_CONFLICT`, `DELIVERY_REFUSED` | Nothing was prepared or checked. `refusal` has the reason. See [Delivery refusals](../delivery/README.md#refusals). |
| `DELIVERY_BUSY`, `RECONCILE_COMMIT` | Checks still run, or a commit was interrupted. Use `delivery status`, then `delivery reconcile` for the commit. |
| `MISSION_BUSY` | Another command holds the journal or this mission, and this step recorded nothing. Wait for that command, then use `mission advance` again. |
| `NO_PROGRESS` | The last step changed no task, so a limit still holds the work. Read `refusals`, or `vacancy` in `mission status`. |

### Continue after your answer

`mission advance --mission ID --execute --wait MINUTES` keeps the command open when it stops for `REVIEW_DIFF` or `DECIDE`. Answer in another terminal with `mission decide`. The mission then goes on without a new command. This is off unless you ask for it each time, and it needs `CONTINUOUS`.

- It waits 1 to 240 minutes, counted from its first stop, and continues 10 times at most. A step that already started can end after that time.
- While it waits it makes no agent call and does not hold the journal. Another `mission advance` of the same mission is refused. To end the wait use `mission pause`, return to `ASSISTED`, or press Ctrl+C in its terminal.
- It ends at every other reason to stop, such as a pause, a changed policy, an open cost or a finished mission. It also ends with `CALL_FAILED` when a call failed or was refused, with `MODE_ENDED` when `CONTINUOUS` no longer applies or was recorded again, with `TIME` and with `CONTINUATIONS`. `continuation.ended` has the reason. `next`, `refused` and `current` show the mission as it was at the end of the wait.
- If another command, such as `mission resume`, takes the mission just before the next step, it ends with `MISSION_BUSY`. If the policy file cannot be read, it ends with `POLICY_UNREADABLE`, status `BLOCKED` and exit code 2. In both cases it starts no other call.
- If another command holds the journal when a step that already began saves its result, the command ends with that error and exit code 1. A delivery then stays `CHECKING` in `delivery status`, and the result of its checks is lost. Wait for the other command, then use `mission advance` or `delivery check --id ID --execute`. The checks run again from the start. For a mission that stopped in the middle, follow [Check a mission before resuming](#check-a-mission-before-resuming).
- It never answers for you and never repeats a call without your `retry`.
- If you close the terminal, nothing continues. Your answer stays recorded, and the next `mission advance` uses it.

### Rules that change during a run

The plan fixes the policy, agent limits, prompts, skills, plugins and the request. When one of them changes or cannot be read, the run starts nothing else. At its next check it ends with an error and the mission is suspended with the reason `PLAN_RULES_CHANGED`, so its time budget stops. A change that is undone before that check has no effect. A running task ends first. If the change denies the action of a running local task, or the policy cannot be read, the result of that task does not count. It runs again after the resume, as after a pause, without another charge. An agent call that is already running ends, and its result and cost are kept.

`mission status`, `recovery watch` and `maestro doctor` show the reason, and `mission drift` shows the difference. While the policy cannot be read, only `recovery watch` answers. To continue, restore the planned version, repeat `agents allow` if the consent changed, and use `mission resume`. To keep the change, plan a new mission.

Three cases are not suspended:

- A change of the governance policy also ends the permission of a running `maestro serve` to write. It answers no more requests, starts nothing and leaves its mission `RUNNING`, which `recovery watch` reports as `STALLED`. The clocks of the mission and of its running task continue. Restore the policy soon, use `maestro stop` and then `mission resume`. A task that is past its own deadline ends the mission as `BLOCKED`.
- A change in the moment of the final verification can leave the mission `VERIFYING`. Restore the planned version and use `mission resume` to finish it.
- If the process dies before it records the stop, the mission stays `RUNNING`, its clocks continue, and the interrupted local task is charged as a new attempt.

A mission with a task that had already failed ends `BLOCKED`.

The mission falls back to `ASSISTED` when the mode expires, and when the policy, the request, a skill, a plugin or the agent limits of the project change. A mode in a restored copy or in a project directory that moved does not apply there. `current.reason` shows which case applies. Record the mode again to use it.

## Read what happened in a mission

`mission summary --mission ID` puts the recorded facts of one mission in order: what is uncertain, what is still open, the limits, the failures, the results and the decisions. Each line names the event that it comes from, and items that wait for you come first in their part. No model is used and nothing is written. `--json` gives the complete answer, with the fields named below.

- `OBSERVED` means that every record was described. `PARTIAL` exits with code 2 and `next` says why. `coverage.unknown` lists the records that this version only counts, so read those in the journal.
- The answer is private. Text that looks like a secret is withheld, but read the summary before you share it.
- `--max-bytes` sets the size, from 4096 to 65536. Items that wait for you are never left out, and `omitted` counts the others that did not fit. When there are too many, they appear in the short form `COMPACT`, with code, task and event. An answered task also keeps its answer and points to the decision event. If even that does not fit, the answer is `BLOCKED` and `next` says what to do.
- `--at SEQUENCE` shows the mission, checkpoint and decisions recorded by that event. The summary applies current access rules to the displayed advice. A recorded refusal or replacement suppresses the resume recommendation. If current permissions prevent recommending a resume, `TASK_RESUME_WITHHELD` keeps the answer and decision reference. Check `mission status` before acting. The authority checks permission again at execution.
- An unanswered task needs permission to preview that particular decision. If access is denied, `TASK_DECISION_WITHHELD` keeps the task and event without the question or choices. Permission to apply a recorded answer is checked for the whole mission.
- Changes in permitted guidance can make a saved summary `CHANGED` without a new journal event. In this case `changedAt` can be null. A saved summary cannot prove a previous grant. Hiding linked names or commits alone leaves the facts current. The check never prints those values.
- Use the Workbench and local service from the same build. This Workbench expects `mission-summary/8`. If the rules differ, refresh the client and check the installed build. A missing mission permission disables resume. On the next successful read, a revoked permission also disables an open confirmation. The service checks the command again.
- If the policy denies `git.read`, the commits read `NOT_ALLOWED`. The digests stay those of the whole summary, and a copy saved either way can still be checked.
- To check a copy, save the answer of `--json` in `.squadron/summary.yaml` and run `mission summary --mission ID --file .squadron/summary.yaml`. A copy saved as text cannot be checked, and the command then says so. Outside `.squadron/` a new file counts as a change to the project, and a planned mission then refuses to run. `CURRENT` means that it still matches. `CHANGED` and `RULES_CHANGED` ask for a new one. Any other answer exits with code 2 as well, and that copy must not be used.
- `--task TASK` shows only what [the agent of that task](../adapters/README.md#what-an-agent-is-told-about-its-mission) would be told.
- It describes the past. Use `mission status` for the next action and `mission handoff` to pass the mission to another session.

## Review the mission inbox

From the project root, run `squadron mission inbox` for a list of items that need your attention across permitted missions. Add `--json` for the same cards as structured data. The list records no answers and starts no work.

- Each card identifies the reason for the wait, the affected tasks and a command to inspect the item. For a held task, `mission decide --mission ID --task TASK` previews the current options. An answer already recorded can still require a resume.
- If policy prevents a project-wide Git comparison, a returned editor diff shows `COMPARISON_WITHHELD` and omits `accept`. The named task preview checks that mission's permissions separately.
- `DECISION_WITHHELD` means policy prevents the task decision. `RESUME_WITHHELD` means policy prevents the mission from resuming. A card with `resumeWithheld: true` can still offer `reject` when the task permits that answer. Recording it does not resume the mission.
- `DELIVERY_UNCHECKED` shows the last recorded delivery phase. The command could not check the current delivery. When `goesOnWithheld` is true, the command did not assess which tasks could start.
- The list shows up to 50 cards. `more` counts additional cards, `hidden` counts withheld missions and `unread` names missions the command could not read. If `moving` is true, read the list again before acting.

### Local inbox API

An authenticated Workbench session can request `GET /api/inbox` on loopback. Television sessions cannot use this route. The service checks session validity, project access and journal custody again after waiting for a source comparison. A pending comparison can set `moving` and withhold acceptance. A policy restriction can withhold acceptance even for a settled view.

The service uses recorded obstacles and delivery phases. Use the CLI to check current start and delivery conditions. A card grants no authority to resume work or accept a change. After a conflict or an unavailable reading, refresh the project view before making a decision.

In the local Workbench, open **Missions** in operator mode. **Waiting for you** shows up to five items initially. Expand the list to see the other returned items. Select a mission to clear the search and open its row. **Copy command** copies a read-only inspection command when the current card permits it. If the list is incomplete, changing or restricted, inspect the mission again before acting. The list is hidden when there are no items or gaps to report.

## Check the size of the context

`mission context --mission ID` measures what each open agent task would send, before the call. `mission plan`, `mission autonomy` and `mission advance` show the same alerts as `context`. `mission advance --execute` also prints them as one line on the standard error before its first step. In `CONTINUOUS`, later steps are not announced one by one.

| Size | Limit | At the limit |
| --- | --- | --- |
| `promptBytes`, your prompt file | 32,768 bytes | The call is refused |
| `files` offered to the agent | 40 | The rest is left out and counted in `omitted` |
| `bytes` of the list of those files | 16,384 bytes | The rest is left out and counted in `omitted` |
| `lessons` that will be sent | 6 | The rest is left out and counted in `lessonsOmitted` |
| `lessonBytes` of those lessons | 8,192 bytes | The rest is left out and counted in `lessonsOmitted` |
| `summaryBytes` of the [facts about the mission](../adapters/README.md#what-an-agent-is-told-about-its-mission) | 4,096 bytes | Older facts are left out and counted in `summaryLeftOut`. Your reasons for a new attempt stay until only constraints are left, and `summaryReasonsLeftOut` counts those without room. Constraints are never left out. If they alone do not fit, none is sent, and `summaryOmitted` says `TOO_LARGE` |

`NEAR` starts at 80% of a limit. `REACHED` means that a prompt is too large or that files, lessons or facts were left out. `inputBytes` is the whole text that the agent receives: the prompt, the list of files, the lessons, the facts about the mission and, with `proposals` on, the request to suggest one. It has no limit of its own. Lessons appear only when the opt-in sends them, and only those that the plan showed count.

| `status` | Meaning |
| --- | --- |
| `ALERT` | At least one size is near or at its limit. Exits with 2. |
| `UNKNOWN` | A size is missing or incomplete. `reason` in the task says why. |
| `BLOCKED` | The sizes are fine, but a call would be refused now. `blockers` in the task says why. Exits with 2. |
| `CLEAR` | The sizes are fine. It says nothing else: `mission advance` can still refuse, for example when a prompt changed after the plan. |

A task that starts from the work of others names them in `startsFrom`. Diffs that you accepted are counted. The others are in `notCounted` with the reason `DIFF_NOT_ACCEPTED`, because their files can still change the sizes. `mission plan` counts none, because no diff exists yet. With `reach: commit` the agent gets every file, and the files are not measured.

The command changes nothing in the project or the journal. To read the revision it makes a private copy in the Squadron data directory and removes it before it ends.

`last` shows the tokens that the program reported for the whole last call, with every turn. They do not show how full its context window was. No program tells Squadron that value, so `providerWindow` is always `UNKNOWN`. The content of the files is not measured either.

The plan fixes the prompt and the paths. To change them, plan a new mission.

## Hand a mission to the next session

`mission handoff --mission ID` shows a summary of the recorded state for the person or session that takes over. Use it before a session ends or its context is full. With `--execute` it writes one private file of at most 16 KiB in `.squadron/` and returns its path and digest.

The tasks that wait for you come first, in `waiting`. `answered` has your answer when no step has used it yet. The rest of the file has two parts. `summary` is the result of `mission summary` at the same `sequence`: the objective, the open work with what each task waits for, decisions, failures, open costs and results. The rest is about this moment: the reason and advice that `mission status` gives, the next step or the reason to stop, open receipts in `unresolvedCommands`, `externalEffects`, the mode and its expiry, the delivery phase, the time limit of the mission, a `mission advance` that is open in `openAdvance`, the status and alerts of the context sizes, and in `loops` the work that keeps ending in the same way. An open receipt comes before every step: `next.stop` is then `CHECK_COMMAND_RECEIPTS`.

- It starts nothing, records nothing in the journal and grants no permission. The next session still needs your consent and your answers.
- It leaves out prompts, diffs, logins, the text of lessons, file names chosen by an agent and the output of the delivery checks. It does have the cost of a failed call and the reason why a check failed.
- A text or path that looks like a secret or names a home directory appears as `WITHHELD`. Addresses and names of people are not detected. Text is cut after 280 characters, the advice after 600. Read the file before you share it.
- When the full summary does not fit, the short form goes in with the warning `SUMMARY_COMPACT`. Then `waiting` also has the question and the answers of each task, `blocked` has each blocked task with its reason, and `openCosts` names each call with an open cost.
- Without a summary the file is still written. `summary` is then `null` and `summaryReason` says why: `MANDATORY_LINES_EXCEED_LIMIT`, `NO_ROOM`, `SUMMARY_INCONSISTENT` or `RESTRICTED_CORE_RECORD`. It has the state, the checkpoint, `waiting`, `blocked` and `openCosts`. With `RESTRICTED_CORE_RECORD` it has only the reason. Use `mission summary` to look further.
- `SUMMARY_PARTIAL` warns that `summary` does not describe every record, and `OPEN_ITEMS_OMITTED` that open tasks did not fit. `summary.omitted` counts them. When a delivery is restricted, `delivery` says only `RESTRICTED` and its checks are not in `loops`.
- When the lists next to the summary are too large, refusals are left out first, then context alerts, `loops`, tasks that wait for you, blocked tasks and open costs. `omitted` counts each kind.
- Compare its `sequence` with `sequence` in `mission status`. If the number is higher there, prepare a new file.
- The same state gives the same file, reported as `UNCHANGED`. If that file was edited or is no longer private, the answer is `BLOCKED` with `HANDOFF_FILE_CHANGED` or `HANDOFF_FILE_MODE`, and the file is left as it is.
- Every fact belongs to one sequence. If another process records during the reading, it starts again, up to five times. Then the answer is `BLOCKED` with `PROJECT_RECORDING`, and no file is written.

It needs the policy actions `mission.inspect` and `handoff.export`. If the policy denies `git.read`, `revision` reads `NOT_ALLOWED` here and in the answers of `mission status`, `mission run` and `mission resume`. It is not a backup and cannot be imported. `handoff export` writes the complete journal.

## Check a mission before resuming

From the authorized project directory, replace `demo` with the mission ID.

```sh
squadron mission status --mission demo --offline --json
squadron checkpoint list --mission demo --offline --json
squadron session list --mission demo --offline --json
```

The local CLI and Workbench expose a read-only `continuity` summary. Its checkpoint sequence identifies the recorded cut. The journal may have advanced since that cut. An operator can use the following checks before requesting a resume.

| Checkpoint status | Operator action |
| --- | --- |
| `MISSING` | Normal during initial planning. For interrupted work, preserve the journal and investigate the missing checkpoint. |
| `UNSUPPORTED` | Keep the historical record for inspection. Review missing version, policy or budget information before planning further work. |
| `INCONSISTENT` | Stop and compare the recorded task partition, session, wave and budget against the journal at publication. |
| `STALE` | Reconcile later changes to the mission, session, graph, policy lock and charges. |
| `INTERRUPTED` | The writer stopped between a recorded transition and its checkpoint, and nothing else changed since. Confirm that no writer is active, reconcile the projections and resume explicitly. The supervisor keeps its claim held. |
| `CONSISTENT` | Check current permissions, source revision and outstanding receipts. The authority checks the live workspace again when admitting the command. |

`mission pause` needs the live executor of that mission and refuses otherwise. A refused pause does not stop a restarted supervisor from recovering a mission that it had claimed. A request left by an executor that died does not stop an explicit `mission resume`, which removes it once admission succeeds. It does stop automatic recovery. A supervisor that had claimed the mission stays `BLOCKED` and holds its queue, and `maestro doctor` reports `LEFTOVER_PAUSE_REQUEST`. Review the pause and checkpoint before an explicit resume. To keep pending work, see [service shutdown and recovery](#stop-the-service-or-cancel-the-queue). A request made while the mission is starting stops that start. If a separate `mission run` is starting while a `mission advance` of the same mission is alive, `mission pause` asks you to repeat it in a moment. The first request already stops `mission advance`. The repeated one reaches the run. The Workbench and the supervisor pause only a mission that they run themselves. They refuse any other, and they show no Pause button between two steps of `mission advance`. Use `mission pause --mission ID` in a terminal, which reaches it there. Each transition to running, paused, blocked or finished is committed together with its checkpoint. Taking over a crashed session is the one step that still precedes its checkpoint. After an interrupted terminal transition, a recovered queue claim remains held for review if its checkpoint is missing or inconsistent. A recorded `RUNNING` state can outlive its process. Check the current writer and actual progress. A control command may still be in flight. Inspect the original receipt before considering another action. A replay can return HTTP 200 with the original `REJECTED` outcome. A completed local run still needs evidence review. The summary cannot certify external outcomes, authorize automatic dispatch or verify an off-device backup.

### Mission drift alerts

`mission drift --mission ID` tells you, before you run or resume, whether an open mission still matches its plan. It reads the source again, so run it when you need an answer rather than in a tight loop. It covers missions in `PLANNING`, `RUNNING`, `SUSPENDED` and `VERIFYING`, and those that ended `BLOCKED` with the reason `WORKSPACE_DRIFT`. Any other state returns `ENDED` without alerts.

| Alert | What moved |
| --- | --- |
| `SOURCE_CHANGED` | The source revision or fingerprint, or the recorded inventory, differs from the plan. |
| `LOCKS_CHANGED` | A pinned skill, plugin or requirement changed. |
| `POLICY_CHANGED` | The policy or active profile changed, or no longer allows the mission to run or resume. |
| `CHECKPOINT_UNSETTLED` | A started mission has no consistent checkpoint. |
| `BUDGET_AT_RISK` | Less than 20% of the time budget is left with tasks pending, or none is left. |
| `TASK_BLOCKED` | A task is blocked, so the mission cannot resume. |
| `PAUSE_PENDING` | A leftover pause request stops a planned mission. |
| `COMMAND_UNRESOLVED` | An earlier request has no proven result. |
| `DELIVERY_UNRESOLVED` | A confirmed commit has no recorded result. |
| `SETTINGS_INVALID` | The documentation policy file is invalid. |
| `IMPORT_CUSTODY` | The project is a restored or imported copy in quarantine. |
| `AGENT_TASKS` | An agent call is still active in another process, or a prompt, agent setting or the agent opt-in changed after the plan. As a `WARNING`, `held` names each agent task that would wait and why, such as a request without a decision, missing consent, an exposed login, an open cost or a ceiling. Programs, logins, file selection and whether several accepted diffs apply together are only checked at the start of a call. |
| `REVIEW_LOOP` | As a `WARNING`, a task or check repeats a result. See [Repeated results](#repeated-results). |

Each alert gives the expected and observed values and a next step. `BLOCKING` means that a run or resume would refuse now. `WARNING` means that it can go on. The result is `ALIGNED`, `DRIFTED`, or `UNKNOWN` when something could not be read. Any alert exits with 2.

Without `--execute` the command only reads. With it, the result is written to `operations/drift/ID.yaml` only when it differs from the last one, so the record date shows when the result last changed, not when it was last checked. Recording is refused while a writer is active. An alert is information. It never pauses, replans or authorizes a mission, and `ALIGNED` does not replace the checks made at admission.

### Repeated results

`mission status` lists under `loops` the work that keeps ending in the same way. `mission drift` shows the same as `REVIEW_LOOP` while the mission is open. For a finished or blocked mission it answers `ENDED` without alerts, so read `mission status` there. The preview of `mission decide` shows it for the task before you answer.

| Kind | What repeats |
| --- | --- |
| `SAME_DIFF` | The last attempt of an agent task returned a diff that an earlier attempt already returned, or again no change. |
| `SAME_REFUSAL` | Consecutive attempts of an agent task ended with the same status, reason and failure. |
| `SAME_OBSERVATION` | Consecutive attempts of a local task observed the same unexpected value. |
| `SAME_CHECK` | The same check, with the same command, failed for the same reason in consecutive deliveries of the mission. |

It is reported when the number of equal results reaches `maxNoProgress` in the `loop` of the plan, and never below 2. The default is 2. `evidence` names the runs with their diff digest and your answers, the values or the deliveries. For `SAME_REFUSAL`, `filesDigest` covers the names of the changed files and how each one changed. Different digests under the same reason, such as `PATH_OUTSIDE_SCOPE`, come from different files. For `SAME_CHECK`, `deliveries` names the latest 10 and `repeats` counts all of them.

A request that went on by itself, for example with another provider, counts once, by its last call. A call that you cancelled, that a crash interrupted, that is still open or that has an unknown cost does not count, and nothing is listed for the task while it is the last one. A task whose last result you already accepted, rejected or sent back is not listed until it has a new result. `nextAction` mentions another retry only while you can still answer `retry`.

Limits of the comparison:

- Refusals and failed checks have to repeat in a row. A, B and then A again gives no warning. Only an equal diff is also found after a different one in between.
- A `maxNoProgress` above the number of attempts that the plan allows turns the warning off for tasks. It still applies to checks.
- Different diffs are not judged, even if you sent all of them back, because the journal does not say whether they are closer to what you want.
- Work repeated under another mission ID is not linked.

The report compares recorded results only. It never accepts, retries or stops a task and never changes a limit.

### Command receipts

`mission status` and most other readings answer while another process records. An answer with a `sequence` is true at that event, and newer events may already exist. A changed or damaged journal is still refused. `keptCopies` has `null` values if the project recorded at each of five attempts to count the copies.

`mission status` also shows `resumeRefusal`. It is `null` when the recorded mission can continue, or names the first obstacle: `MISSION_STATE`, `CHECKPOINT` or `TASK_BLOCKED`. An imported journal can hold an assigned or started task without its attempt. It also counts as `TASK_BLOCKED`, `waiting` shows it as `ATTEMPT_MISSING` without an answer, and the work needs a new mission. A first run of such a mission is refused too. A resume still checks the lease, open receipts, policy, workspace and budget.

A `CHECKPOINT` refusal also suspends new [editor chat work](../adapters/README.md#tasks-for-an-editor-chat). Recorded answers stay pending. Earlier return receipts retain their existing access checks. An `INTERRUPTED` checkpoint alone does not imply refusal.

The supervisor and the Workbench record each request to run, resume or pause a mission as one receipt in the journal. An open receipt blocks other work on that mission. `mission status` counts open receipts as `unresolvedCommands`.

| Receipt | Meaning | Operator action |
| --- | --- | --- |
| `PENDING` | The request is in progress, or its process ended before recording a result. | Wait for the lease to end, up to 30 seconds. The service that issued it then reviews it. |
| `REJECTED` | The request changed nothing in the mission. A rejected pause names what ended the run in `outcome`. | Send a new request if you still want the work. |
| `INTERRUPTED` | The run stopped before its result. The mission can be resumed and completed tasks are kept, unless a task is `BLOCKED`. The mission can still show `RUNNING`. | Run `mission resume` when you decide to continue. |
| `REVIEW_REQUIRED` | The run failed and the journal does not prove its result. | Check mission status and its checkpoint. Use `mission resume` only if `resumeRefusal` is `null`. |
| `CANCELLED` | An operator closed a receipt from an imported copy. Its result at the source is unknown. | Resume only if the source no longer runs the mission. |
| `FINISHED`, `SUSPENDED`, `BLOCKED` | The run ended in that state. | Follow the mission state. |

After a supervisor crash, start `maestro serve` again to recover the interrupted mission once. If a pause was requested before the crash, the supervisor does not recover it and holds its queue, as described above. Closing a receipt keeps the request. An admitted `mission resume`, or `maestro resume` for a `SUSPENDED` mission, supersedes it. To take it over yourself, wait for the lease to end and run `mission resume --mission ID --execute`. If the supervisor still holds the queue, check its reason before restarting. See [service shutdown and recovery](#stop-the-service-or-cancel-the-queue). The time between a crash and the resume counts against the task deadline and mission budget. A late resume can end as `BLOCKED`.

A mission that recorded a final state without its checkpoint, which only earlier builds can leave, keeps its receipt open. The journal does not prove that result. Preserve it and investigate before planning new work.

An open receipt that arrived with an imported copy never closes on its own, even if the copy shows a result. Use [`recovery settle`](../data-governance/README.md#import-custody) to cancel it after checking the source. The mission is not resumed.

Settle the queue before you return to an earlier build. Let running work finish or stop the supervisor, then check that `unresolvedCommands` is zero for each mission. Earlier builds treat an open receipt as blocked and cannot close it. The upgrade check also refuses a version 3 queue or any queue containing `setAside`. Use the current supervisor to reconcile pending and parked requests before switching versions. Never strip queue fields or delete the lock to bypass this check.

Stop legacy services before upgrading. Some earlier builds hold no lock. The Workbench requires a private directory and an empty, owner-only `.squadron/workbench.lock` with a single link. If startup reports contention, inspect the owning service and its socket. Preserve unexpected locks, keys and SQLite journal, WAL or SHM files for operator review. Never delete or replace a lock to bypass a refusal. Resume only after verifying exclusive ownership and resolving the cause.

Commands that write to the journal remember the projection files that they wrote or verified in `.squadron/projection-seals.json`. After an abrupt end, the last files can be missing from it. Later checks hash an unchanged file instead of parsing it again. Changed files always get the full comparison. The seal file has the same owner-only custody as the journal and is not authenticated. Delete it to force a complete comparison. The next `runbook reconcile` rebuilds it.

The paths in `runbook index` cover the whole journal, including earlier missions. The command requires `mission.inspect` across that scope. A denial for any one mission blocks the listing. After a successful `runbook reconcile`, callers with the same permission receive the full index. Otherwise the command exits successfully with `{"status":"RECONCILED","index":"WITHHELD"}`. The repair has completed. Do not repeat it to obtain the listing.

Use a single controlling writer. Exports are snapshots and edited YAML cannot overwrite history. For curated updates place a new record outside runbook in a reviewed .yaml file inside the target. Use runbook append --file proposal.yaml --execute. Keep its ID and increment metadata.version for permitted updates. Changes to immutable kinds need a new ID. This release supports squadron/v3 only. For future migration retain a complete old copy and validate a separately converted history before switching.

| Symptom | Response |
| --- | --- |
| Missing node:sqlite | Select Node 24 with nvm before installing and invoking the CLI |
| Missing local database | Inspect whether the directory is new or has existing event YAML |
| Lease busy or stale sequence | Wait for an active operator or expiry, reopen and reconcile |
| `PROJECT_RECORDING` in `mission context`, `mission summary --task` or `mission handoff` | Another process recorded at each of five attempts, so the answer could mix two moments. Repeat in a moment |
| Workspace drift | Inspect changed and excluded sources and review the baseline again |
| Mission `BLOCKED` with reason `WORKSPACE_DRIFT` | The project changed while the mission ran. Restore it and resume before the mission deadline. After it, plan a new mission. You can also discover and plan a new mission to keep the change |
| Large inventory or scan budget | Narrow the product root and review additional exclusions |
| Blocked route or verification | Inspect reasons and missing observations, use an approved independent handoff |
| Listener denied | Request local sandbox loopback permission, never expose a public binding |
| `Conflicting projection` with the advice to reconcile | The file holds the version before the last recorded one, as when a process stops during a write. Run `runbook reconcile`, then `runbook validate`. It writes the file again from the journal and changes no event |
| `Conflicting projection` without that advice | The file was edited, or the journal lost events. `runbook reconcile` refuses it. Preserve `.squadron` and `runbook` and compare a trusted copy |

See [HTTP](http.md), [portal](portal.md) and [security](../security/README.md).
