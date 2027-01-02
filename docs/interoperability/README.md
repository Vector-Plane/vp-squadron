# Local interoperability

Keep your IDE. Keep your AI. Upgrade your engineering.

Use one trusted, adopted product root per service. The CLI runs on the machine with the workspace and the SQLite journal. Neither a remote browser nor an installation record gives the daemon authority to control native editors. A local operator can manage the deterministic Squadron executor and continue work through files without granting any model access.

## Start, pair and stop

From the Squadron source checkout, build once under Node 24 and save the absolute CLI path. In each adopted product, start a foreground service. A POSIX account with an operator-owned, non-group-writable and non-world-writable .squadron directory is required. The HTTP service has been exercised on Linux. Windows ACLs are not supported and Windows startup fails closed.

```sh
npm ci --ignore-scripts
npm run build
npm --prefix apps/workbench ci --ignore-scripts
npm run build:ui
CLI="$PWD/dist/cli/index.js"
cd /path/to/adopted/product
"$CLI" host discover --dry-run
"$CLI" host discover
"$CLI" ui
```

Use the exact local address printed at startup, normally [127.0.0.1 on port 4350](http://127.0.0.1:4350/). Select **.squadron/workbench.key** on that page only. Use Ctrl+H in a Linux file chooser to show hidden directories. Never copy this file into a report, archive, Git index, other application or chat. Keep the entire private state directory inaccessible to other users and outside source distribution. The key is generated for this process, written exclusively with mode 0600 and retained until shutdown. The browser keeps a random 30-minute session in memory. Reloading requires pairing again. Signing out ends that browser session. A new listener receives a fresh key.

Use Ctrl+C or SIGTERM to stop this specific process. There is no autostart or network shutdown method. The service removes its own unchanged key on orderly shutdown. After an abrupt process loss, verify that the earlier service is gone, inspect the private file and move that stale file to restricted storage with operator authorization. Do not overwrite another running service's key. Inspect pending operations and the latest journal before resuming. Replay never repeats control commands. Access by another local process with your user privileges remains outside this protection boundary.

## Operate the workspace

The [Workbench guide](../workbench/README.md#surfaces-and-ownership) describes the five entries, the search and the addresses. Addresses of the earlier Control Center, such as #missions, #runtimes and #settings, still open the matching page. Use the CLI for custom graphs and for activation and lifecycle changes. The page cannot sign grants or approve releases.

Use Tab and Enter for navigation, / to focus the row filter and Escape to clear it or dismiss a dialog. Tables scroll independently on small screens. The theme switch affects the current page only. The display polls every six seconds while visible. A failed request marks the connection stale. Check current state again before retrying a mutation. Some synchronous local operations can delay polling or a pause request. Cooperative pause takes effect at the next supported boundary. Running a blocked or drifted task may require a new plan.

## Inventory and access changes

The journal cursor tracks committed changes. A launcher can disappear or a sibling can move while that cursor stays fixed. **Installed tools** and **Harness** use the latest successful local snapshot. Installed tools marks version hints from package metadata as unverified. Harness checks five files for a template match. Check health, authorization and execution evidence separately before assigning work.

On narrow screens each inventory entry puts the name and detection result first. Scroll down for identity, permissions or available operations. To filter the view, press **/** and type a name. **Escape** clears the query. When inventory changes, the Workbench keeps the filter and the focused table region. Confirm **Refresh inventory** only if you want the service to append a private observation.

If a snapshot request loses access, the browser clears the workspace, including the filter and any open confirmation. On a policy denial it also requests session termination. If logout cannot be confirmed, the service session may remain until expiry or service shutdown. Review policy locally before pairing again. Inspect the journal for commands already sent. Disconnecting the browser does not cancel work. A transient connection failure marks the current view stale and disables confirmation until a fresh snapshot arrives.

## Discovery, adoption and handoff

```sh
squadron host list
squadron host inspect --id node
squadron host doctor
squadron host capabilities
squadron host conformance
squadron runtime health
squadron harness discover --dry-run
squadron harness list
squadron harness inspect --id application
squadron harness plan
squadron harness report
squadron session list
squadron session list --mission example
squadron session export-handoff --id transfer-01
squadron session export-handoff --id transfer-01 --execute
squadron session resume --mission example
```

Use the mission filter to list only sessions belonging to that mission. A permitted filter with no matching sessions returns an empty list. The aggregate listing requires permission across missions. The MCP server opens an existing journal read-only and checks policy before listing or calling tools. Reconnect when its sequence changes.

Host discovery checks a finite set of candidate names in at most 256 absolute PATH directories. Candidate fingerprints cover location and file metadata, not code signatures or executable content. No discovered binary is executed. Only the running Node process supplies a verified version through process metadata. For the system VS Code launcher on Linux, matching product and package metadata supply an unverified version hint. The Antigravity agy executable is a metadata candidate only. No login, keychain, account, credit, IDE process, extension, model or proprietary protocol is probed. The generic agent command can be unrelated. Metadata indicates only a candidate. The [TypeScript adapter contract](../../src/hosts/discovery.ts) exposes probe, description, diagnostics, validation and reconciliation. Native start, pause, resume and cancellation return UNSUPPORTED. Use `session resume --mission ID --execute` for a supported Squadron checkpoint. `session cancel` is deliberately blocked.

The application descriptor inspects the exact product sibling name, bounded package and lock metadata, catalog and selected source hashes. A template match covers five inspected files, not all behavior, installed dependencies, host authentication or target identity. Review the sibling before invoking its own [HTTP workflow](../operations/http.md). The control plane never launches an arbitrary sibling npm script. Evidence from a project is not proof of a new run. A missing or changed descriptor leaves previous journal entries intact.

Choose one applicable repository pointer. Preview it, inspect the exact region and scope, then apply only with authorization. Use `--id claude` for CLAUDE.md or `--id repository` for AGENTS.md. This changes repository instructions only and does not configure native MCP settings or hooks.

```sh
squadron host configure --id repository --dry-run
squadron host configure --id repository --execute
squadron host rollback --id repository --dry-run
squadron host rollback --id repository --execute
```

The managed region is appended after existing UTF-8 instructions. An unmanaged pointer or divergent file blocks replacement. Rollback checks both hashes and exact suffix, then restores the original prefix or removes a file created solely for this pointer. No prior content is stored in YAML. Stop unrelated writers. A concurrent hostile editor is outside the lease boundary. After interruption review the recorded APPLYING operation and repeat its original command with the same inputs only after confirming the current digest. Take a private backup before adoption. No global configuration is changed.

## Protocol and safety

The listener binds IPv4 loopback only and rejects mismatched Host and Origin. There is no cross-origin access allowance. JSON POST requests require the exact service Origin and X-Squadron header value 1. The client posts the key to `/api/pair` and keeps the returned session token in memory. Protect all request headers and responses from proxy logging. GET /api/health reveals only the service mode: `READY`, `DEGRADED` or `STOPPING`. A paired session receives the reason and the next step with status 503. Low disk space keeps reads available and refuses actions, including the removal of a sharing participant. `stop` always works. A replaced journal requires a restart. After one stop signal, a running mission finishes and an open page has up to seven seconds to show the stopped state. A second signal ends the service at once, and an open receipt is reconciled at the next start. Startup requires mode 0700 on `.squadron` and 0600 on its journal. GET /api/state optionally accepts a numeric after cursor and returns a bounded 50-event tail plus current summaries. GET /api/extensions returns curated fields. Both endpoints require the session token in the `Authorization` header using the `Bearer` scheme. POST /api/logout invalidates that session. POST /api/logout-all invalidates every session of the service, stops an active sharing preview and returns how many ended. A mission that already runs continues. The pairing file stays valid until the service stops, so protect it too.

POST /api/action accepts an action, unique client id, current integer sequence and a mission ID for plan, run, pause and resume. Refresh and handoff omit mission. Unknown fields and stale requests fail. Recorded operations bind their identifier to a payload digest. A pause request requires the active Maestro lease in this process. The writer records the decision, command key and cooperative outcome. Use the owning CLI for external runs. PENDING or REVIEW_REQUIRED means inspect actual effects before considering another command. Sessions are capped at 12. Limits are 180 requests and ten pairing attempts per minute per listener, 24 connections and 2 KiB action bodies. All browser assets ship in the package, with restrictive CSP, no remote telemetry and no browser storage. Treat the journal as private. Keep the machine trusted and never tunnel the listener to a public network.

## Compatibility and evidence

| Candidate | Observed in Linux disposable run | Proven scope |
| --- | --- | --- |
| Node 24.22.2 | Verified running process | Local dashboard, deterministic observation and journal handoff |
| Claude, Hermes, code | PATH candidates | L0 detection only. Identity, authorization and health unknown |
| Cursor, codex, gemini, idea, windsurf | No PATH candidate during observation | Native behavior untested |
| Repository files | Managed region reapplication and rollback on synthetic AGENTS.md | File workflow only. No verified native editor load |
| ACP or managed model invocation | No approved endpoint. The experimental CLI [agent run](../adapters/README.md#experimental-agent-runs) is separate from this service | BLOCKED |

In the local Chromium observation the operator paired, opened a task, started a real three-task plan and inspected four checkpoints after completion. All thirteen routes fit the document width at 320 pixels after correcting task layout. This does not establish assistive technology or cross-browser conformance. Axios evidence covers HTTP separately. No native host earned managed or governed orchestration status from this inspection.

References include [AGENTS.md](https://agents.md/), [Claude memory](https://code.claude.com/docs/en/memory), [VS Code tools](https://code.visualstudio.com/api/extension-guides/ai/tools), [ACP](https://agentclientprotocol.com/get-started/introduction), [Node HTTP](https://nodejs.org/docs/latest-v24.x/api/http.html), [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and [Fetch Metadata](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Site). The supplied Hermes address redirected during research. No adapter support was inferred from that redirect or from the [historical Cursor announcement](https://cursor.com/blog/cli).
