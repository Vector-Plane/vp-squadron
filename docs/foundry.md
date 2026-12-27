# Project Foundry

Foundry plans a small runnable foundation under an explicit local product root. The [catalog](../config/blueprints/catalog.yaml) records immutable revisions, tools, constraints, file ownership, dependency choices, recommended commands and acceptance gates. The commands are operator instructions. Generation never executes them.

| Blueprint | Workload | Exact pins | Delivered boundary |
| --- | --- | --- | --- |
| node-web | web-api | Node 24.22.2, npm 11.19.1 | One process, two browser assets, health and readiness JSON, local interface only |
| node-cli | cli | Node 24.22.2, npm 11.19.1 | Terminal help, package version and redacted option errors |
| flutter-web | flutter | Flutter 3.35.4 stable, Dart 3.9.2 | Static web client shell with an accessible title and pinned SDK dependencies |

These are three internal blueprints. Reference-only architectures in the catalog require a separate decision and a reviewed generator. Review the [Community License](../LICENSE.md) and third-party terms before redistribution. A successful scaffold still needs business implementation, deployment decisions and independent verification.

## Reproduce a local project

Use Node 24 from the reviewed source checkout after building the CLI. Start with a fresh disposable product and inspect the [intent schema](../config/blueprints/intent.schema.json).

```sh
CLI="$PWD/dist/cli/index.js"
app=$(mktemp -d)
cp examples/foundry/web-api.yaml "$app/foundry.yaml"
cd "$app"
node "$CLI" blueprint validate
node "$CLI" blueprint inspect --id node-web --version 1.0.0
node "$CLI" init --target .
node "$CLI" foundry discover
node "$CLI" foundry plan --file foundry.yaml --dry-run
node "$CLI" foundry plan --file foundry.yaml
node "$CLI" foundry scaffold
# After reviewing scope, exact files and local evidence
node "$CLI" foundry scaffold --execute
node "$CLI" foundry reconcile
node "$CLI" runbook validate
```

Inspect the planned architecture, constitution, proposed SPEC and ADR before integrating. Read the generated README and package scripts before using npm ci --ignore-scripts, npm run build and npm start. Browser and API share an origin at 127.0.0.1 port 4319 by default. The web client fetches readiness and supports a keyboard-activated refresh. No database, identity, secret or cloud service is needed. Keep any runtime secrets outside the client bundle.

Use [CLI](../examples/foundry/cli.yaml) or [Flutter](../examples/foundry/flutter.yaml) input instead for the other workloads. Put a reviewed intent at foundry.yaml. Keep text short, in English and free of sensitive values. Unknown fields, hooks, unsupported input characters and unapproved replacements fail closed. The optional overlay permits a safe display title and, for the HTTP workload, a local port. Put organization defaults into reviewed inputs before planning. An independent-scale priority stops generation. Free-text requirements and constraints inform the review and do not constitute a machine proof of architecture fit.

Node recognition checks the active process and adjacent npm package metadata. Flutter recognition checks the first Flutter candidate on PATH for a matching stable SDK cache manifest. Metadata cannot prove the binary is trustworthy. Confirm the SDK installation independently. The Flutter template uses an original entry point, a minimal bootstrap, the officially supported Flutter SDK dependency and a lockfile generated offline. Use an approved populated Flutter cache. Use the following commands in the disposable product.

```sh
flutter --suppress-analytics --no-version-check pub get --offline --enforce-lockfile
flutter --suppress-analytics --no-version-check analyze --no-pub
flutter --suppress-analytics --no-version-check build web --no-pub
```

No generator creates product-local tests. Browser accessibility, behavior outside HTTP, mobile builds and production operations require separate observation. Relevant references include [Flutter architecture](https://docs.flutter.dev/app-architecture/guide), [web building](https://docs.flutter.dev/platform-integration/web/building), [Flutter CLI](https://docs.flutter.dev/reference/flutter-cli), [Node HTTP](https://nodejs.org/api/http.html) and [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/). Treat current online guides as provisional unless qualified for the detected release.

## Preserve existing work

For an existing product, use foundry discover and stack drift first. Review the observed product boundaries and applicable AGENTS.md files. An initial brownfield or ambiguous plan is advisory and blocked. Choose a single authorized product. Never apply an unrelated blueprint across a whole monorepo.

For a managed product change the overlay, then run foundry plan --file foundry.yaml again. Inspect the three SHA-256 values for each path. The baseline comes from the original reviewed rendering, current from the workspace and proposed from the new template. An operator can inspect the source template referenced by each catalog entry. Use foundry reconcile --file foundry.yaml to inspect and add --execute only for an approved change.

| Action | Consequence |
| --- | --- |
| CREATE | Exclusive creation after private staging |
| UPDATE | Only a path still matching its generated baseline can be replaced |
| PRESERVE | Local edits or deletions survive when the template has no conflicting change |
| UNMANAGED | Existing metadata such as README stays outside ownership |
| UNCHANGED or RECOVERED | Matching bytes require no repeated integration |
| CONFLICT | Stop before changes. Resolve manually and review a new plan |

The product journal records the attempt before integration. After interruption verify history and workspace, then use foundry reconcile with the original inputs. Matching paths are recovered and missing work may proceed. Preserve evidence of ambiguous results. Do not delete unknown files in .squadron. Private staging directories may remain after a hard stop. The writer lease and digest rechecks protect cooperating operators. Stop all other writers because the OS provides no portable conditional rename against a hostile concurrent editor.

## Extend the registry

Review an original template and its complete generated paths, installation effects and license. Keep each historical revision available under its original source paths and version. The [catalog schema](../config/blueprints/catalog.schema.json) and the compiled catalog digest gate changes. Add the source hashes and the SHA-256 digest of the JSON-serialized ordered templates array. Update the pinned catalog and schema digests in the reviewed runtime only after independent review and external verification. Keep old revisions deprecated for baseline verification. A missing historical revision blocks replacement. A new workload also requires the intent schema, runtime toolchain detector, architecture decision and acceptance rules. No remote hooks or dynamic command plugins are enabled.

## Observe the generated HTTP pair

Run the generated server from its root with `npm start`. In another terminal in that same product, select a fresh sibling and run the following with the compiled CLI path set. Use only the authorized loopback demo. Stop the listener with Ctrl+C when done.

```sh
app=$PWD
"$CLI" harness init --execute
cd "${app}-harness-e2e"
npm ci --ignore-scripts
npm run build
node dist/foundry.js --port 4319 --run-id pair1 --execute
cd "$app"
"$CLI" verify --contract foundry --run-id pair1
```

The separate evaluator checks recorded statuses, response fields and public asset digests. The observations cannot establish server identity or prove client interaction. Preserve the sibling evidence separately from any portable journal. Never publish raw observations.
