# Proposed decisions

ADR on runtime and persistence (`runbook/architecture/decisions/runtime.yaml`) selects TypeScript and the Node 24 built-ins. SQLite simplifies transactional ownership and avoids an external database dependency. Its Node API may change. Lock Node and test upgrades in a disposable copy. Separate YAML files alone would make concurrent ownership harder.

A static allowlist keeps operational records out of the renderer. A read-only action vocabulary limits unattended consequences. The trade-off is explicit manual transfer for actual implementation work. New ADRs link to the earlier ID through `spec.supersedes`. The old file remains. Approval and effective supersession require an authorized owner outside this build.

See [ADR S17-01](mobile.md) for the mobile observer boundary and [the evolution plan](../roadmap/evolution.md) for related proposals.
