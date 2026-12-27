# 3.0.0 delivery record

**Disposition: BLOCKED for release.** The local reference runtime is usable for discovery, read-only missions, portable recovery, loopback demonstrations and private documentation. The portable protocol covers a broader engineering process than the executable runtime. At this baseline, licensing was pending. The later [Community License](../LICENSE.md) governs the current project. Public release, deployment, push and commit remain unauthorized. The proposed repository namespace has no asserted public address.

## Baseline and tree

The authorized workspace was an empty Git repository on main, with no commits, existing application files, AGENTS.md or baseline tests. Protected host directories were excluded. The system default Node 20 was bypassed with the installed Node 24.22.2 and npm 11.19.1. No external model or credential was used. No model grade was inferred from availability.

```text
vp-squadron/
├── README.md, SQUADRON.md, AGENTS.md, CHANGELOG.md
├── CONTRIBUTING.md, SECURITY.md
├── package.json, package-lock.json, tsconfig.json, eslint.config.js, .nvmrc
├── config/       defaults, profiles, routing, policies
├── schemas/      discriminated v3 JSON Schema
├── src/          cli, api, domain, agents, adapters, capability-harness
│                 discovery, knowledge, graph, maestro, policies, specs
│                 storage, runbook, evidence, quality, publication
├── templates/    adrs, specs, project, handoff, runbook, harness-e2e
├── examples/     sample-config, sample-runbook, bounded and recovery graphs
├── skills/       eight reusable SKILL.md instructions
├── docs/         architecture, adapters, decisions, getting-started,
│                 operations, roadmap, security, specifications, references
├── site/         local CSS and search script
├── runbook/      versioned project records and event history
└── .squadron/    ignored SQLite database, protocol copy, local site and handoff
../vp-squadron-harness-e2e/   independent observer, dependencies and observations
```

## Delivery waves

The active host provided real independent instances with four concurrent slots including the coordinator. Three parallel contributors owned disjoint files. Two further instances performed independent review and verification in fresh contexts. The host inherited model selection. Exact per-instance model identification, cost and token totals were unavailable. Efforts below describe work scope. They are not measured model settings.

| Wave | Owner and scope | Effort | Outcome |
| --- | --- | --- | --- |
| 0 | Maestro, reconnaissance and proposed requirements | HIGH | Empty baseline and constraints recorded |
| 1 | Maestro, journal, record types and policy | HIGH | Local transactions and schema validation |
| 2 | Recognition specialist and Maestro, routing, DAG and sessions | HIGH | Implemented bounded native operations |
| 3 | Maestro and HTTP specialist, CLI and server integration | HIGH | Executed on loopback |
| 4 | HTTP specialist, sibling harness and contract oracle | HIGH | Real HTTP artifacts independently inspected |
| 5 | Portal specialist and Maestro, protocol, docs, packaging | HIGH | Sample and project guide built locally |
| 6 | Separate reviewer and verifier, regression and recovery | HIGH | Remediated review findings. No grade endorsement |
| 7 | Maestro, artifact inspection, installation and handoff | HIGH | Local checks complete. Release blocked |

## Requirement matrix

The SPEC (`runbook/specifications/delivery.yaml`), architecture (`runbook/architecture/system.yaml`), runtime ADR (`runbook/architecture/decisions/runtime.yaml`) and case catalog (`runbook/quality/catalog.yaml`) are proposals and planning records. These observations do not substitute for signed requirement approval. Strict validation reports all eleven requirements as unverified.

| Requirement | Observed implementation | Remaining scope |
| --- | --- | --- |
| FR-01 | Existing instructions preserved. On a four-file disposable target a changed module invalidated its importer and reused three files. Native TS/JS analysis and exclusions recorded. | Other languages mostly hash-only. Domain, auth, route inference and baseline need review. |
| FR-02 | 24 role profiles validated. G0 inventory calibration measured. Critical and excluded assignments blocked. | No qualified G2–G4 pool. |
| FR-03 | Scored native route with uncertainty and two explicitly disabled illustrations. | No approved live provider, automatic provider switch or model benchmark. |
| FR-04 | flight (`runbook/missions/flight/mission.yaml`) finished. Cycle and illegal transition rejected. Disjoint resources ran in the first wave and overlapping report paths in successive waves. An unsatisfied observation stopped on attempt three with exit 2. | One bounded repeatable observation loop. General engineering feedback loops are procedural. No arbitrary code workers. |
| FR-05 | Two actual killed workers recovered. Lease collision, expired fencing, stale writer and corrupt checkpoint were rejected. A missing checkpoint was rebuilt byte-for-byte. A 111-event transfer restored 39 records. | Local single-machine recovery. No external side effects, separate worktrees, distributed failover or automatic agent migration exercised. |
| FR-06 | Constitution, plan and typed SPEC/ADR records. Invalid task, scenario and evidence references rejected. Immutable decisions and supersession references. | No trusted owner approval integration. |
| FR-07 | Versioned YAML projections, replay, append, validation, export and index. Missing fields, duplicate keys, aliases and unknown tags rejected. | In-memory replay, per-file 16 MB limit. Canonical updates require CLI or coordinator. |
| FR-08 | Real independent sibling Axios workflow, concurrent duplicate, boundaries, session isolation, revocation, explicit stop and restart. | Synthetic sessions only. No provider E2E, real identity service, infrastructure fault adapter, application UI or non-HTTP coverage. |
| FR-09 | External rule evaluation, measured manifest digests, missing evidence blocked, executive and technical reports. | Build identity finding (`runbook/quality/findings/provenance.yaml`) and qualified independent acceptance remain open. |
| FR-10 | Ten allowlisted pages, local graph, search, responsive navigation and integrity-checked preview. | No deployment integration or comprehensive accessibility audit. |
| FR-11 | Path escape blocked, protected files filtered, no shell tasks or outbound model calls. Local-only API and explicit transport execution. | Heuristic redaction, trusted workstation and operator review required. No hostile-user isolation. |

## Host and adapter conformance

| Capability | State in this session |
| --- | --- |
| Host-native delegation | Available to the coordinating host. The standalone CLI reports invoking host and spawn access UNKNOWN. |
| Node local-ast | AVAILABLE. One synthetic sample per calibration, G0 inventory only. Recorded measurement (`runbook/events/000000065.yaml`). |
| Manual YAML | AVAILABLE. Export/import demonstrated in fresh destinations. |
| Claude CLI | Executable on PATH. Access UNKNOWN, disabled. |
| Gemini and Codex CLI | BLOCKED. No executable observed on the runtime search path. |
| External API, model failover and infrastructure faults | BLOCKED or NOT_EXECUTED. No approved connector. |
| Illustrative routing profiles | Disabled. No live results assigned. |

## Evidence and recovery

From a reviewed source directory use the [quick start](../README.md#quick-start), [HTTP reproduction](operations/http.md) and [recovery steps](operations/README.md). Run IDs must be unique. Actual captures are outside the repository in the sibling evidence directory. This table links only evaluated metadata.

| Capture | Observation | Contract result |
| --- | --- | --- |
| integrated (`runbook/quality/evidence/integrated.yaml`) | 20 responses, seed 99, FINISHED, 2382 ms | VERIFIED |
| stop5 (`runbook/quality/evidence/stop5.yaml`) | Listener stopped, three connection refusals in 268 ms, 5000 ms deadline | INCONCLUSIVE |
| integrated2 (`runbook/quality/evidence/integrated2.yaml`) | 20 responses after restart, seed 0, FINISHED, 2417 ms | VERIFIED |

The verifier independently inspected all three captures and recomputed hashes. The replay requests overlapped by about 4.6 ms and 6.4 ms at the client. Synthetic session isolation is the only tenancy claim. An earlier exploratory outage had a 30-second configured deadline. The integrated stop5 run used the documented five-second bound. An altered artifact in a disposable copy returned BLOCKED. The API listeners were stopped.

The operator killed a disposable mission after the inventory task committed and the timer entered IN_PROGRESS. Kill-to-finish measured 17.06 seconds (`runbook/quality/evidence/interruption-1.yaml`) and 13.88 seconds (`runbook/quality/evidence/interruption-2.yaml`) including 5.2 seconds waiting for lease expiry. Each run retained one completed attempt and retried only the timer under a different session. No completed task was lost in these observations. These samples cannot guarantee zero loss or exactly-once external effects. An independent verifier examined the original event chain and task projections.

A separate reviewer found crash windows at CREATED and VERIFYING, insufficient evidence binding, a serialized-size hazard, missing replay invariants, stale preview risk and unrestricted template copying. Remediation added safe resume paths, scenario validation and a conservative release gate, preflight and transaction byte limits, transition and ancestry checks, reserved-path validation, preview regeneration and digest checks, and a fixed scaffold list. Static re-review led to matching the YAML nesting depth in preflight. The last size adjustment has build checks only. Imported histories remain subject to operator trust. No qualified security sign-off is claimed.

## Checks and gates

- Clean locked installation, build, lint and typecheck succeeded. No prior test baseline or product-local test files. Local npm packaging included the sibling lockfile. No publication.
- The sample guide produced identical SHA-256 digests on repeated renders. A browser inspection at 320, 375 and 1280 pixels found no overflow or broken navigation. Search and reset worked. The loopback preview returned 200 and excluded both private and unlisted markers. The project guide build (`runbook/publication/build.yaml`) uses its own allowlist.
- Scope, discovery and design are recorded pending independent approval. Implementation checks passed locally. Code review and acceptance remain blocked on grade evidence. HTTP contracts and limited recovery were observed. Publication requires resolved provenance, maintainer approval, licensing and a deployment plan.
- Continue from the index (`runbook/index.yaml`), local mission checkpoint (`runbook/missions/flight/checkpoints/61.yaml`), gate record (`runbook/quality/gates.yaml`) and [roadmap](roadmap/README.md). Preserve completed work and create a new mission for approved extensions.
