# Development handoff · Workbench wave

27 December 2026 · Linux x64 · repository version 3.0.0 · private development scope

[Local instructions](README.md) · [Independent observations](verification.md) · [Planning](../planning/README.md) · [Exchange](../exchange/decisions.md) · [Packaging](../release-engineering/README.md)

## Acceptance evidence

Use the local project journal to trace the proposed workbench requirements, architecture choices, dependency waves and evidence references. The two repositories keep separate histories. No user configuration or raw application logs belong in a release. The formal gate remains blocked. Neither CLI availability nor a browser screenshot qualifies an independent specialist. Twenty-four additional profile definitions set minimum role requirements with no graduation evidence. Routing for the spatial visualization role reported BLOCKED at G2. A host implementation and independent agent reviews are recorded separately.

| Work area | Earlier behavior | Change and ownership | Evidence and limits |
| --- | --- | --- | --- |
| HTTP and shell | Existing Control Center and private session | Operator service in src/control-api and static export in apps/workbench, with per-service keys | Legacy root had no Next shell and returned 404 for the new paired routes. The disposable Workbench matched 12 HTTP criteria. |
| Design | Authorized dashboard and symbol | packages/workbench-kit, config/ui, schemas/workbench-surface.schema.json, DESIGN.md | Approved asset hash and token mapping. Browser release comparison, hardware profiling and assistive technology remain open. |
| Pipeline | Execution DAG only | src/planning and apps/workbench/planning persist versioned operator requests and project sprints | Thirty independently inspected HTTP observations, including conflict and completion gates. Chromium moved a synthetic item to Specification. External approvals remain blocked. |
| Squad Room | No task scene | On-demand geometry in apps/workbench/app/room.tsx with equivalent task buttons | Four completed tasks share one real disposable observer session. Earlier selection unexpectedly returned to 2D. Retained renderer fixed this. Repeated selection kept the canvas, zoom and rotation changed its image, reset restored its digest. |
| Exchange | Separate skill and plugin catalogs | src/exchange reuses both registries, local approvals and exact locks. No public catalog supplied | Review found that an installed skill hid an ungranted permission. The repeat disclosed the required scope with zero grants. Online TUF, third-party execution and automatic upgrade remain blocked. |
| Live | No remote session authority in the Control Center | src/live manages bounded owner-side guest decisions and credentials. Separate live repository owns the transient transport and Next login | Independent loopback evidence includes logout, invalid OTP, denial, expiration policy limits and disconnect. Production sharing needs reviewed authentication and encryption. No operator project data was used. |
| Release | Private npm extraction | release tools generate explicit Linux-only candidates and a disabled public promotion gate | Native package contents exercised in disposable directories. Package-manager installation, signing, live mirrors, Windows and Apple testing remain outside this evidence. |

## Verification workflow

Run Node 24 checks in the source checkout. After installing both dependency locks, run the core and UI builds and lint. Validate the sibling harness with its own lock and compiler. No product unit tests are installed. The sibling HTTP and visual scripts capture real observations. Independent review compares the evidence with scoped requirements and retains the initial mismatches.

1. Create a new disposable project and initialize its journal. Declare a reviewed Node 24.22.2 project in package.json. Copy examples/workbench/observation.yaml as wb.yaml into that workspace. Run discover, mission plan --mission observer --file wb.yaml, and mission run --mission observer there. Missing scoped version evidence must block planning.
2. Start the local Workbench on 4352 there. From the sibling vp-squadron-harness-e2e use the commands below with a disposable path and reviewed Playwright and Chromium binaries. Supply NODE_PATH and CHROMIUM_PATH where the browser runner is externally installed. The browser observer creates one synthetic work item. Use isolated test profiles and a fresh evidence directory per run.
3. Inspect event counts and the latest card state, viewport widths, session teardown and the saved screenshots. Screen captures belong to the private harness. Compare static mark digests with DESIGN.md and the brand inventory. Use the separate relay README to repeat loopback challenges.
4. Stop the disposable owner. Preserve mismatches and rerun on new final artifact bytes. See the release guide for the exact package lab procedure.

```sh
node src/workbench.ts 4352 < "$DISPOSABLE/.squadron/workbench.key"
node visual/updated.ts updated-local1 < "$DISPOSABLE/.squadron/workbench.key"
node visual/refresh-full.ts refresh-repeat9 < "$DISPOSABLE/.squadron/workbench.key"
node security/managed-record.ts
node security/grants.ts
```

## Residual issues

The operator interface polls and labels its last observed sequence. A planning receipt can arrive before the next snapshot. Settings and focus choices live in memory. The grid list opens by default with reduced motion. The selected route and task views need further keyboard, touch, zoom, screen reader and cross-browser review. Automatic cross-project browser control, external tracker synchronization, signed public packages, untrusted UI execution, enterprise isolation, real multi-host recovery and paid provider calls were not enabled. No benchmark establishes production throughput, battery use or accessibility conformance. Do not depend on the development snapshots for sensitive work.
