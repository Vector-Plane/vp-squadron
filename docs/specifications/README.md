# Spec-driven workflow

Start from [constitution](../../templates/runbook/constitution.yaml), [SPEC](../../templates/specs/delivery.yaml) and [ADR](../../templates/adrs/runtime.yaml). Replace example IDs, dates, owners, scope, acceptance and provenance. Each record has its own version starting at 1. For a new product append a Plan with scoped tasks and a Catalog with unique scenario names before appending a proposed Spec. Use the CLI with --file inside the target and --execute after review. Append ADRs after the referenced SPEC. Keep drafts PROPOSED. For changed requirements append a Change with target, reason and impact, then a fresh SPEC ID. Preserve the original version.

Use `spec validate` for structure and gaps. `spec validate --strict` also rejects missing evidence. A requirement lists its type, stable ID, acceptance, tasks, scenarios and evidence IDs. The local HTTP oracle observes control and session only. No trusted project/build attestation or G2/G3 approval path is configured. Even clean structural validation cannot authorize acceptance. The implementation mission remains proposed. See the delivery requirements (`runbook/specifications/delivery.yaml`) and case catalog (`runbook/quality/catalog.yaml`).

See the [mobile observer specification](mobile.md) for the bounded local preview and the [engineering handbook](../README.md) for related design records.
