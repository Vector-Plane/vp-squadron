# Independent observations · Workbench wave 1

27 December 2026. A separate verification instance evaluated the local evidence and operated a disposable owner. This is a bounded engineering observation. Formal specialist grade, release approval and security certification remain unavailable. Tested host was Linux x64 with Node 24.22.2.

## Local live relay

I ran the actual Miniflare Worker, Wrangler static export, Chromium, Axios and WebSocket clients with a synthetic owner on port 4356. Pairing material was passed through standard input in a disposable workspace. The project on port 4320 was outside scope. Live sharing remains limited to a local preview. The independent scripts and private JSON evidence live in the separate relay repository under `harness-e2e`. Follow its README. Run `owner-lifecycle.ts default-deny` without the opt-in and run the other campaigns with an explicit `--live` on the owning CLI.

I retained the first run as provisional because build outputs changed at shutdown. The static development server logged an esbuild deadlock during cleanup on that attempt. The second run used unchanged hashes before and after the campaigns, from 16:36:06 to 16:36:47 UTC. The second static server log was empty. The temporary listeners closed and the owner removed its disposable pairing file.

| Actual check | Observed result |
| --- | --- |
| Local opt-in off | Room creation denied with HTTP 403 |
| Local opt-in on | Creation 200, second paired session 403, invited browser LIVE, owner logout 200, guest OFFLINE 20 ms later, old owner session 401 |
| Gateway and static UI | Health 200, incompatible version 426, login 200, no owner 404, unapproved origin 403. All three HTTP reads returned no-store |
| Invitation and OTP | Owner approval required, URL fragment removed, wrong code invalid, correct code LIVE, revocation REVOKED. Zero localStorage and sessionStorage entries at measurement. Document widths matched 320, 390, 768 and 1280 px |
| Limits and termination | Duplicate owner 409, sixth viewer 429, oversized frame closed connection, five original viewers closed by end. Wrong invite OFFLINE, immediate resend 409, fifth error RATE_LIMITED, fresh approval on rejoin, stop OFFLINE, refresh MISSING. Portuguese contrast view 320 px |

The owner logout measurement is one observation, without a latency guarantee. The document widths do not establish visual quality, keyboard usability or WCAG conformance. The broader scenario list includes replay, remote command denial and telemetry absence. Those assertions lack direct evidence in this run. I observed OFFLINE after stop, without establishing a distinct OWNER_OFFLINE result. The experiments do not qualify encrypted transport, deployed Cloudflare behavior, cloud storage policy, browser caches, host isolation or a public endpoint.

### SHA-256 bindings

| Input or observation | Digest |
| --- | --- |
| Owner dist/control-api/index.js | 0c0b7fe9509f939db5d37a0081631b8aa0c0313f33777f63ce9e011f53590be3 |
| Owner dist/live/index.js | 24fd3ec596d28bc2ed0a3f738f46e3e4d1ad9e0d51ddecb6888d07c83660c796 |
| Owner dist/cli/commands.js | b044745fac0688c3cbba2be72caeb5a74a08f8bc3c7c110a8ae90102dbd434a3 |
| Relay apps/live-relay/src/index.ts | 303f4007fe6b2d419ff64c4c926c1b3ddf2dc82ba13647159ddf5ee42211f427 |
| Relay exported login HTML | 989781952af16a437b4546236f22e7ac37d15da22611c8e8e50203e6f0bc89f4 |
| Owner opt-in off | 2d9ef014fb04e9ed04a80f9584d4ec5eac7affe697b4a0d6447a3c820133021e |
| Owner opt-in on | 6f3fa01d46f2fe993504a5576aa2c68c39f744c84c107f57c80a910407a07420 |
| Gateway | c8cf06e2631f7f0fc8e1be387d837a853a66c7a9742d6dd50ba58d225373c6b6 |
| Invitation | 87095d4013c3971daeb2b62db4722b8d990e56f3b933e6afb41f6173011370f8 |
| Limits | e455a3f9731cc4f16667834828e7e225b7a5dd2561a594059921f08c87ffd4a2 |

## External sibling evidence

**Planning.** I compared every field required by the 28 direct examples in `evidence/planning-final1/planning.json`. All matched. I evaluated the two race observations together. One writer returned 200 and one returned 409 at sequence 73. Readback showed three items and nine points. All 30 correlations were unique. All responses reported no-store. The full campaign took 3.737 s, median latency 131.5 ms and maximum 268 ms. SHA-256 was `529c6e00ea53787c260c3366177f5f7994c90659f781e748868899e05b61457c`. This concerns the API. Rendering and keyboard navigation require separate browser observations.

**Exchange.** The integrated Linux job `integrated-review` recorded EX0 through EX22. I read the observer and compared CLI statuses and exit codes with the scenario expectations. The observer reported 23 matches. Publication was blocked, staging returned QUARANTINED and registry approvals alone did not produce successful activation. Median recorded CLI time was 9.580 s. Some observations only preserve ERROR or OTHER and an output hash. Independent attribution of those precise failure causes is inconclusive. EX12 checks the runbook index digest only. EX20 checks only a nonzero exit. The observer does not prove complete filesystem immutability, a full TUF implementation or independent certification. The private rows.jsonl digest was `8c8de471fdcc8650c4f0024994e52d045549caf092a51b836320eee9a525acfd`. Improve future evidence with typed failure reasons and an immutable distribution digest rather than only the CLI entry file.

**Linux development candidate.** I compared the 18 observed records with their expected fields in `evidence/release-final1/release.json`. Each matched, including a blocked release. The 59.257 s campaign used extracted artifacts in a disposable workspace and recorded cleanup. I independently rehashed the seven listed files, checked the Debian package metadata, and compared the 1,442 npm regular-file digests against both packaged payloads. All matched. The three owner JavaScript files above match those in this candidate. The archives contained no symlink entries. The Debian metadata requires Node 24.14 through 24.x. The unsigned core candidate omitted the local Next.js Workbench and had no source revision. This evidence cannot qualify a different build or a package-manager installation, update, rollback or uninstall.

| Local release-final1 file | SHA-256 |
| --- | --- |
| External observation release.json | 7d7b6fe69c5a93dba694cbe35e85d9a39ef77ee402daa5fa83a0101dd70bb60f |
| SHA256SUMS | 6565b44e39fbc282e5195a7c38e109ae3512e9a3d6e6ef207dc72169d4e02c0e |
| Linux tar.gz | a8392f89c11fa1492617f90bf7fa0487f2776d8dadc86bf3a6d30f042c8d5897 |
| Debian amd64 | cfd9796b0a3a2e27f4df3fc324e963e9c6616d533697b824ec20d1427b7b6c5a |
| npm tgz | 50dae7ef3767e5199367f7587ab7b2986c2b7e5132a600ef979b04cd48423ade |

Release remains blocked. Re-evaluate specific final bytes after any change, obtain independent qualified review and verify signatures, licenses and native platform operations before public distribution.

## Addendum · Local Workbench inspection, 27 December 2026 at 16:46 UTC

I inspected the external harness records under `evidence/workbench`, the two repeat screenshots, and the disposable runbook at sequence 138. I compared recorded actual fields directly with the expected values. No pairing file was used in this inspection.

| Run | Evidence reviewed | Result |
| --- | --- | --- |
| green | 59 measured browser rows and two capture hashes | The 59 matched their recorded criteria. The later station-selection and transition checks were absent. |
| selection | 61 measured browser rows and two capture hashes | 59 matched. The canvas count fell to zero after station selection. The new work item did not show Specification at the observation time. |
| repeat | 65 measured browser rows and two capture hashes | All 65 matched, including the two previous discrepancies. The later observer explicitly waits for the Specification label. |
| repeat HTTP | 12 different correlations | All 12 statuses matched, including unauthorized reads, future-cursor conflict and denial after logout. All had no-store. The slowest recorded request was the Exchange read at 1,346 ms. |

**Squad Room.** The screenshot shows four rendered stations and four matching list entries. The selected fourth station corresponds to wb-handoff-map. The runbook records wb-inventory, wb-design-map, wb-contract-map and wb-handoff-map as COMPLETED with one native-local owner and one session. These represent tasks. They cannot establish concurrent execution by four agents. The observer clicked rotation, zoom and reset, selected the final station using the list, retained a canvas and switched back to 2D. Camera movement, direct geometry picking, automatic GPU failure handling and frame rate lack individual measurements.

**Pipeline.** The board visibly lists LAB-89603586, LAB-89665404 and LAB-89861821, each titled Synthetic integration task and marked Specification. All three agree with their respective operation records. The repeat flow used the Move control. All three tasks stayed in the grouped Backlog lane. A cross-lane movement, mouse drag and critical completion approval were outside this visual scenario. The board acknowledged sequence 138 while the shell displayed 134 in the same screenshot. This is a visible snapshot freshness discrepancy. Synchronize the counters or distinguish the age of the shell snapshot. The screenshot alone cannot determine how long the discrepancy lasted.

**Further limits.** Page-width equality at tested viewports does not establish unclipped internal views, screen reader usability or WCAG compliance. The no-egress result describes sampled browser requests only. Private screenshots remain outside this repository.

| Evidence | SHA-256 |
| --- | --- |
| green-visual.ndjson | 978bee042f1729b7f1176c3a79417dc81c1ceb535b05f3cbe26f757b7175d5ba |
| selection-visual.ndjson | 9416cd4cff5d77e8b6b84fa9f81c68372d7643f90052d6f1784d7d6df2e3c6d1 |
| repeat-visual.ndjson | bf63b2b39e13f3592c258c12a1b6fb0333fd7f76322093d60bf3f0df428fa2e1 |
| repeat-http.ndjson | fbe1cf6e8b68ddc1f8f0241b2df0397821b75a3a0c7317ce106cbb0ec11e6541 |
| repeat-room.png | 98f7d4808ca507c87300e3ac66ab5e95ce030f346238bb1f65475a26afd4eb9a |
| repeat-board.png | 175e7330f7c72d5cad524d2460a6bc73590b3b785bfdf8c91dd1b10c3ca24595 |
