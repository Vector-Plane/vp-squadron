# Existing multi-package product

Adopt only the authorized product root. Review its instructions and keep existing source, tests and lockfiles intact. Run the following after initialization. Substitute an observed component and package. The example assumes a component named apps/web with a TypeScript dependency.

```sh
squadron foundry discover --dry-run
squadron stack inspect --component apps/web
squadron stack drift --dry-run
squadron stack resolve
squadron docs query --component apps/web --technology typescript --topic createSourceFile --offline --task compiler-review
squadron runbook validate
```

Compare both versions independently when two components pin different releases. Resolve unknowns and get independent review before proposing edits. Store a proposed migration as a separate change. To inspect authorized migration boundaries use `stack drift --legacy apps/web --destination apps/new-web --dry-run` with two existing roots.

In the Squadron checkout the [Foundry](mission-foundry.yaml) and [Intelligence](mission-intelligence.yaml) graph files exercise automatic consultation. Run `squadron mission plan --mission inspect-ts --file examples/foundry/mission-intelligence.yaml` followed by `squadron mission run --mission inspect-ts`. Inspect the task and its linked private consultation.
