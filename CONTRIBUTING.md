# Contributing to Squadron

Read the [community license](LICENSE.md), [governance](GOVERNANCE.md), [code of conduct](CODE_OF_CONDUCT.md) and [agent instructions](AGENTS.md). Free forks and modifications are welcome. Keep notices and credit. Submit only material you can share on those terms. Describe any third-party code and its license. Do not remove historical attribution or invent a signoff.

1. Follow the [quick start](README.md#quick-start) in a trusted copy with the pinned Node major. Create a separate disposable product. Run doctor and inspect the proposed setup before persisting changes.
2. Describe the problem using [the issue template](templates/community/issue.md). Propose a [design decision](templates/community/rfc.md) for consequential changes. State the expected outcome, scope, non-goals, compatibility and rollback.
3. Keep the change small. Document skill and plugin contributions with their actual trust level, permissions, dependencies and operating limits. See [skills](docs/skill-engine/README.md) and [plugin SDK](docs/plugin-engine/README.md).
4. Run npm ci --ignore-scripts, npm run typecheck, npm run lint and npm run build. Inspect dependency changes and install hooks. Keep behavioral scenarios in a separate sibling harness. For a template change, synchronize reviewed source only. Use Axios for real HTTP operations without in-harness assertions or product imports. Run terminal checks separately. Record missing checks and obtain independent evaluation. Do not add product-local tests or alter existing checks to hide a regression.
5. Submit the reviewed diff, acceptance links and sanitized evidence through a maintainer-approved channel. Preserve genuine DCO requirements. Use the Git guard for proposed Conventional Commits. No automatic staging, commit, AI credits, push or release. Keep private source, local state, contacts of others and security details out of reports.

Report vulnerabilities through [SECURITY.md](SECURITY.md). A passing build grants no publication authority.
