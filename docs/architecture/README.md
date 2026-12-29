# Runtime architecture

The context is a local operator coordinating a single product. The trusted computing base includes Node, npm dependencies, Git, the reviewed protocol, the CLI, its private state directory and the host OS. Agent runs also rely on `/usr/bin/bwrap`. A separate observer consumes only loopback HTTP. The independent human or host verifier needs the original acceptance and sanitized observations.

```mermaid
flowchart LR
  CLI --> Discovery
  CLI --> Router
  CLI --> Maestro
  CLI --> Supervisor[Foreground supervisor]
  Supervisor --> Maestro
  CLI --> Runner[Experimental agent runner]
  Runner --> Sandbox[Contained agent program]
  Runner --> Journal
  Maestro --> Scheduler
  Scheduler --> Observer[Read-only actions]
  Maestro --> Journal[(SQLite)]
  Journal --> YAML
  YAML --> Render[Public Page projection]
  Axios[Sibling Axios] --> HTTP[Loopback HTTP]
  HTTP --> Journal
  Axios --> Evidence
  Evidence --> Oracle
  Oracle --> Journal
```

| Component | Contract |
| --- | --- |
| domain, policies, specs | Strict record envelope, safe YAML, path confinement, structural and relationship checks |
| discovery, knowledge | Hash inventory, inferred edges and project facts with invalidation |
| agents, adapters, capability-harness | Role constraints, measured native inventory and explanatory ranking |
| graph, maestro | Unit-duration critical chain, conflict-aware waves, finite transitions, timers, bounded retry and session recovery |
| maestro/supervisor, maestro/queue | Optional Linux foreground service, private local socket, up to 16 queued missions, one running at a time |
| adapters/runner | Experimental agent runs with a project opt-in, operator consent, a cost reservation and a diff for review |
| storage, runbook | Transactional append, lease, replay, recovery and portable projections |
| api, evidence, quality | Disposable demo sessions, immutable observation hashes and gated reports |
| publication, site | Curated public documents, linkable graph and search |

Local state lives in .squadron/state.sqlite. SQLite serializes updates through BEGIN IMMEDIATE. Each mutation checks the expected head. One renewable local lease with a monotonic fencing number protects mission writes. Read-only actions share the process and timer waits can overlap. No mission task can launch code from the target or an agent program. Mission tasks have no separate OS sandbox. Resource ownership follows path prefixes within one graph. The process has one global mission writer per product. Keep other local maintenance commands idle during a run.

Events contain versioned records and link through hashes. Sequence, metadata, FSM, paths and parent references are validated during replay. A second transaction materializes event files, current record files and index. Each replacement is atomic on its own filesystem. A crash between replacements may require reconciliation. SQLite is authoritative while running. YAML is the portable project history and view for review. Restore into a fresh local database from reviewed event YAML. Never edit both copies. Local durability depends on filesystem behavior and backups. Replay loads history in memory. This design targets small projects and short missions.

## Supervisor and agent runner

`maestro serve` runs in the foreground and accepts requests from the same user through a private socket. Its queue file in the private state directory holds dispatch intents only. The journal still decides mission state, budget and checkpoints. A claim commits a receipt under the writer lease before any task starts. After a crash, a restarted supervisor recovers an interrupted mission at most once. It does not recover one submitted with a start window. Read [command receipts](../operations/README.md#command-receipts) for the operator steps.

`agents run` is a separate path. The Maestro, its queue and the router never start it. The runner reserves the call ceiling in the journal, then starts one agent program under bubblewrap in a detached Git worktree. The sandbox has no route to the host network. A local proxy admits only the provider host. The result is a diff for review, and nothing is applied. Read [what is contained](../adapters/README.md#what-is-contained) before you use it.

## Foundry and Documentation Intelligence

```mermaid
flowchart LR
  Workspace --> Discovery --> Detectors
  Detectors --> TechnologyStack --> Locks
  Catalog[Reviewed package catalog] --> Resolver
  Signatures[Local references] --> Resolver
  HTTPS[Explicit scoped lookup] --> Resolver
  Resolver --> Locks --> Consultation --> Maestro
  Consultation --> Plan
  Intent --> Plan
  Templates[Content-pinned templates] --> Plan
  Plan --> Stage --> Reconcile --> Workspace
  Locks --> Journal
  Plan --> Journal
  Reconcile --> Journal
  Journal --> Snapshot[Approved public summary] --> Portal
```

The [stack](../stack.md) handlers produce component-scoped evidence. The [resolver](../resolver.md) considers the selected release, local signatures and explicitly approved public pages. CLI assignments receive the consultation contract before the observation starts. A pinned technology with no version evidence blocks the task. An explicitly requested topic must also match the local index. A lexical match does not establish semantic correctness.

[Foundry](../foundry.md) compares the new rendering to reconstructed original bytes and current file hashes. A separate APPLYING checkpoint and execution consultation precede integration. The writer renews its 30-second lease between files. The new manifest, refreshed stack, documentation views and APPLIED checkpoint share one journal transaction. A hard stop can leave staged or already integrated files. Reopen with the same reviewed inputs and inspect the three-way plan before continuing. The journal and individual filesystem changes do not share a filesystem transaction.

Runbook migration adds a versioned schema copy and missing policies without replacing the old schema or events. Source, lock and coverage arrays are grouped in private YAML documents by ID. A changed source can update a whole projection while reusing unaffected evidence. The append-only history retains old snapshots. No background crawler or global writable registry is installed. Approved catalog changes require reviewing a new package revision. The resolver never loads executable code from an adopted project.
