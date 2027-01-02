# Local Workbench v1

This is a private, Linux-tested development interface for a single trusted operator. Open the Workbench only in a reviewed checkout. Anyone with the active pairing file can obtain operator access. Do not attach the key to a ticket or send it to a guest. Review the journal before resuming a suspended mission.

## Start or recover

Use Node 24.22.2 and npm 11.19.1. Build from the source root with the two checked-in lockfiles. Dependency installation requires access to approved packages or a populated local cache. Runtime operation requires no provider, hosted account or remote service.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm --prefix apps/workbench ci --ignore-scripts --no-audit --no-fund
npm run build
npm run build:ui
CLI="$PWD/dist/cli/index.js"
node "$CLI" doctor --json
node "$CLI" ui --local
```

Use an initialized project as the working directory for the last two commands. A new project needs reviewed adoption through setup or explicit init. A reviewed existing portable runbook without a local database needs `runbook restore --execute` in a fresh workspace, then a reviewed `recovery release`. Do not initialize over existing history. See [operations](../operations/README.md).

Open [the local Workbench](http://127.0.0.1:4350) and select `.squadron/workbench.key` from the project directory. Show hidden files with Ctrl+H on Linux. See [the earlier Control Center](#the-earlier-control-center) for its command and key. Sign out to close the paired session. Stop the owning foreground process with Ctrl+C. The service removes the unchanged key it owns. After an abrupt exit the service must acquire the private, empty Workbench lock before replacing an eligible orphan key. An unsealed legacy key must predate the last boot by more than a minute. If the lock, a SQLite side file or the key prevents startup, preserve the files and inspect the previous service and its socket. See [lock recovery](../operations/README.md). A second project needs a separate working directory and port. Environment shows authorized workspace membership. It does not redirect commands into another repository.

## The earlier Control Center

The Workbench replaced the Control Center page. Nothing is migrated, because both read the same journal.

- `control-center start` and `start` still work. They open the Workbench on the port that they used before: `--port`, then the saved `port`, then 4320. The answer has a `notice`. Use `squadron ui` from now on, on port 4350 unless you pass `--port`.
- Pair with `.squadron/workbench.key`. No new `center.key` is created. One that an earlier version left behind is never read, changed or deleted. Remove it yourself after you confirm that no earlier service is running.
- One Workbench runs at a time in a project, so `control-center start` and `ui` no longer run together.
- From a source checkout, both commands need `npm run build:ui` once. A package contains the page, unless it was built with `--cli-only`.
- To go back, install the earlier version. It reads the same journal, settings and policy.

## Keyboard and views

Open the [task room](http://127.0.0.1:4350/#squad-room) after pairing. Use Full screen to expand the workspace and Esc to return. Browsers without native fullscreen can expand within the tab. Use Grid list to inspect tasks with the keyboard. The globe changes language. The adjacent icon selects the theme. Search, project details and confirmation open on the side or at the bottom on a phone. See the [interaction contract](interaction.md).

## Operating contract

- Only `GET /api/health` and generic assets are public on loopback. Health includes the service status and a `page` fingerprint of the public files loaded at startup. Restart the service to pick up a new build. Pair with `POST /api/pair`. The browser sends a short JSON object with the local key over the same origin. The service checks Host, Origin, loopback address, request budget and the action header. The session expires after 30 minutes. A television session can last longer, as described below. The application keeps its token in memory and sends it using the `Bearer` scheme. All API responses specify no-store.
- Use Ctrl+K or Cmd+K for page, specification, task and source search. Use **Environment → Display and device** for compact layout or reduced navigation. Profiles prioritize presentation. They grant no additional access. Presentation mode is still a local owner session. Avoid projecting confidential content. Layout changes are session-local. The bell counts the missions with an alert and opens Activity.
- `GET /api/workbench` projects allowed views and a snapshot sequence. A visible page reads it again six seconds after a response, so it can show that the operator stopped the service. A hidden page asks nothing and marks its data as old on return. A page can receive an acknowledged update before the shell refreshes. Use the local sequence of that operation. Without a connection, the page keeps the last data, shows its growing age, disables actions and says whether the service was stopped, does not answer or is degraded. Only an expired session or an access that the policy denies requires pairing again, and the page says why. A 409 on a read means that the service could not read now: the page stays, says why and tries again. If the service cannot read the policy, the page marks the view as stale and drops it one minute after the last trusted snapshot. After a long suspension it covers the old view until the service replies. A backward clock jump during policy uncertainty can shorten the deadline. A fresh authorized view restores the page. Pairing stays active, and the page can keep edits, the key of a planning item or sprint and a pending failure reference. Check the current target before submitting again. A refused action shows its reason, and a panel with a field keeps what was typed. Refreshing never retries a write.
- Each task in that answer can also have `since`, when it entered its state, `blocked`, why it is blocked, `waits`, who or what it waits for, and `checks`, how many results passed and failed. They come from the journal and are codes, task names, times and counts, never recorded text. A missing field means that the journal does not say, or that it does not apply. `REVIEWER` means that a diff waits to be read, today by the operator. For a task of an editor chat, `CHAT_OFFERED` records a task waiting for a copy. Check `mission status` for blockers before using `agents chat`. `IN_EDITOR` records a hand-over and may remain visible after expiry. `checks` of a `DELIVERY` count for the whole delivery, so do not add them across its tasks. Compare `since` with `at` of the same answer.
- **Environment → Access and limits → Sign out every session** ends all sessions of this service through `POST /api/logout-all`, after a confirmation. All open pages must pair again and live sharing stops. A running mission continues. The page says whether the service confirmed. After too many requests nothing ends and the page says so. Anyone with the pairing file can pair again until the service stops.
- A television can have its own session, which only shows the room. `POST /api/tv` with `{"action":"start","hours":12}` starts one from a paired session, for 1 to 12 whole hours. The new token replaces the session that asked, so that page can no longer act or read anything else. The television can send only `GET /api/tv-view` and its own `POST /api/logout`. Any other route answers 403. The view has the ID, state and attempt limit of each mission, the names, areas and titles of the squad, and the ID, state, action, role, owner, person, area, prerequisites, active time and attempt of each task. When the service knows them, it adds the time of the last change, a code for what blocks or holds the task, and the number of checks that passed and failed. The names and titles of the squad are its only free text. It never has paths, commands or commits. It needs every permission of the room on each request. An optional `"code":true` records that the owner allows this screen to show the code being written. It is off by default, cannot change later and ends with the session. This version sends no code in either case. Nothing renews the session. At most three exist at a time, only in memory, so a restart of the service ends them all.
- **Environment → Access and limits → Televisions** lists them and ends one or all at once, through `POST /api/tv` with `{"action":"end"}` and an optional `id`. It also works while actions are off. **Sign out every session** ends them too. The next request of an ended television gets 401. The last picture can stay on its screen until that request.
- `GET /api/replay?after=0` reads up to 100 redacted events. Future cursors return 409. Timeline controls move only the playback cursor. `squadron events replay --after 0` uses the same reader. There is no direct record or file API.
- `GET /api/summary?mission=ID` gives the result of `mission summary --json` for one mission, in at most 16,384 bytes, or 65,536 with `&size=max`. No other form of the address works. Each request needs `mission.inspect` for that mission, also when the service still has the last answer in memory. An unknown mission returns 404. It records nothing. If the policy denies `git.read`, the commits in it read `NOT_ALLOWED`, and its digests stay those of the whole summary.
- **Environment → Squad** gives the squad a name, 1 to 12 members with a name, a preferred area and a free plate title, and the title of the person who operates. `squadron squad show`, `squad set --file FILE.yaml` and `squad draw` do the same in the terminal, with the permissions that the page needs, and record only with `--execute`. Each draw gives other names, so save the preview in a file and use `squad set` to record it. Names and titles cannot have invisible characters or more than three marks on one letter. It is presentation: no permission, route or decision reads it, and a plate title says nothing about capability. Until someone saves, the names are calculated from the first event of the project and nothing is recorded. A save is one journal record, `operations/squad/identity.yaml`, so exports, backups, restores and updates keep it. It needs `report.write`. `POST /api/squad` takes `{"action":"save","version":N,"squad":{…}}` and answers 409 if the version is old or another program runs a mission. `{"action":"draw"}` only returns names.
- In `GET /api/workbench`, `squad` has the members and where each one is, and each task has `person` and `area`. A task gets a person when it starts and keeps it. If it stopped, it can get another person when it goes on. Two running tasks of a mission never share a person, so a squad smaller than the limit of simultaneous tasks can leave one without anybody. `area` comes from the paths that the plan declares, and is `null` if no area has more than half of them. `program` and `model` appear only for a recorded agent run. The model is the requested one until the run reports another.
- If the project policy denies `git.read`, the page still opens. The Git page, the commit of the project and the backup summary read "Not allowed by the project policy". A backup covers Git too, so its summary needs the same permission. A denial of any other reading still withholds the whole snapshot.
- `POST /api/action` reuses Maestro operations. Request IDs and sequence guard against duplicate or stale actions. Review a pending operation before retry. Generic runbook append cannot replace managed records. Web policy restrictions accumulate with user and project settings. A changed profile requires restart. Prior releases can have a different policy hash. Preserve earlier binaries and backups, restore only under a matching reviewed policy in isolation and plan migration separately.
- Sharing is absent by default. For a **synthetic disposable project only**, use `ui --live` and the paired owner controls while the independently built loopback relay and guest UI run on ports 8787 and 8789. Preview the count fields, scope, maximum viewers and lifetime, then explicitly start. Deliver the invitation and code separately. The challenge authenticates an invited connection. It establishes no named identity. Owner sign-out or expiry ends the room. Stop sharing and close the service after testing. Remote commands, production, private data and public hosting are blocked. Do not infer audited end-to-end security from development channel tests. See the independent relay repository for its deployment blockers and provider metadata limitations.
- **Export to another session** writes the whole history. The button is disabled if the policy denies `git.read`, `handoff.export` or `data.export`, or if the data policy requires encryption. A direct request is then refused with 403 before anything is recorded.

## Surfaces and ownership

Review the UI SDK exported as `@vectorplane/squadron/ui-sdk`, [surface schema](../../schemas/workbench-surface.schema.json) and [registry](../../config/ui). The build pins every local manifest by digest. New bundled routes require code review, a schema-valid manifest, the permission check, route dependency order, a matching pin and browser observations. Components cannot open a shell, select an arbitrary script or relax the API's policy. Community visual bundles remain unavailable. A UI surface has no plugin execution privileges. The canonical plugin engine retains responsibility for activation and quarantine.

The menu has five entries. Search (Ctrl+K or Cmd+K) opens every other page, by its name or by the name of a table in it.

| Entry | Address | Source, role and flow | Limit or recovery |
| --- | --- | --- | --- |
| Missions | #overview | Missions that need the operator come first. Open a mission by its name to see its summary: what needs you, the next step and, closed below, the details. Tasks and limits stay closed after it. Plan a mission, run, pause, resume, mute the alert of a failure or export the work to another session. Each one opens a review first. | The record decides which action a mission offers. **Mute alert** stops one alert. It never repairs or resumes a mission. The summary says when it was checked. A new version of it waits for **Show the new one**, except when the project now withholds part of the text on the page. That version replaces it when it arrives and says so. Re-read the journal after a conflict. |
| Plan, Tasks | #tasks | Every task of one mission, in the column of its recorded state. A card moves when the service reports another state, about two seconds later. When the service reports why a task waits or stopped, the card says it in words, with the name of the task that comes first when there is only one. A reason that the page does not know is shown as another reason. A card has the area of its task in bold and, after the task starts, the name of the squad member. An area that is not bold is only the one that the member prefers. Open a card to read what is recorded about the task, and go from there to its mission. After an agent run, that includes the program and the model. The model is the one asked for until the run reports the one it used. | Reading only. The times count from what the service reports. When the service does not say when a state began, they count from what this page saw. |
| Plan | #pipeline, #agile | [Planning](../planning/README.md) owns versioned work items and sprints. Create, edit, move, import reviewed JSON and inspect prerequisites, capacity and recorded measurements. | Lists and buttons are keyboard alternatives. Formal verification needs independent evidence. No tracker sync. |
| Room | #squad-room | Latest task records supply stations and roles. Rotate, zoom, reset, select a station, expand the scene or switch to the grid list. | At most 12 stations per page. A task is not proof of a different agent or ongoing work. The same session can own several tasks. No invented meetings or elapsed time. |
| Activity | #activity, #replay | Alerts and the latest 50 events. Replay reads the whole local history with a cursor. | Gap indicators and scoped refresh. No execution on seek. |
| Environment | #environment | Installed tools and Refresh inventory. Closed below them: project and workspace, display and device, access and limits, skills and plugins. | A version marked Unverified is a hint from package metadata. Installation does not imply authorization or availability. Unreported tokens and money are unknown. |

| Only by search | Source, role and flow | Limit or recovery |
| --- | --- | --- |
| #observatory and #engineering-lab | Local sessions, recovery points, harness and evidence records. | No browser-triggered external runs. |
| #knowledge and #docs | Version coverage, document source metadata, SPEC, ADR and build records. | Publication remains an independent explicit operation. |
| #sentinel and #git | Policy evidence, approvals and read-only counts via Git adapter. | No raw patches or mutating Git controls. Missing Git is reported. |
| #academy | Profile prerequisites and recorded extensions. | Minimum grades are requirements. No automatic graduation. |
| #exchange | Local [Exchange](../exchange/README.md) metadata, package details, permission requests, source, trust, registry status and author command preview. | Verify and plan from the terminal. No browser installation, telemetry, ratings or public index. |
| #sharing | Only with `--live`. Authorized preview and owner controls. | Guest access is a different application. No automatic pairing or login. |
| /gallery/, /downloads/, /exchange/ | Static examples, source instructions and public catalog availability. | No project queries, tracking or unverified release links. Gallery is synthetic. |

Earlier addresses still work: `#architecture` and `#missions` open Missions. `#settings`, `#infrastructure`, `#finops`, `#projects`, `#runtimes` and `#extensions` open their part of Environment. A page or part appears only while the policy allows its surface.

## Design and implementation notes

The project [baseline](../../DESIGN.md) records source ownership and measured values. The kit generator reads local token data. Run `node packages/workbench-kit/generate.mjs` from the root only when intentionally updating the kit after review. Preserve the official mark, compare hashes across distributions and bump the kit before exchanging a new tarball. Shell navigation uses the bundled surface list. Static entry pages hold no project model. The 3D module imports Three on demand. Original geometry, keyboard selection, on-demand rendering, bounded pixel ratio and small-scene shadow limits avoid continuous GPU activity. No external models or textures. Colors supplement visible status text.

| Decision | Pattern and reason | Rejected alternative |
| --- | --- | --- |
| Operator API | Facade over existing state and permission proxy per command | Duplicate local scheduler |
| Planning | Commands and explicit state transitions bind versioned decisions | Browser-authoritative board moves |
| Exchange | Filesystem adapter, resolver and staged trust checks reuse canonical engines | Self-declared publisher authority |
| Visual registry | Composite navigation and lazy static adapters keep data IO separate | Importing user scripts at runtime |
| Live | Per-service lifecycle, room mediator and isolated connection states | Persistent project server |
| Delivery | Native package adapters wrap the same verified tree and block promotion | Treating a local checksum as publisher identity |

See [source ledger](references.md), [independent observations](verification.md), [release engineering](../release-engineering/README.md) and [accessibility evidence](delivery.md). Complete assistive technology evaluation, visual comparison with a sanctioned running dashboard, hardware performance, external host access, signing and independent security approval remain pending.

## Watch an observer work

Use a fresh, initialized disposable project. From the source root, set `CLI="$PWD/dist/cli/index.js"` and copy [room-watch.yaml](../../examples/workbench/room-watch.yaml) to the disposable directory before discovery. In that directory run the following commands. Leave the server running.

```sh
node "$CLI" discover
node "$CLI" mission plan --mission room-watch --file room-watch.yaml
node "$CLI" ui --local --port 4377
```

Pair the browser with this instance and open [the room](http://127.0.0.1:4377/#squad-room). In a second terminal in the same disposable directory with the same absolute CLI path run `node "$CLI" mission run --mission room-watch`. The two timed observation windows last 15 seconds each. All five stations belong to one local observer session. A moving dial denotes a confirmed operation. No AI provider runs. Once complete, retain the result and use a new mission ID for another observation. Rebuild and restart the local service when updating from an older snapshot API.
