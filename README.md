# <img src="packages/workbench-kit/mark.png" width="36" height="36" alt="VectorPlane"> Squadron

![Illustration of a local Squadron mission](assets/squadron-banner.webp)

**Keep your IDE. Keep your AI. Upgrade your engineering.**

VectorPlane Squadron is a local-first engineering workbench that runs **alongside your editor and AI assistants**. Plan a task on the Kanban board, write code with your usual tools, then return to Squadron to review the evidence and decide what comes next.

<p align="center">
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/claude-code.svg" width="133" height="32" alt="Claude Code"></a>
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/codex.svg" width="93" height="32" alt="Codex"></a>
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/cursor.svg" width="96" height="32" alt="Cursor"></a>
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/gemini-cli.svg" width="119" height="32" alt="Gemini CLI"></a>
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/github-copilot.svg" width="146" height="32" alt="GitHub Copilot"></a>
  <a href="#extensions-and-hosts"><img src="assets/badges/brands/grok.svg" width="84" height="32" alt="Grok"></a>
</p>

You can use any of these tools independently. No native integration is required. Your mission journal, checkpoints and evidence stay local. [See which tools Squadron can detect](#extensions-and-hosts).

[**Product page**](https://vector-plane.github.io/vp-squadron/) · [**Quick start**](#quick-start) · [**Workbench**](#workbench) · [**Runbook**](#runbook) · [**Releases**](#releases) · [**CLI reference**](#cli-reference) · [**Contributing**](#contributing)

> **Development preview** · [Published releases](https://github.com/Vector-Plane/vp-squadron/releases)
>
> Build from source with Node.js 24.14 or later in the 24.x line. Linux x64 is the locally exercised platform. No paid model, cloud account or IDE extension is required. The [Community License](LICENSE.md) permits internal business use and restricts commercial redistribution.

## Feature status

✅ Checked in local Linux builds · 🟡 Partial or awaiting verification · ⬜ Planned

[Quick start](#quick-start) · [Contents](#contents)

<details open>
<summary><strong>Missions &amp; execution</strong></summary>

### Maestro & Orchestration

| Planning | Execution | Review |
| --- | --- | --- |
| 🟡 Mission planning | 🟡 Pause and resume | ✅ Review coverage summary |
| ✅ Dependency graphs | 🟡 Parallel task dispatch | 🟡 Independent review gates |
| 🟡 Mission simulation | 🟡 Automatic capacity refill | ✅ Review loop detection |
| ⬜ Free Flow mode | 🟡 Autonomy controls | ✅ Mission drift alerts |
| 🟡 Agent tasks in missions | 🟡 Operator answers for held tasks | ✅ Protected paths in agent results |
| 🟡 Agent tasks from accepted code | 🟡 Local commit delivery | 🟡 Local commit revert |
| ✅ Request approval before agent tasks | 🟡 Delivery history | ✅ Interrupted commit alert |
| 🟡 Mission summary for agents | ✅ Typed codes for owner decisions | 🟡 Refusal reason for later attempts |
| 🟡 Answered tasks in mission summaries | 🟡 Mission inbox CLI | 🟡 Local inbox and project comparison |

### Kernel & Architecture

| Authority | Storage | Structure |
| --- | --- | --- |
| ✅ Project authority | 🟡 Local mission journal | 🟡 Architecture fitness checks |
| 🟡 Command authorization | 🟡 Runbook reconciliation | ✅ Module dependency checks |
| ✅ Read-only MCP server | 🟡 Journal consistency checks | ✅ Architecture decision records |
| 🟡 Kernel and CLI status freshness | 🟡 Paged journal reads | 🟡 Concurrent runbook reads |
| 🟡 Runbook index permissions | 🟡 Safe file replacement | 🟡 Runbook index size limit |

### Autonomous Execution Fabric

| Scheduling | Supervision | Recovery |
| --- | --- | --- |
| 🟡 One-time UTC scheduling | 🟡 Supervisor drain | 🟡 Missed-start diagnostics |
| 🟡 Task scheduling | 🟡 Foreground supervisor status | 🟡 Local writer retries |
| 🟡 Recurring schedules and skip reasons | 🟡 Independent watchdog | 🟡 Stall detection |
| 🟡 Unserved schedule alert | ✅ Full disk notice | 🟡 Agent lease monitoring |
| 🟡 Expired request handling | 🟡 Supervisor command receipts | 🟡 Explicit takeover after a crash |
| 🟡 Orphaned queue notice | 🟡 Supervisor requests during external writes | 🟡 Orphan pairing key recovery |
| ✅ Seen mark for mission failures | ✅ Empty slot alert | 🟡 Opt-in resume after shutdown |
| 🟡 Queue preservation on shutdown | 🟡 Supervisor ownership lock | 🟡 Retained request guidance |

### Mission Continuity Fabric

| Progress | Context | Handoff |
| --- | --- | --- |
| 🟡 Checkpoint history | 🟡 Context management | 🟡 Session handoff bundles |
| 🟡 Mission recovery | ✅ Context limit alerts | ⬜ Cross-node handoff |
| 🟡 Source drift checks on resume | 🟡 Intent change proposals | 🟡 Interrupted claim reconciliation |
| ⬜ Continuous operation profiles | ✅ Preventive context handoff | 🟡 Automatic mission continuation |
| ✅ Crash-safe mission checkpoints | 🟡 Live pause and receipt recovery | 🟡 Mission summary in text and handoff |

</details>

<details>
<summary><strong>Projects, specialists &amp; intelligence</strong></summary>

### Project Foundry

| Discovery | Setup | Blueprints |
| --- | --- | --- |
| 🟡 Project discovery | ✅ Setup wizard | ✅ Blueprint catalog |
| ✅ Technology detection | ✅ Deployment profiles | ✅ Node.js scaffolding |
| ✅ Workspace graph | ✅ Configuration rollback | ✅ Flutter web scaffolding |

### Skills & Specialists

| Skills | Governance | Specialists |
| --- | --- | --- |
| ✅ Skill discovery | ✅ Skill version locks | ✅ Specialist profiles |
| ✅ Skill resolution | ✅ Skill revocation | 🟡 Competency assessment |
| 🟡 Skill updates | 🟡 Skill approval | ⬜ Specialist graduation |

### Multi-Harness & Model Routing

| Harnesses | Selection | Assistance |
| --- | --- | --- |
| ✅ Host diagnostics | ✅ Specialist model recommendations | ✅ ASK preview |
| ✅ Agent capabilities | 🟡 Model routing | ✅ Prompt optimization preview |
| 🟡 Provider failover | 🟡 Effort selection | ⬜ Cross-provider consensus |
| 🟡 Contained agent runs | ✅ Agent spending consent | 🟡 Reviewed file list for agents |

### Knowledge & Continuous Learning

| References | Documentation | Learning |
| --- | --- | --- |
| 🟡 Knowledge search | ✅ Offline documentation | ✅ Technology drift detection |
| ✅ Version matching | ✅ Documentation portal | ✅ Reviewed learning promotion |
| 🟡 Source registry | ✅ Public documentation export | ⬜ Outcome-based routing |
| ✅ Operator lessons | ✅ Documentation query feedback | ✅ Lessons for agents |
| | | ✅ Lesson candidates from failures |

</details>

<details>
<summary><strong>Terminal, web &amp; devices</strong></summary>

### Premium Terminal Experience

| Workspace | Output | Navigation |
| --- | --- | --- |
| 🟡 Console mission status | 🟡 Headless JSON status | ✅ Width-aware CLI help |
| 🟡 Terminal workspace | 🟡 Terminal output protection | ✅ Command palette |
| ✅ Multiline composer | 🟡 Streaming transcript | 🟡 Full-screen Mission Control |

### Workbench operations

| Inventory | Operations | Access |
| --- | --- | --- |
| ✅ Runtime inventory refresh | 🟡 Mission overview | 🟡 Local session pairing |
| ✅ Harness inventory refresh | 🟡 Queue wait diagnostics | ✅ Session logout |
| 🟡 Runtime health | 🟡 Activity timeline | 🟡 Access policies |
| 🟡 Session inventory | ✅ Mission continuity panel | 🟡 Local command receipt replay |
| ✅ Five-entry menu | 🟡 Degraded and stopped states | 🟡 TV waiting projection |
| ✅ Public page fingerprint at startup | 🟡 Mission summary in the Workbench | 🟡 TV sessions |
| | 🟡 Mission task board | 🟡 Operator waiting list |

### Workbench, Kanban & Squad Room 3D

| Kanban | Sprints | Squad Room |
| --- | --- | --- |
| ✅ Kanban task creation | ✅ Sprint creation | ✅ 2D and 3D views |
| ✅ Backlog status changes | ✅ Sprint retrospectives | ✅ Task station selection |
| ✅ Subtasks | ✅ Stale edit rejection | 🟡 Camera controls |
| | | 🟡 Squad names and plates |

### Desktop & Mobile

| Desktop | Mobile | Accessibility |
| --- | --- | --- |
| ⬜ Desktop companion | 🟡 Mobile web dashboard | 🟡 Theme and language across tabs |
| ⬜ Tray controls | 🟡 Offline guide | 🟡 Reduced motion |
| ⬜ Desktop notifications | ⬜ Mobile push | 🟡 Keyboard navigation |

</details>

<details>
<summary><strong>Synchronization &amp; collaboration</strong></summary>

### Realtime Fabric

| Delivery | Synchronization | Flow control |
| --- | --- | --- |
| 🟡 Read-only event replay | 🟡 Multi-client sync | ⬜ Stream credits |
| 🟡 Snapshot reads | ⬜ Scoped resume cursors | ⬜ Priority queues |
| 🟡 Local HTTP gateway | ⬜ Reconnect recovery | ⬜ Adaptive telemetry |

### Live Relay & Federation

| Local preview | Sharing | Federation |
| --- | --- | --- |
| ✅ Local invitation codes | ✅ Local viewer revocation | ⬜ Node delegation |
| ✅ Viewer limits | 🟡 Live session sharing | ⬜ Authority transfer |
| ✅ Guest offline status on owner logout | ⬜ End-to-end encryption | ⬜ Relay reset recovery |

### Human Intelligence Network

| Requests | Decisions | Communication |
| --- | --- | --- |
| ✅ Local advisory inbox | ✅ Advisory triage | ⬜ Project chat |
| ✅ Recent request counts | 🟡 Expert consultation | ⬜ Email reminders |
| ⬜ Expert routing | ⬜ Authenticated expert approvals | ⬜ Offline escalation |

### Guardian & Security

| Policy | Tools | Protection |
| --- | --- | --- |
| ✅ Policy explanations | ✅ Tool authorization | ✅ Session revocation |
| ✅ Approval tracking | ✅ Capability restrictions | ⬜ Device passkeys |
| ⬜ Grant epochs | ✅ Native process sandboxing | ⬜ Architecture Guardian |
| | | ✅ Shared credential formats |
| | | 🟡 Worktree credential alerts |
| 🟡 Git revision visibility | 🟡 Delivery discard preview | 🟡 Private folder hidden from Git |

</details>

<details>
<summary><strong>Developer tools &amp; ecosystem</strong></summary>

### IDE Extensions

| Planning | Editors | Integration |
| --- | --- | --- |
| ✅ IDE impact planning | 🟡 VS Code extension | ⬜ IDE controls |
| ✅ Editor discovery | ⬜ Cursor extension | 🟡 Agent plugin bridge |
| 🟡 Compatibility reports | ⬜ JetBrains plugin | ⬜ IDE marketplace publishing |
| ✅ Extension manifest checks | ⬜ Antigravity plugin | ⬜ IDE workspace handoff |
| | | 🟡 Editor chat returns |

### SCM & CI/CD

| Git | Isolation | Automation |
| --- | --- | --- |
| 🟡 Git worktree preflight | 🟡 Worktree leases | ⬜ Pull request automation |
| 🟡 Commit message validation | 🟡 Isolated agent checkouts | ⬜ CI feedback |
| 🟡 Staged change review | ⬜ Merge coordination | ✅ Automated code review |

### Plugin Engine & SDK

| Development | Lifecycle | Runtime |
| --- | --- | --- |
| ✅ Plugin SDK | ✅ Plugin discovery | ✅ Declarative operators |
| ✅ Plugin scaffolding | 🟡 Plugin updates | ✅ Plugin health |
| ⬜ Community Harness SDK | 🟡 Plugin rollback | 🟡 Conformance checks |
| ⬜ Licensed service adapters | ✅ Plugin revocation | ✅ Plugin audit log |

### Marketplace & Exchange

| Catalog | Trust | Distribution |
| --- | --- | --- |
| ✅ Exchange catalog | ✅ Extension quarantine | ✅ Extension pack export |
| ✅ Offline search | ✅ Signed indexes | ✅ Private registries |
| ⬜ Hosted marketplace | ⬜ Signed blueprints | ⬜ Publisher portal |

</details>

<details>
<summary><strong>Assurance, resources &amp; releases</strong></summary>

### Digital Twin & Assurance

| Analysis | Validation | Evidence |
| --- | --- | --- |
| 🟡 Digital Twin | ✅ Validation plan preview | 🟡 Mission passport preview |
| 🟡 Impact analysis | ✅ Requirements tracing | 🟡 Filtered evidence reports |
| 🟡 Intent inspection | 🟡 Quality gate reports | ⬜ Flight Recorder |
| 🟡 Intent history | | |

### Usage & Resource Intelligence

| Resources | Usage | Budgets |
| --- | --- | --- |
| ✅ Runtime resource sampling | ✅ Provider usage ledger | ✅ Mission budget estimates |
| ✅ Concurrency limits | ✅ Token attribution | ✅ Cost reservations |
| ✅ Resource conflicts | ✅ Quota tracking | ✅ Usage settlement |
| | | ✅ Cross-project agent spending limit |

### Backup & Disaster Recovery

| Local data | Restore | Protection |
| --- | --- | --- |
| ✅ Data inventory | 🟡 Runbook restore | ✅ Encrypted backups |
| ✅ Local backup bundles | ✅ Local archive restore | ⬜ Off-device backups |
| ✅ Backup verification | 🟡 Isolated recovery mode | ✅ Restore drills |
| 🟡 Standalone journal inspection | 🟡 Restore quarantine | ⬜ Recovery key rotation |

### Distribution & Release Engineering

| Packaging | Lifecycle | Qualification |
| --- | --- | --- |
| 🟡 Linux archive inspection | 🟡 Installation planning | 🟡 Release readiness |
| ✅ Candidate packaging | 🟡 Update and rollback | ✅ Software bill of materials |
| 🟡 Update preflight | 🟡 Release channels | 🟡 Signed release records |
| | 🟡 Release withdrawal | |
| ⬜ Signed installers | ✅ Uninstall planning | ⬜ Platform certification |

</details>

## Contents

| Goal | Start here |
| --- | --- |
| Try Squadron | [Build the CLI](#build-the-cli) · [Run a first mission](#run-a-first-mission) · [First-run setup](#first-run-setup) |
| Explore the interface | [Open the Workbench](#workbench) · [Watch the 3D room](#watch-the-3d-room) · [Local services](#local-services) |
| Work with a project | [Adoption](#adopt-an-existing-project) · [Execution and recovery](#execution-and-recovery) · [Extensions and hosts](#extensions-and-hosts) |
| Operate the runbook | [Record map](#record-map) · [Inspect a mission](#inspect-a-mission) · [Recovery decisions](#recovery-decisions) · [Public guide](#build-a-public-guide) |
| Evaluate a release | [Availability](#releases) · [Build and verify](#build-and-verify-a-candidate) · [Upgrade and rollback](#upgrade-and-rollback) · [Changelog](CHANGELOG.md) |
| Develop and contribute | [CLI reference](#cli-reference) · [External evidence](#external-evidence) · [Troubleshooting](#troubleshooting) · [Security](#security-and-privacy) · [License](#license-and-trademarks) |

## Quick start

### Build the CLI

Use Git, npm 11 and a POSIX shell. The local development checks used Node.js 24.22.2 and npm 11.19.1. Installing dependencies requires registry access or a populated npm cache. The example mission runs locally without a provider.

```sh
git clone https://github.com/Vector-Plane/vp-squadron.git
cd vp-squadron
# If you use nvm, run nvm use here.
node --version
npm --version
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run lint
npm run build

SQUADRON_ROOT="$PWD"
CLI="$SQUADRON_ROOT/dist/cli/index.js"
node "$CLI" --version
node "$CLI" --help
```

Keep this terminal open. `CLI` points to the compiled entry point even after you change directories. If you have a reviewed local installation, you can substitute `squadron` for `node "$CLI"` throughout this guide.

### Run a first mission

Use a disposable directory so you can inspect every file that Squadron creates. The preview leaves the target untouched. The next command initializes its private project state.

```sh
workspace=$(mktemp -d)
mkdir "$workspace/app"
cd "$workspace"
node "$CLI" init --target app --dry-run
node "$CLI" init --target app
cd app
node "$CLI" discover --incremental
node "$CLI" mission plan --mission demo
node "$CLI" mission run --mission demo
node "$CLI" mission status --mission demo
node "$CLI" runbook validate
```

The [default mission](config/squadron.defaults.yaml) counts eligible files. Once that inventory is complete, a fingerprint check and a short timer can run in parallel. Look for three completed tasks in the mission status.

| Result | What it tells you |
| --- | --- |
| `REVIEW_REQUIRED` | Discovery recorded a baseline. Review its coverage before authorizing changes. An empty project can have zero eligible files. |
| `FINISHED` | The three local observations completed. Use a fresh mission ID for another run. |
| `approval: BLOCKED` | The journal can be structurally valid while the required independent approval is still missing. |

### First-run setup

A project can use repository defaults without personal setup. For a reusable operator configuration, run `node "$CLI"` in an interactive terminal. Choose **Quick**, **Advanced**, **Import** or **Offline**, review the proposed settings and type `apply` to save. To change existing settings, or to create them in a folder that already has a project, type the new code that the terminal shows instead. Use `back` to revise or `cancel` to pause. The next invocation opens the workspace console or offers recovery of an unfinished setup. It starts no mission.

For a noninteractive preview, run this from the source checkout.

```sh
cd "$SQUADRON_ROOT"
node "$CLI" setup --non-interactive --config examples/setup/offline.yaml --dry-run
node "$CLI" doctor --json
```

The [profile guide](docs/deployment-profiles/README.md) covers standalone, offline and CI settings. CI requires explicit configuration and disables listeners. Team, enterprise and distributed modes still need additional identity and isolation controls.

## Workbench

Build the Next.js interface **in the source checkout**, then launch it **from the project you initialized**. The commands below use the paths from the quick start.

```sh
cd "$SQUADRON_ROOT"
npm --prefix apps/workbench ci --ignore-scripts --no-audit --no-fund
npm run build:ui
cd "$workspace/app"
node "$CLI" ui --local
```

Open [127.0.0.1:4350](http://127.0.0.1:4350/) and select the running project's `.squadron/workbench.key` in the file picker. On Linux, **Ctrl+H** usually reveals hidden directories. Treat this file as operator access. Keep it on the host and out of Git, screenshots and support requests.

| View | What you can do |
| --- | --- |
| [Missions](http://127.0.0.1:4350/#overview) | See which missions need you first. Open one for its next step, tasks and limits. Review the scope of an available action before confirming it. |
| [Plan](http://127.0.0.1:4350/#pipeline) | Plan work in a Kanban board or list. Assign the same items to sprints and review capacity and estimates. Moving a card does not dispatch an agent. |
| [Room](http://127.0.0.1:4350/#squad-room) | Select a task station to see its owner, role, session, dependencies and checkpoint. Rotate, zoom or expand to full screen. |
| [Activity](http://127.0.0.1:4350/#activity) | Read alerts and recent events. **Replay** shows the recorded history without triggering new work. |
| [Environment](http://127.0.0.1:4350/#environment) | Check installed tools, the project, display, access, limits, skills and plugins. |

Everything else, such as approvals, checkpoints, evidence and the package catalog, opens from the search. Use **Ctrl+K** or **Cmd+K** for search, the globe for English or Brazilian Portuguese, and the theme icon for appearance. **Esc** closes a drawer or leaves full screen. Sign out when finished and stop the foreground service with **Ctrl+C**.

[Workbench guide](docs/workbench/README.md) · [Planning contracts](docs/planning/README.md) · [Interaction and accessibility](docs/workbench/interaction.md) · [Design system](DESIGN.md)

### Watch the 3D room

The [room-watch example](examples/workbench/room-watch.yaml) runs five tasks in one local observer session. Two 15-second waits give you time to see the active station change. Each station represents a **task**. Multiple stations can share an executor.

1. Stop the previous foreground service. In the same terminal, create a second disposable project and copy the graph **before** discovery.

   ```sh
   cd "$workspace"
   mkdir room
   cp "$SQUADRON_ROOT/examples/workbench/room-watch.yaml" room/
   node "$CLI" init --target room
   cd room
   node "$CLI" discover --incremental
   node "$CLI" mission plan --mission room-watch --file room-watch.yaml
   printf 'CLI=%s\nProject=%s\n' "$CLI" "$PWD"
   node "$CLI" ui --local
   ```

2. Pair with the new project's key and open [Squad Room](http://127.0.0.1:4350/#squad-room). Select **3D** or **Grid list**.
3. In a second terminal, set `CLI` to the absolute path printed above, change to the printed project directory and run `node "$CLI" mission run --mission room-watch`.

The room polls the local runtime. A moving dial indicates a confirmed active task. Short operations can finish between updates. Reduced motion starts in list view, and the list remains available if WebGL fails. The banner is an illustration. For observed behavior and limits, see the [verification report](docs/workbench/verification.md).

### Local services

| Service | Command from the adopted project | Default address | Access |
| --- | --- | --- | --- |
| Workbench | `ui --local` | [4350](http://127.0.0.1:4350/) | Private `.squadron/workbench.key` |
| Documentation preview | `docs preview --port 4318` | [4318](http://127.0.0.1:4318/) | Generated public pages only |
| HTTP observation target | `api serve --mission demo --port 4317` | [4317](http://127.0.0.1:4317/) | Synthetic data on a disposable host only |

Keep these services on loopback. The Workbench replaced the Control Center. `control-center start` still works and opens the Workbench on its earlier port. The optional Live Relay has a separate codebase and invitation flow. Its local preview uses disposable summaries, a separate one-time code and owner approval. Remote commands, production sharing and sensitive content are outside the verified scope.

## Adopt an existing project

Start in the authorized parent directory. Review the target's instructions, protected paths, Git status and exclusions. Use `.squadronignore` for additional exclusions. The project directory must already exist.

```sh
node "$CLI" init --target my-project --dry-run
```

After reviewing the preview, repeat without `--dry-run` only for a new adoption. Existing projects with Squadron history need the [recovery procedure](#recovery-decisions). Init preserves existing agent instructions. An optional [repository pointer](templates/project/AGENTS.pointer.md) requires owner approval.

```text
workspace/
├── my-project/
│   ├── src/                  Application code
│   ├── .squadron/            Local database, policies and pairing files
│   └── runbook/              Project records and event history
└── my-project-harness-e2e/   Separate TypeScript and Axios observer
```

Keep the Squadron checkout outside the product. Squadron adds an ignore rule for `.squadron/` if missing. With `git.read` allowed, check `squadron doctor` for tracked or exposed files. Review `runbook/` before you commit it, or add it to your `.gitignore`. Review the inventory before feature work. In a monorepo, select the intended product root explicitly. Register additional projects separately and declare cross-project contracts before coordinating work.

[Adoption guide](docs/getting-started/README.md) · [Existing repositories](examples/foundry/brownfield.md) · [Workspace federation](docs/workspaces/README.md) · [Foundry blueprints](docs/foundry.md)

## Execution and recovery

The [Maestro](src/maestro/index.ts) turns a mission graph into execution waves. Tasks can share a wave when their prerequisites are complete, their declared writes do not conflict and the configured budget permits it. Each task has its own state and attempt history. A checkpoint records progress so recovery can skip completed work.

```mermaid
flowchart TD
  A[Approved project] --> B[Discovery and source fingerprint]
  B --> C[Mission plan and dependency checks]
  C --> D[Maestro execution waves]
  D --> E[Observations and checkpoints]
  E --> F[(Local journal)]
  F --> G[Private YAML runbook]
  F --> H[Paired Workbench]
  I[External harness] --> J[Evidence evaluation]
  J --> F
  G --> K[Reviewed public pages]
```

The [master protocol](SQUADRON.md) defines a wider engineering process. The Maestro executes inventory, fingerprint and bounded wait operations. Work that needs a different executor requires a reviewed handoff. The scheduler cannot start an arbitrary shell, log in to your provider or take control of an IDE.

For a real project, capture requirements, acceptance scenarios and decision records before implementation. Use [specification guidance](docs/specifications/README.md), [architecture](docs/architecture/README.md) and [engineering assurance](docs/governance/README.md) to trace work back to evidence. Critical acceptance requires distinct, qualified implementer, reviewer and verifier roles.

## Runbook

[Record map](#record-map) · [Inspection](#inspect-a-mission) · [Recovery](#recovery-decisions) · [Public guide](#build-a-public-guide) · [Record schema](schemas/record.schema.json)

The runbook belongs to the adopted project. Squadron commits events through a single local SQLite writer and produces versioned YAML records for inspection and recovery. The public checkout includes [sample records](examples/sample-runbook/) and [templates](templates/runbook/). Your private history stays on your machine.

### Record map

Paths below are relative to the adopted project. Some directories appear only after the relevant operation runs.

| Local path | What to look for |
| --- | --- |
| `runbook/manifest.yaml` · `runbook/index.yaml` | Project identity, protocol, current sequence, journal head and record paths |
| `runbook/events/` | Ordered event history needed to reconstruct state |
| `runbook/discovery/` · `runbook/documentation/` | Source inventory, coverage, technology versions and documentation consultations |
| `runbook/specifications/` · `runbook/architecture/decisions/` | Requirements, scenario references and architecture decisions |
| `runbook/missions/<id>/` | Mission state, dependency graph, task attempts, sessions, locks and checkpoints |
| `runbook/skills/` · `runbook/plugins/` | Resolution, trust decisions and execution records |
| `runbook/governance/` · `runbook/quality/` | Policy decisions, evidence references, findings and review gates |
| `runbook/publication/` | Explicitly selected pages for the documentation portal |
| `.squadron/state.sqlite` | Active local journal. Stop writers before taking a filesystem copy. |

Use the CLI to change records. Editing a generated YAML view cannot update the journal. Keep pairing keys, provider credentials, private conversations and raw tool output out of runbook records.

### Inspect a mission

Run these commands from the quick-start project. Replace `demo` with the mission you are investigating.

```sh
cd "$workspace/app"
node "$CLI" runbook status
node "$CLI" runbook index
node "$CLI" mission status --mission demo
node "$CLI" checkpoint list --mission demo
node "$CLI" runbook validate
node "$CLI" quality status
```

Compare the mission ID, source revision, last checkpoint and outstanding effects. Check the approval field separately from the process exit code. A report can successfully describe a blocked gate.

### Mission assurance preview

Run `node "$CLI" mission passport --mission demo` in the initialized example. This local reader reports planned and observed source fingerprints, Git revision when available, task criterion digests, policy and intent comparisons, inventory limitations and the latest checkpoint. A missing Git revision leaves the subject unverified. A changed eligible file can make it stale. Keep the output private.

Run `node "$CLI" mission validation-plan --mission demo` to see the required baseline checks, inventory risks and evidence gaps for the current passport. This private preview does not run scenarios, contact a provider or grant permissions.

Maestro schedules dependent tasks in waves. Sprint capacity and Kanban show how work fits together. A finished task still needs an independent assessment against its acceptance criteria. The passport reports missing evidence and cannot authorize delivery. The local journal provides checkpoint history for inspection. Inspect outstanding effects before resuming.

### Human Intelligence Network preview

Agents carry out engineering tasks. You can flag one task for local advice and record a triage response. Run these commands inside the initialized example.

```sh
node "$CLI" decision inbox --mission demo
node "$CLI" decision request --mission demo --task inventory --topic architecture
```

Review the fixed question and subject. To save it locally, repeat the second command with `--digest DIGEST --execute` using the returned digest. Use `decision inspect --mission demo --id ID` to check the request. A local operator can record one disposition with `decision respond --mission demo --id ID --version 1 --action clarify --execute`. Choose `clarify`, `defer` or `abstain`. Recheck the inbox after changes. Stale requests cannot authorize work.

This preview uses the local SQLite journal. YAML-only restore excludes consultation history. The operator's identity is unverified and a reply grants no authority, assigns no work and resumes no agent. Expert routing, authenticated decisions, project chat and optional email reminders remain planned.

<details>
<summary>Engineering roadmap and scope</summary>

The Digital Twin design builds on local static analysis. Dynamic dependencies may be missing. Planned Architecture Guardian rules, Flight Recorder views and reviewed learning will build on local policies and the journal. Signed blueprints, a broader community SDK, tool-specific qualification and specialist graduation remain under development. A tool requests a scoped operation, a skill provides guidance and a harness runs the agent. Installing an extension cannot grant owner approval.

VectorPlane Lab, DeepScan and Brain are separate products. Their optional integrations are planned. This local example uses none of them.

</details>

### Recovery decisions

| Situation | Next step |
| --- | --- |
| A mission stopped mid-task | Wait for the previous writer to release its lease. Inspect the last checkpoint, source drift, locks and external effects. Use `mission resume --mission ID` only when the remaining actions are safe to repeat. |
| A command answers that a write stopped before it finished | Run `runbook reconcile`, or start `maestro serve`, to return to the last complete record. If it cannot be undone safely, nothing changes. Preserve `.squadron` and `runbook` and compare a trusted copy. |
| The database is intact but YAML views are missing | Preserve a copy, then run `runbook reconcile` followed by `runbook validate`. Reconciliation writes immediately. |
| Reviewed event YAML exists but the database is absent | Use `runbook restore --execute` in an isolated copy with intact `runbook/events/`. Validate the reconstructed journal, then preview `recovery release` before resuming. |
| You need to move a mission to another workstation | `handoff export --id transfer` writes `.squadron/transfer.yaml`. `runbook export` is an alias. Transfer privately and use `handoff import` in a fresh copy of the matching source. The copy stays read-only until `recovery release`. |
| You have a managed backup | Verify it against the trusted digest and restore to an empty destination. Follow the [backup procedure](docs/data-governance/README.md). |
| A prior version needs additional v3 policies or schemas | Back up first. Preview `runbook migrate`, review the changes and apply with `--execute` only when appropriate. |

**Stop if an effect is uncertain.** Preserve conflicting versions and compare them with an independent backup. Handoffs are plaintext and limited to 64 MiB. Transfer them unedited. Back up source files, external evidence and approved artifacts separately. A portable checkpoint cannot restore a provider's native session.

[Recovery playbook](docs/operations/README.md) · [Retention and backup scope](docs/data-governance/README.md) · [Recovery graph](examples/recovery.yaml) · [Bounded failure example](examples/bounded.yaml)

### Build a public guide

Try the included sample in a disposable project. The build generates a local site. Preview it on loopback and stop with **Ctrl+C**.

```sh
node "$CLI" docs build --sample
node "$CLI" docs preview --port 4318
```

Open [the sample portal](http://127.0.0.1:4318/). For a project edition, review each `PUBLIC` Page and include it explicitly in a `Publication` record. Review the rendered output before sharing. See the [publication guide](docs/operations/portal.md) and [sample allowlist](examples/sample-runbook/guide.yaml).

## Releases

[GitHub Releases](https://github.com/Vector-Plane/vp-squadron/releases) · [Changelog](CHANGELOG.md) · [Release policy](release/policy.json) · [Packaging guide](docs/release-engineering/README.md) · [Validation workflow](.github/workflows/release-validation.yml)

Check [GitHub Releases](https://github.com/Vector-Plane/vp-squadron/releases) for published tags and artifacts. Source versions can differ from released builds. Use the [source build](#build-the-cli) today. The npm package is private. The manual GitHub workflow validates source and development candidates. Signing and publication require separate approval.

| Distribution | Current status | Requirements and limits |
| --- | --- | --- |
| Source checkout | Available | Node 24.14–24.x, npm 11 and the checked-in lockfiles |
| Linux x64 | Unsigned development candidates | npm archive, portable `.tar.gz` and Debian `.deb`. External Node runtime required. Extraction and CLI checks cover a subset of the installation lifecycle. |
| Windows x64, macOS ARM64 and x64, Linux ARM64 | No qualified packages | Native build, installation, recovery and applicable signing checks remain open. |
| GitHub Releases and optional R2 mirror | Publication blocked | GitHub is the intended canonical source. The [mirror](docs/release-engineering/mirror.md) is disabled. |

### Build and verify a candidate

Use a trusted, clean Linux x64 build directory as a non-root user. Install GNU tar, gzip and `dpkg-deb`. Start with the compiled CLI. The following commands **only print a plan**. Choose the one that matches the checkout.

```sh
cd "$SQUADRON_ROOT"
# With the Workbench. Build it first with npm run build:ui
node release/build.ts --candidate local-ui

# Command line only
node release/build.ts --candidate local-cli --cli-only
```

After reviewing the plan, repeat the chosen command with `--execute`. Use the same unused candidate ID you reviewed. Inspect `release/output/<id>/` for the archives, `candidate.json`, `SHA256SUMS`, third-party notices and CycloneDX inventory. For the UI example, set `reviewed_digest` to the independently reviewed SHA-256 of **the checksum file itself**.

```sh
node release/verify.ts --candidate local-ui --sha256 "$reviewed_digest"
node release/qualify.ts --candidate local-ui --sha256 "$reviewed_digest"
node release/ide-plan.ts --candidate local-ui --sha256 "$reviewed_digest"
```

The [IDE plan](docs/release-engineering/ide-plan.md) reports missing integrations and qualification work offline. Matching bytes establish integrity against the supplied digest. Publisher identity, provenance, license review, native compatibility, revocation checks and qualified acceptance are separate gates. See [Linux observations](docs/release-engineering/evidence.md) and the [distribution report](docs/distribution.md).

### Upgrade and rollback

Name each project in the preview. If a queue is unreadable, keep the original file and use a compatible build to reconcile retained requests and automatic resumes before switching versions. Removing fields to force an older reader to accept the queue can lose work or change when a mission runs.

The [private installer](docs/install-update-uninstall/README.md) accepts the reviewed npm `.tgz` archive. Its verification command expects the digest of **that archive**. Preview installation, update, rollback or removal before confirming any operation. Stop active work, back up project state and keep a compatible previous build. Switching the launcher cannot undo a data migration or an external effect.

## Extensions and hosts

**You choose when to involve an AI assistant.** Moving a Kanban card never sends its contents to a model. You can share an approved task summary manually and keep working in your editor.

The [host scanner](src/hosts/discovery.ts) can look for local commands for Claude Code, Codex, Cursor, VS Code, Antigravity (agy) and Gemini CLI. See the [read-only ASK guide](docs/adapters/ask.md) for eligibility and preview controls. Finding a command does not establish login, permission or the ability to run a task. GitHub Copilot and Grok are examples of independent tools you can use in the same workflow. Neither has a dedicated connector in this build.

Run `squadron host discover --dry-run` in an adopted project to preview the local inventory. In the [Workbench](docs/interoperability/README.md#inventory-and-access-changes), use **Installed tools** for installed tools and **Harness** for project test resources. The visible page checks both without launching detected tools. **Refresh inventory** records a private observation after confirmation.

| Component | What you can use today | Boundary |
| --- | --- | --- |
| [Skill Engine](docs/skill-engine/README.md) | Discover manifests, check policies, lock exact versions and inspect the [skill template](templates/skill/impact-notes/). | Six bounded mechanics are enabled in the bundled catalog. Imported instructions require review. |
| [Plugin SDK](docs/plugin-engine/README.md) | Trace the [inventory plugin](plugins/official/inventory/plugin.yaml) from manifest to a reviewed read operation. | Installation and activation are separate. Core code supplies the allowed operations. |
| [Exchange](docs/exchange/README.md) | Search the offline catalog, inspect permission requests, preview a plan and audit local selections. | No public marketplace connection, automatic publishing or background upgrade. |
| [Host adapters](docs/adapters/README.md) | Inspect detected tools, capability evidence and [portable handoffs](docs/interoperability/README.md). | Installation, authentication, authorization and health are separate observations. Native cross-provider resume remains unverified. |
| [Specialist profiles](config/profiles/specialists.yaml) | Explain routing by role, grade, capability, effort and evidence. | A registered profile describes a role. Qualification requires evaluated evidence. |

### Foundry and documentation

Use [Foundry](docs/foundry.md) to plan a new project from a reviewed blueprint. Try the [web API example](examples/foundry/web-api.yaml) in its own disposable directory.

```sh
app=$(mktemp -d)
cp "$SQUADRON_ROOT/examples/foundry/web-api.yaml" "$app/foundry.yaml"
cd "$app"
node "$CLI" init --target .
node "$CLI" foundry plan --file foundry.yaml
node "$CLI" foundry scaffold
```

Inspect every proposed path and toolchain requirement. Only after approval, use `foundry scaffold --execute` and then `foundry reconcile`. For an existing application, start with the [technology inventory](docs/stack.md). The [documentation resolver](docs/resolver.md) uses component, technology, version and topic to select local references. Check each symbol against the installed version. Online refresh requires explicit permission.

## CLI reference

Prefix the commands below with `node "$CLI"` or your installed `squadron` command. Run `--help` for the full command list. Start in the adopted project unless a guide specifies another location. Many operations record observations. Use `--dry-run` where documented for a read-only preview.

| Task | Commands |
| --- | --- |
| [Inspect a stopped project](docs/operations/README.md#inspect-a-stopped-project) | `recovery inspect --offline --json` |
| Check local readiness | `doctor --json`, `config validate`, `profiles list`, `workspace list` |
| Inspect a project | `discover --incremental`, `stack inspect --dry-run`, `knowledge query --scope project`, `docs status` |
| Explain a decision | `agents list`, `route explain --role discovery --illustrate`, `spec validate --strict`, `adr list` |
| Plan a graph | `mission simulate --file graph.yaml --dry-run`, `mission plan --mission ID --file graph.yaml` |
| Track execution | `mission status --mission ID`, `checkpoint list --mission ID`, `events replay --after 0`, `recovery watch --offline --json`, `observe watch` |
| [Name the squad](docs/workbench/README.md) | `squad show`, `squad set --file squad.yaml --execute`, `squad draw --execute` |
| [Review the mission inbox](docs/operations/README.md#review-the-mission-inbox) | `mission inbox`, `mission inbox --json` |
| [Understand and continue a mission](docs/operations/README.md#read-what-happened-in-a-mission) | `mission summary --mission ID`, `mission context --mission ID`, `mission handoff --mission ID`, `mission decide --mission ID --task TASK`, `mission advance --mission ID --execute --wait MINUTES` |
| [Queue local missions](docs/operations/README.md#command-receipts) | `maestro serve --offline --execute`, `maestro submit --mission ID --offline --execute`, `maestro submit --mission ID --due-at UTC --latest-start UTC --offline --execute`, `maestro doctor --offline` |
| [Try an agent run (experimental)](docs/adapters/README.md#experimental-agent-runs) | `agents allow`, `agents run --agent claude --file task.md --reach commit`, `agents settle --id ID --budget USD`, `agents clean --id ID`. Each is a preview until you add `--execute`. `agents allow` and `agents settle` then need a terminal and a code that you type. |
| [Ask a second agent about a finished diff](docs/adapters/README.md#advice-on-a-finished-diff) | `agents inspect --id RUN --agent claude`, `agents findings --id RUN`. The findings are advice. You still decide with `agents review`. |
| [Keep what you learned](docs/adapters/README.md#lessons-for-agents) | `lesson propose --file lesson.yaml`, `lesson approve --id ID`, `lesson list`, `lesson revoke --id ID` |
| [Back up and restore](docs/data-governance/README.md#encrypted-backups) | `backup key create --output FILE`, `backup create --id ID --encrypt`, `backup verify --id ID --identity FILE`, `backup drill --id ID --identity FILE`, `backup restore --target NEW_DIR --id ID --identity FILE --digest SHA256` |
| [Release an imported copy](docs/data-governance/README.md#import-custody) | `recovery release`, `recovery settle` |
| Inspect hosts | `host list`, `runtime health`, `harness list`, `session list` |
| Check extensions | `skills validate`, `plugins list`, `exchange search inventory`, `exchange doctor` |
| Review Git changes | `git status --dry-run`, `git validate-message --file message.txt --dry-run`, `git commit-message --dry-run` |
| Review outcomes | `evidence list`, `quality status`, `report technical`, `report executive`, `release readiness` |

The [Git guard](docs/skill-engine/README.md#git-guard) checks a proposed message against repository policy and the authorized staged changes. Review the diff and final message yourself. The standalone CLI can add one local commit to your current branch, through [`delivery commit`](docs/delivery/README.md), after you type a new code in a terminal. It never pushes.

## External evidence

Use the [HTTP walkthrough](docs/operations/http.md) to run a real request campaign against a disposable loopback target.

1. Plan a mission, start the observation server and check the listening address. Use synthetic data on a trusted single-user machine.
2. Preview `harness init`. After reviewing the sibling destination, use `harness init --execute`. Build the [TypeScript observer](templates/harness-e2e/README.md) in that separate directory.
3. Plan and execute the Axios campaign with a unique run ID. Keep the raw observation files and manifest together in the sibling.
4. From the adopted project, run `verify --run-id ID` and inspect `evidence list`. Retain the build revision, environment and any discrepancies. Stop the listener when finished.

The evaluator checks recorded outcomes against versioned criteria. HTTP observations alone cannot establish browser interaction, accessibility or the identity of the serving binary. Use separate browser and native installer evidence for those claims.

[Core results](docs/delivery.md) · [Foundry results](docs/extension-delivery.md) · [Governance results](docs/governance/delivery.md) · [Workbench results](docs/workbench/delivery.md) · [Remaining work](docs/roadmap/README.md)

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The CLI cannot find its entry point | Run the build from the checkout. In a new terminal, set `CLI` to the absolute path of `dist/cli/index.js`. |
| The Workbench reports missing assets | Install the dependencies in `apps/workbench` and run `npm run build:ui` from the checkout. Restart the service in the adopted project. |
| The page refuses `center.key` | Choose `.squadron/workbench.key` of the running project. A `center.key` belongs to an earlier version. |
| The 3D room appears idle | Check the active mission and task status. Try the [timed example](#watch-the-3d-room) to observe a longer operation. |
| A mission reports drift or a busy writer | Inspect the current revision, open work and last checkpoint. Reconcile changes with the owner before resuming. Preserve locks and history. |
| A validation command succeeds but approval is blocked | Read the reported gate and missing evidence. A successful inspection cannot grant an independent grade. |

## Security and privacy

Keep local services on loopback. Treat pairing files, journals, handoffs, backups and evidence as private. Review every publication allowlist and inspect the rendered pages before distributing them. Local operation requires no project upload or paid account.

Read the [security model](docs/security/README.md) before connecting a host or enabling an extension. Follow the [private reporting procedure](SECURITY.md) for vulnerabilities. Keep credentials, private source and confidential reports out of issues and pull requests.

## Contributing

Start with the [contributor guide](CONTRIBUTING.md), [governance](GOVERNANCE.md) and [code of conduct](CODE_OF_CONDUCT.md). Check [repository instructions](AGENTS.md) and the [roadmap](docs/roadmap/README.md) before proposing an interface or migration. Include the expected behavior, affected components, compatibility risks and a reproducible observation.

Run type checking, lint and the build before submitting. Keep new behavioral scenarios in the separate harness and evaluate observations outside the application. Preserve required attribution and signoff. Use Conventional Commits without automatic coauthors or model credit.

## License and trademarks

The [VectorPlane Squadron Community License 1.0](LICENSE.md) permits study, modification, forks, free redistribution under the same terms and internal business use. You can sell products you build with Squadron. Selling Squadron itself or offering paid access to a modified or original version requires separate permission.

The cover illustration depicts the task room and planning board. VectorPlane reserves its trademark rights. The [tool badges](assets/badges/NOTICE.md) identify independent products. Their owners retain the respective trademarks. Keep the license and attribution notices with redistributed copies.

Copyright © 2026 Sergio D. Storino Junior · [VectorPlane](https://vectorplane.ai) · [Project contacts](GOVERNANCE.md)

See the [engineering handbook](docs/README.md) for the specification, decision, continuity and release guides.

<p><img src="packages/workbench-kit/mark.png" width="24" height="24" alt=""> VectorPlane · All trademark rights reserved.</p>
