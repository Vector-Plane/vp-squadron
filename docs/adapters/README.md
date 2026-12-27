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

| Adapter | Capability | Stock gate |
| --- | --- | --- |
| local-ast | Native TypeScript inventory | G0 only after fresh calibration |
| manual | Portable YAML through handoff export/import | Human transfer, no automatic assignment |
| CLI descriptors | Executable lookup on absolute PATH entries | UNKNOWN when found, BLOCKED when absent |
| External API | Registration boundary | BLOCKED without an approved connector |
| Illustrations | Two profiles under examples/sample-config | Permanently ineligible |

`config/profiles/specialists.yaml` defines role requirements. Minimum grade, policies and skills constrain the assignment. Profile text and evidence references grant no grade by themselves. IDs and roles must be unique. The loader rejects unexpected properties, duplicate YAML keys, aliases and invalid role contracts. Add new descriptors to `Registry` only in reviewed code. A new executor needs a real access check, a bounded execution implementation, scenario-specific independent grading, audit records and human authorization for outbound access. Changing YAML cannot enable a model. No provider is contacted.

The native capability harness creates a temporary private synthetic TypeScript workspace, measures first-pass inventory latency, and reopens the recognition input with cached analysis. A separate deterministic symbol-set comparison evaluates the analyzer against a fixed reference. Quality is set overlap divided by union. Reliability indicates a complete first extraction in this one trial. Recovery measures successful incremental reuse. Domain fit indicates the exact TypeScript inventory task match. Compatibility requires the AST to be available. Cost counts external model fees only. This limited sample cannot qualify a model or critical reviewer.

Routing filters grade, role, domain, exclusions, permissions, availability, residency, tools, fees, capability and freshness. Critical tasks raise the minimum to G3. The policy under `config/routing/default.yaml` holds class weights, freshness, sample target and effort-specific latency scales in milliseconds. The weighted mean uses inverse normalized latency and remaining budget fraction. Confidence multiplies the square root of the capped sample ratio by remaining freshness fraction. Higher score wins, then stronger confidence and stable ID. Re-run with `--exclude` and comma-separated failed executor IDs after a failure. No external switch occurs. Live model calibration, authenticated provider execution and automatic cross-provider recovery require additional reviewed adapters.
