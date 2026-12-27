# VectorPlane Squadron

**Provider-neutral engineering missions with a local execution journal, portable YAML history and separate HTTP evidence.**

Version 3.0.0 · Unreleased reference implementation · [Vector-Plane/vp-squadron](https://github.com/Vector-Plane/vp-squadron) · [Community License 1.0](LICENSE.md)

Squadron helps an engineering team recognize a repository, record acceptance criteria, plan independent work and resume interrupted local observations. The [master protocol](SQUADRON.md) also defines how a real coordinating host should assign specialists, manage approvals and supervise irreversible work. The CLI implements a bounded subset. It cannot authorize a model, approve a release or automate arbitrary code changes.

[Start](#quick-start) · [Commands](#cli-reference) · [Architecture](#execution-and-recovery) · [HTTP](#external-evidence) · [Operations](docs/operations/README.md) · [Delivery report](docs/delivery.md)

## Workbench and Exchange

The development [Workbench](docs/workbench/README.md) provides local pairing, a [Kanban board and sprints](docs/planning/README.md), read-only journal replay and a [Three.js task room](docs/workbench/interaction.md) with full screen and a paginated grid list. The [Exchange CLI](docs/exchange/README.md) evaluates local manifests and offline trust metadata. [Linux development artifacts](docs/release-engineering/README.md) are unsigned. No production release or public registry is available. The Community License reserves commercial distribution and VectorPlane trademark rights.

After the core build, run these commands in the source checkout. Start the service from the initialized project you want to inspect.

```sh
npm --prefix apps/workbench ci --ignore-scripts --no-audit --no-fund
npm run build:ui
node dist/cli/index.js ui --local
```

Open [127.0.0.1:4350](http://127.0.0.1:4350) and choose the running project's private `.squadron/workbench.key`. The earlier Control Center uses `center.key` on port 4320. The two keys are separate. Keep private keys on the owner device. No hosted account is needed. The independent Live application is a loopback laboratory for disposable summaries only. See [verification and limitations](docs/workbench/verification.md).

## First run

Keep your IDE. Keep your AI. Upgrade your engineering.

After building, run `./dist/cli/index.js` in an interactive terminal. The installed command is `squadron`. Choose Quick or Offline, review local settings and type `apply`. Run the command again to open the workspace console. No account is required. The console can preview adoption and inspect recovery checkpoints. It starts no mission automatically.

- [Setup, profiles and CI](docs/deployment-profiles/README.md) · [Private installation, update and rollback](docs/install-update-uninstall/README.md)
- [Multi-project registration](docs/workspaces/README.md) · [Data inventory, snapshots and restore](docs/data-governance/README.md)
- [Community terms](LICENSE.md) · [Contribution guide](CONTRIBUTING.md) · [Security reporting](SECURITY.md)

The private installer targets Linux x64 with Node 24.14 through 24.x. Standalone, offline and CI modes use one trusted OS account. Team and remote deployment profiles remain blocked. See the [distribution evidence](docs/distribution.md).

## Quick start

Use Node 24.14 or later in the 24.x line and npm with the included lockfile. The development environment used 24.22.2. Git is recommended for revision discovery. Run in a trusted local workspace. The examples use a POSIX shell.

```sh
# In the Squadron source directory. With nvm, run nvm use first.
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
CLI="$PWD/dist/cli/index.js"
node "$CLI" --help
# Optional first-run preview, with no writes
node "$CLI" setup --non-interactive --config examples/setup/offline.yaml --dry-run

# Standalone, disposable product
workspace=$(mktemp -d)
mkdir "$workspace/app"
cd "$workspace"
node "$CLI" init --target app --dry-run
node "$CLI" init --target app
cd app
node "$CLI" doctor
node "$CLI" discover --incremental
node "$CLI" capabilities evaluate
node "$CLI" route explain --illustrate
node "$CLI" mission plan --mission demo
node "$CLI" mission run --mission demo
node "$CLI" mission status --mission demo
node "$CLI" runbook validate
node "$CLI" docs build --sample
node "$CLI" docs preview --port 4318
```

Open <http://127.0.0.1:4318> and stop preview with Ctrl+C. The default mission counts eligible files, compares a fresh fingerprint with the inventory and runs a short local timer. A FINISHED result covers those actions only. Use a new mission ID for a new plan. On this repository's own fresh checkout with an existing runbook and no local database, review the recorded history and use `node "$CLI" runbook restore --execute` instead of init. See [adoption](docs/getting-started/README.md).

## Control Center and governed workflows

**Keep your IDE. Keep your AI. Upgrade your engineering.** Open the local Control Center from an adopted workspace. Use the path saved in the quick start.

```sh
node "$CLI" host discover --dry-run
node "$CLI" skills validate
node "$CLI" plugins list
node "$CLI" mission simulate --dry-run
node "$CLI" control-center start --port 4320
```

Visit [the loopback console](http://127.0.0.1:4320/), select the current product's private `.squadron/center.key` in the pairing dialog and stop the service with Ctrl+C. The key stays outside the runbook. Run one foreground service per trusted project on Linux. A detected installation still needs separate identity, authorization and health evidence.

| Guide | Available here | Boundary |
| --- | --- | --- |
| [Skill Engine and Git](docs/skill-engine/README.md) | 41 packages, locks, quarantine, inventory, commit preparation and validation | Six pinned mechanics. Other procedures need review. No CLI commit authorization |
| [Engineering assurance](docs/governance/README.md) | Structured intent, impact graph, policy, budgets, local provenance and release proposals | No automatic approvals or deployment |
| [Plugin Engine and SDK](docs/plugin-engine/README.md) | Local package discovery, scoped declarative operators and journal recovery | Reviewed distribution pins only. No user JavaScript, marketplace or live code replacement |
| [Interoperability](docs/interoperability/README.md) | Thirteen console views, guarded local actions, file handoff, read-only MCP stdio tools | No native IDE session takeover, ACP, managed model calls or cross-provider transfer |
| [Conformance report](docs/governance/delivery.md) | Scoped observations, independent review, regressions and remaining gates | Release and critical acceptance remain blocked |

On a previously adopted workspace, inspect and back up the private state. Preview `runbook migrate`, apply `runbook migrate --execute` and validate. Migrate after restoring a reviewed portable record when SQLite is absent. Never run init over an existing runbook. Finish pending older missions under their original reviewed runtime or reconcile and make a new plan. Old checkpoints without locks cannot acquire a new identity silently.

## Project boundaries

```text
workspace/
├── app/
│   ├── AGENTS.md                preserved
│   ├── .squadron/               pinned protocol, private local state, preview
│   ├── runbook/                 product-owned YAML and schemas
│   └── src/                     application
└── app-harness-e2e/             separate TypeScript/Axios project
```

Enter the approved workspace first. Target paths must be existing directories within it. Review an existing product's instructions, ignore files and package boundaries. Init records a static baseline before writing and never merges AGENTS.md. Add the [pointer](templates/project/AGENTS.pointer.md) only with owner authorization. The [portable skill](skills/squadron/SKILL.md) is optional. Copying it does not install model access.

Greenfield work starts with a constitution, domain, acceptance criteria and target architecture. Brownfield recognition records source hashes, revision, eligible and excluded files, inferred TypeScript/JavaScript structure, dependencies, signal candidates and gaps. Static recognition is repository indexing. No model training occurs. Incremental mode reuses unchanged analysis and reports reverse dependents. Inspect `runbook/discovery/inventory.yaml` and confirm baselines, tenancy, risks, unsupported languages and inferred edges independently before feature edits. The CLI never runs a target's arbitrary scripts or marks review accepted automatically.

## Project Foundry and Documentation Intelligence

The 1.0.0 companion adds a [scaffold planner](docs/foundry.md), [technology inventory](docs/stack.md), [official source resolver](docs/resolver.md) and [delivery report](docs/extension-delivery.md). New projects can start with a CLI, a combined browser client and backend, or a Flutter web shell. Use the reviewed exact toolchain in the blueprint. Existing applications keep their code and conventions. Recognition or reference plans alone never authorize changes.

From the checkout, create a new disposable project using a reviewed intent. The CLI resolves input files inside the target.

```sh
CLI="$PWD/dist/cli/index.js"
app=$(mktemp -d)
cp examples/foundry/web-api.yaml "$app/foundry.yaml"
cd "$app"
"$CLI" init --target .
"$CLI" foundry plan --file foundry.yaml
"$CLI" foundry scaffold
# Inspect every path and toolchain finding first
"$CLI" foundry scaffold --execute
"$CLI" foundry reconcile
```

In an existing adopted project, start with [brownfield inspection](examples/foundry/brownfield.md). On an older v3 installation back up the journal first. Run `stack resolve` for the additive schema and policy installation. The reviewed runtime ships the catalogs. The product owns the documentation locks, private provenance and consultation history.

Every Maestro assignment receives a compact offline consultation record. Scope important work with `component`, `technology`, `topic` and an optional `version` in the DAG. An explicit technology needs verified source coverage. A source match still requires checking the requested symbol and testing the intended behavior. External host tasks must follow the agent pointer and use the same CLI. No automatic network access, model invocation or third-party documentation service is required.

## CLI reference

The package bin is `squadron`. From source use `node "$CLI"` followed by the command. Commands output JSON by default. Exit 1 indicates invocation or validation failure. Exit 2 indicates a blocked or inconclusive operational outcome. Inspection reports may successfully describe a blocked release. Run `--help` for options. Adopt before using journal commands.

| Commands | Behavior |
| --- | --- |
| `init --target PATH [--dry-run]`, `doctor` | Inspect and pin in a new target, report actual tools |
| `discover [--incremental]`, `knowledge query --scope project` | Refresh facts and retrieve current scoped records |
| `blueprint list`, `blueprint inspect --id node-web`, `blueprint validate` | Inspect pinned templates and constraints |
| `foundry discover`, `foundry plan --file foundry.yaml`, `foundry scaffold`, `foundry reconcile` | Record an intent and compare managed files. Integration requires `--execute` |
| `stack inspect`, `stack resolve`, `stack drift` | Review scopes, evidence and compatibility. Use `--dry-run` for inspection without recording changes |
| `docs discover`, `docs resolve`, `docs refresh`, `docs status` | Local by default. Online resolve and refresh require explicit `--online --technology NAME` and policy permission |
| `docs query --component . --technology typescript --topic createSourceFile`, `docs export --task review --execute` | Scope either command with the same filters. Export writes a private YAML pack |
| `docs project --file examples/foundry/public.yaml` | Review the aggregate snapshot. Add `--execute` to record public copies, then use docs build |
| `agents list`, `capabilities evaluate`, `route explain --role discovery --illustrate` | Inspect profiles, run a synthetic static-analysis trial, explain eligibility |
| `spec validate [--strict]`, `adr list` | Inspect references and gaps, require evidence and authority in strict mode |
| `mission plan [--file graph.yaml]`, `mission run`, `mission status`, `mission pause`, `mission resume` | Use `--mission ID` on each command, default demo |
| `checkpoint list --mission ID`, `handoff export --id transfer` | Inspect recovery state, export private YAML under .squadron |
| `handoff import --target PATH --file app/.squadron/transfer.yaml --execute` | Import into an unadopted destination in the same authorized workspace |
| `runbook validate`, `runbook status`, `runbook index`, `runbook reconcile` | Check journal and projections, inspect or repair missing views |
| `runbook append --file proposal.yaml --execute`, `runbook export --id archive`, `runbook restore --execute` | Version curated records, export and reconstruct |
| `api serve --port 4317`, `harness init --execute`, `harness catalog` | Local server and sibling scaffolding. Run traffic from that sibling |
| `verify --run-id NAME`, `evidence list`, `quality status` | Evaluate recorded behavior and inspect independent gate requirements |
| `report technical`, `report executive` | Machine-readable progress, gaps and gate summaries |
| `docs build [--sample]`, `docs preview --port 4318` | Generate and preview only curated public pages |

## Specialists and specification-driven delivery

The [35 profiles](config/profiles/specialists.yaml) are role instructions. Grade thresholds are internal competency requirements. G0 covers inventory, G1 bounded implementation, G2 cross-module delivery and independent review, G3 critical architecture and security, G4 governance. Only the local inventory analyzer has a bundled G0 calibration. Distinct Applier, Reviewer and Verifier instances need relevant evidence for critical acceptance.

The agent capability harness measures a versioned synthetic inventory task. The router filters by tools, permissions, local residency, role, domain, budget, exclusions, evidence age and sample count. It records weights, uncertainty, alternatives and reasons. Run `route explain --critical` to see an honest block. The two [illustrations](examples/sample-config/illustrations.yaml) cannot execute. Detection of a CLI file gives no credential or provider permission. There is no default model family or cross-provider execution. See [adapter scope](docs/adapters/README.md).

Follow the [SPEC lifecycle](docs/specifications/README.md) from constitution through requirements, ADRs, task IDs, scenarios, evidence and review. Preserve earlier decisions and record changes separately. The [versioned schema](schemas/record.schema.json) covers the runbook envelope and kind-specific fields. Approval is deliberately blocked when trusted qualifications are missing.

## Execution and recovery

```mermaid
flowchart LR
  Host --> CLI --> Maestro
  Maestro --> DAG --> Waves
  Waves --> Observe --> Evaluate
  Evaluate -->|bounded transient retry| Observe
  Evaluate -->|exit gate| Checkpoint
  Checkpoint --> SQLite --> YAML
  YAML --> Portal
  Observer[Sibling Axios] --> Loopback
  Observer --> Oracle --> SQLite
```

A DAG orders tasks and serializes overlapping resource names. Up to six disjoint tasks share a wave. The critical path counts tasks with equal weight. A bounded control loop inside each task implements the retry cycle. The FSM records assignments, attempts, mechanical checks and completion. Only read-only inventory, digest, wait and a blocked manual transfer action are implemented. No arbitrary shell execution, model sessions, worktrees or automatic production retries. See [defaults](config/squadron.defaults.yaml), [recovery graph](examples/recovery.yaml) and [bounded failure](examples/bounded.yaml).

A single-machine SQLite writer journals events and fences expired leases. The private `runbook/` directory stays with its owner. A fresh checkout includes [sample records](examples/sample-runbook/) and [templates](templates/runbook/). References to `runbook/` in delivery reports describe local records. Compare the local `runbook/index.yaml` and latest checkpoint against trusted backups. Pause requests take effect at a cooperative boundary. Resume checks source drift and skips completed tasks. Stop for uncertain external effects. See [backup, replay and troubleshooting](docs/operations/README.md) and [architecture](docs/architecture/README.md).

## External evidence

Use the [HTTP guide](docs/operations/http.md) for the disposable application built into the loopback server. The sibling has its own lockfile and CLI for catalog, plan, run, reproduce, observe, cleanup and report. All business traffic uses Axios. The observer records synthetic sessions, boundaries, duplicate submissions, isolation, follow-up reads, revocation, latency and transport errors. The separate http-v1 evaluator checks versioned conditions and integrity. It cannot establish the identity of the serving binary.

The bounded outage drill stops only an operator-owned disposable listener and verifies recovery. No infrastructure injector is enabled. Missing observations cannot pass. HTTP coverage does not establish visual behavior, production authorization, general resilience or exhaustive correctness. Never create new product-local test files or use application internals to fabricate outcomes.

## Documentation and safety

[Build a guide](docs/operations/portal.md) from validated PUBLIC Page copies on an explicit Publication list. Review summaries and the resulting HTML. The static site is derived and local. No automatic deploy, publish, push, commit, credential use, repository upload or telemetry. Keep sensitive material out of all records and treat handoffs as restricted. Review [security boundaries](docs/security/README.md) before adoption.

## Project status

See [measured delivery results](docs/delivery.md), [remaining work](docs/roadmap/README.md), [references](docs/references.md), [contributing](CONTRIBUTING.md), [security reporting](SECURITY.md) and [changelog](CHANGELOG.md).

Sergio D. Storino Junior · [Vectorplane](https://vectorplane.ai). The [source-available Community License](LICENSE.md) permits study, forks, modification, free redistribution with attribution and internal use by companies. Selling or reselling Squadron and offering paid access require separate permission. Software you build with Squadron remains yours. See [governance](GOVERNANCE.md) and the [code of conduct](CODE_OF_CONDUCT.md). The npm package remains private.
