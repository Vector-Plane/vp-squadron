# Local HTTP observer

Install in its own sibling directory with Node 24. This scaffold targets the Squadron loopback service and its disposable session API. Adapt the versioned catalog, workflows and separate oracle together for another product.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
node dist/cli.js catalog
node dist/cli.js plan --scenario all
node dist/cli.js run --port 4317 --execute --run-id sample --seed 99
node dist/cli.js observe --run-id sample
node dist/cli.js report --run-id sample --execute
node dist/cli.js reproduce --run-id sample --port 4317 --execute
node dist/cli.js cleanup --port 4317 --execute
```

Use an authorized, disposable Squadron service only. No remote host, redirects, proxies or real credentials. Explicitly supply the port on each invocation if it differs from 4317. Confirm the process listening on that port before enabling traffic. Stop with Ctrl+C. Each completed session workflow attempts logout. Expiry is 120 seconds from session creation. Cleanup separately sweeps expired demo sessions, leaving active sessions alone. On abrupt interruption allow the TTL to elapse before sweeping. Or stop the disposable server to destroy all its trial sessions. Preserve interrupted evidence for investigation.

| Option | Bounds and defaults |
| --- | --- |
| `--scenario` | all (default), control, session |
| `--environment` | local only |
| `--persona` | alpha (default), beta |
| `--seed` | 0 through 2147483647, default 42 |
| `--rate` | 1–20 scheduled requests/sec, default 8, paired burst for concurrent replay |
| `--concurrency` | 1 or 2, default 2 |
| `--deadline` | 1000–60000 ms, default 30000, per-call cap 1500 ms |
| `--port` | 1024–65535 |
| `--run-id` | unique alphanumeric identifier, hyphens and underscores allowed after first character |
| `--execute` | enable local traffic or write a summary with report |
| `--dry-run` | override execute |

A full run schedules 20 requests. Reproduction reuses payload seed, actor, scope, concurrency and pacing, with fresh resource, run, session and correlation identifiers. Choose seeds 0 and 99 to exercise each valid limit. Requests with invalid inputs use fixed neighboring values. The CLI returns exit 2 for incomplete collection and 1 for invocation errors. HTTP errors remain observations. Inspect the restricted JSONL and its YAML manifest under evidence. Report files contain collection counts only. A separate Squadron verifier checks the versioned contract. The local observer cannot judge application correctness, visual UI behavior or infrastructure health.

## Foundry web blueprint

After building the sibling, run `node dist/foundry.js --port 4319 --run-id pair1` for the fixed local journey. Add --execute to send seven synthetic requests to a reviewed, disposable node-web instance. The collector keeps status, timing, selected response metadata and body hashes. It never stores bodies or evaluates application correctness. From the product run `squadron verify --contract foundry --run-id pair1`. Inspect launch provenance separately.

## Workbench service

Start an authorized disposable loopback service on port 4320 with `squadron ui --port 4320`. Use a new run ID from the sibling directory. The collector accepts the ephemeral pairing file over stdin only. It performs a metadata refresh and logout. No response bodies, session data or pairing material are persisted. Inspect transport outcomes separately and evaluate the evidence from the product with `verify --contract center --run-id center1`.

```sh
node dist/center.js --run-id center1 --port 4320 --execute < ../app/.squadron/workbench.key
```

## Optional Squadron development observations

These scripts concern the Squadron reference distribution itself. Use a reviewed sibling checkout and disposable workspace only. The generic scaffold still observes the selected product HTTP API.

- `node src/planning.ts` previews journal changes. Use a new disposable owner, then follow the printed command for a fresh campaign.
- `node src/workbench.ts 4352 < "$DISPOSABLE/.squadron/workbench.key"` observes local HTTP and one short-lived pairing. Start the disposable Workbench on 4352 first. Never use an operator key.
- `node src/release.ts` previews an unsigned package campaign. Execution requires a reviewed sibling named vp-squadron, an explicit run ID and Linux release prerequisites. No system installation or publication.
