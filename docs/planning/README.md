# Private planning contracts v1

## SPEC PL-1 · One work item, two views

A paired owner needs to sequence small local changes without implying that an agent has started. Pipeline organizes a release, epic, feature, story, task or bug in a bounded graph. Agile reads the same authorized records and groups them by sprint. Both use the current project journal and display the server sequence. No Cloudflare session may address these routes. Planning does not change a Maestro Task, dispatch a worker, create an external ticket or grant approval.

Acceptance requires an authenticated owner read, creation, safe replay, stale rejection, dependency refusal, review hold, real estimate aggregation, visible sprint capacity, explicit keyboard movement and an honest unavailable state. Invalid changes preserve existing items. The independent qualification gate remains mandatory. Changes made while a worker owns the project lease must wait.

## ADR PL-1 · Local command and projection

Use the existing Journal with bounded Operation snapshots and a command receipt in one compare-and-swap transaction. The Command pattern binds an operation and its request digest to a single identity across reconnects. A finite transition table keeps illegal changes and dependency holds in the domain layer. A second tracker or in-memory React store would lose the history needed for evidence, idempotency and burn charts. The limited planning board only models intent. Real task status and gate results stay under their original mission IDs.

Read-model access requires local center, data, mission inspection and conformance permissions. The paired local operator also needs mission planning and report writing to edit. Lower-scope restrictions accumulate. No owner role comes from a form field. Neither replay nor a presentation profile grants write authority.

## Evidence plan

Use the separate sibling `src/planning.ts` on a fresh disposable local project with the temporary pairing file supplied over standard input. Run it before and after the change. The collector stores criteria and observations only. Compare the recorded values outside it, including exactly one accepted concurrent write. Exercise keyboard, reduced motion, localization and small screens in a separate browser pass. Review failures and preserve all campaigns. Never use a real project or real customer data for this drill.

## Contract and operator guide

Pair with the local Workbench. Choose Pipeline to create or import backlog items. In Agile, create a sprint before assigning it from an item's editor. All edits use an explicit submit action. Close the side drawer or mobile bottom sheet with Escape to cancel before submission. The board and list provide the same Move action. Choosing a stage filter changes presentation only. The Agile view reports point estimates entered locally or imported, counts missing estimates explicitly and excludes canceled items. Capacity is advisory. Dates are inclusive UTC calendar days. The flow table reports counts and estimated points after each recorded item revision. Sprint retrospectives preserve earlier revisions in the journal. Recording a review state never grants approval.

The paired client reads `GET /api/planning`. Its version 1 contract lives in [contracts.ts](../../src/planning/contracts.ts). The server checks permissions independently on each request. `POST /api/planning` requires the normal local session and same-origin request checks, a fresh UUID and the last observed journal sequence. See [command schema](../../schemas/planning-command.schema.json), [work item](../../schemas/planning-item.schema.json) and [sprint](../../schemas/planning-sprint.schema.json). The following JSON is a synthetic import payload for the editor.

```json
[
  {"key":"DOC","type":"story","title":"Describe the local API","acceptance":"Every route has an example","points":3},
  {"key":"GUIDE","type":"task","title":"Cross-link the guide","depends":["DOC"],"parent":"DOC"}
]
```

| Command | Effect |
| --- | --- |
| create / import | Insert one item or a batch of up to ten in backlog. Reject duplicates, unsupported values, missing targets and cycles before committing. |
| edit | Revise scope, estimate, sprint, parent, prerequisite or evidence reference while planning. |
| move | Apply a server-listed transition. Starting requires completed dependencies. Reopening clears current start, completion and evidence fields. |
| sprint / retro | Add a timebox with method, capacity and dates, or record a retrospective note. |

Use uppercase IDs beginning with a letter. Keep input short, private and free of sensitive data. Labels, criteria and notes are durable. The API limits the serialized command to 2,048 characters inside the transport's request-size limit. The board supports 100 items, 50 sprints and 12 prerequisites per item. The last 100 item changes feed the displayed flow. Earlier changes remain local. Planning records appear below `operations/planning/` in the runbook. The current implementation has one local owner and fixed transitions. Structural waves describe dependencies, with no proof of runtime scheduling or file ownership. Imported estimates have local import provenance only.

A successful mutation returns `RECORDED` with the resulting sequence. Replaying the identical UUID, sequence and contents returns a receipt without writing. Reusing the same ID with a different body returns 409. On 409, refresh and inspect the current item before retrying. After a lost response inspect the journal before submitting any new operation. Failed schema validation, missing authorization and conflicts are separate outcomes. Changing tabs, presenting a profile and reading replay cannot approve a transition. No remote control, export action, external tracker synchronization, custom role assignment or qualified signoff issuer is included here. Verification, E2E and completion are deliberately unavailable until trusted independent evidence can be bound to the exact revision. Lead and cycle times remain unknown without completed work.

## Reproduce the local HTTP campaign

Use Node 24, installed lockfile dependencies and a clean synthetic project. From the Squadron root, run the following commands in the first terminal. Keep its working directory open. Use an unused loopback port.

```sh
npm run build
cli="$PWD/dist/cli/index.js"
fixture=$(mktemp -d)
printf '%s\n' "$fixture"
cd "$fixture"
mkdir scratch
"$cli" init --target scratch
cd scratch
"$cli" control-center start --port 4359
```

From the sibling harness root in another terminal, set `fixture` to the printed temporary directory. This campaign writes synthetic local planning records. Use the disposable project's pairing file only.

```sh
node src/planning.ts --execute --port 4359 --run-id "planning-$(date +%s)" < "$fixture/scratch/.squadron/center.key"
```

Stop the temporary service with Ctrl+C. Run `"$cli" runbook validate` from scratch. The harness records HTTP criteria and observations only. An evaluator outside it must compare each expected field to its observed value. The two competing P21 commands must yield exactly one 200 and one 409. The final read must show three items, nine estimated points and a no-store response. Independent human or qualified agent acceptance remains separate.

## Measurement log · 2026-12-27

Local Linux, Node 24.22.2, Axios 1.23.0 and a fresh private SQLite journal per campaign. Sibling evidence paths are relative to its private evidence directory. No authenticated session material is included.

| Campaign | Result from separate comparison | Observation file SHA-256 |
| --- | --- | --- |
| planning-red1 | 25 mismatched IDs among 30 observations before endpoint creation | 480500dcbaeb816a91b77e430182cac3b08a05e5b4e4f7d3420f91a0265d4d5c |
| planning-green1 | Disposable route integration omitted sequence on 409. P06 mismatch. | 7fa5115a18ab1a9bfc7cd4fe2feab6fd0d585ac20a4b4498053741507a3cc05b |
| planning-green2 | 30 matched on disposable integration after returning sequence | cbf29d0bddad6b6e160400d01f7ae8c212e91a5c67eacd60629724bdd74d70e0 |
| planning-final1 | 30 matched with repository CLI and integrated Control Center | 529c6e00ea53787c260c3366177f5f7994c90659f781e748868899e05b61457c |

The final campaign took 3.737 seconds. The observed request median was 131.5 ms and the maximum was 268 ms. The disposable runbook validated 64 records at sequence 73 with approval BLOCKED. These results cover the exercised API behavior only. The implementing agent ran the comparison. Independent review, browser interactions, accessibility, imports, policy changes during operations and crash recovery require separate evidence.

The scoped offline Node pack for task `planning` verified the local DatabaseSync constructor at 24.22.2, method LOCAL_SIGNATURE, digest `9a41dd1c697cb0d869565d02a3dea0ca5333e9a1717ecdf97ffe120bb8889fac`. Journal handles persistence. UI reference sources consulted included [Next.js client boundaries](https://nextjs.org/docs/app/api-reference/directives/use-client), [React effect cleanup](https://react.dev/reference/react/useEffect) and [WCAG 2.2](https://www.w3.org/TR/WCAG22/). Visual alignment and conformance need measured browser review.
