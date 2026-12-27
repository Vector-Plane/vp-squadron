# HTTP observation and recovery

## Scope and trust boundary

The optional server binds IPv4 loopback. Run on a trusted, single-user, disposable machine. Local processes can read an allowlisted mission state and create synthetic sessions. The constant client header rejects casual browser requests. It provides no local process authentication. The service rejects foreign Host and any Origin, never grants CORS access and offers no administrative mutation of a project. Never reverse proxy it, bind a public interface, forward the port or place real data in a trial. The harness fixes the host, disables proxies and redirects, limits bodies, accepts only synthetic personas and requires deliberate execution. Verify the listener before sending traffic.

## Reproduction

Use two terminals. Set the same absolute `CLI` variable in both to the built `dist/cli/index.js` in this repository. Start at the adopted product root in each. Select an existing planned mission or plan the default one first.

```sh
node "$CLI" mission status --mission demo
node "$CLI" api serve --mission demo --port 4317
```

In the second terminal scaffold once if the sibling does not exist. An existing sibling is preserved. Inspect the template and lockfile before installation.

```sh
node "$CLI" harness init
node "$CLI" harness init --execute
node "$CLI" harness catalog
(
  cd "../$(basename "$PWD")-harness-e2e" || exit 1
  npm ci --ignore-scripts && npm run build &&
    node dist/cli.js plan --scenario all &&
    node dist/cli.js run --execute --run-id local1 --port 4317 --seed 99
)
node "$CLI" verify --run-id local1
node "$CLI" evidence list
```

Use a new identifier for each run. See the [observer guide](../../templates/harness-e2e/README.md) for pacing, reproduction, reporting and cleanup. Stop the local server with Ctrl+C. Retain evidence in the restricted sibling and archive manifest and JSONL together. Hashes detect changes against a trusted recorded digest. They cannot authenticate the source. Attach the observed revision, process identity and run ID to the mission at capture time. Never reuse observations for a different build or project.

## Contract http-v1

Each response uses JSON media type, disallows caching and echoes its unique correlation ID. The verifier consumes sanitized observations independently of the observer. The default complete journey uses 20 requests.

| Journey | Acceptance |
| --- | --- |
| Control | GET /v1/status returns 200, squadron/v1 and a mission state or UNKNOWN. POST returns 405. An unknown route returns 404. |
| Session | Anonymous read returns 401. Two synthetic tenants each receive a session via POST /demo/session with 201. |
| Boundary | Values 0 and 101 return 422. Seeds 0 and 99 select the valid endpoints 1 and 100. |
| Replay | Two identical POSTs to the same resource yield one 201 and one 200. Both return the same item. A different value conflicts with 409. |
| Isolation | Reading the item returns the original value for its session. The other session receives 404. |
| Removal | DELETE returns 204. A follow-up read returns 404. |
| Revocation | Logout returns 204 for both. A read with the revoked session returns 401. Renewal returns 201 and a final logout returns 204. |

Run the paired replay at concurrency two and inspect recorded client timing before claiming request overlap. With concurrency one it checks serial replay. Separate session namespaces demonstrate session isolation only. They provide no proof of production tenant authorization. The API limits active synthetic sessions to 32 with one item per session. Session tokens remain in memory. Stale sessions become unusable at 120 seconds and are purged on the next demo request. A separate cleanup observation is outside this contract.

VERIFIED applies only to the recorded contract. Missing or partial journeys are INCONCLUSIVE, observed contract deviations are VIOLATED, missing files are NOT_EXECUTED and invalid artifacts are BLOCKED. Independent release approval still requires trusted provenance, review and coverage of the actual target. The command does not evaluate UI, secrets handling beyond selected fields, non-HTTP traffic, production auth, mission scheduling or general fault tolerance.

## Bounded interruption exercise

Use only an isolated server started for this exercise. Confirm baseline with a full run. After cleanup stop that foreground service once. Collect one control-only run at the same port, limited to three requests and a 5 second deadline. The hypothesis is that a stopped listener yields visible transport errors and no verified gate. Abort if a different listener is present. Restart the same build on the same mission and repeat a full run under a fresh ID. Verify the outage and recovery separately. Reconcile the original mission from CLI status before resuming work. Compare times using a separate operator clock when measuring recovery. Stop on unexpected writes, target ambiguity or a breached deadline. No automated infrastructure fault adapter is enabled.
