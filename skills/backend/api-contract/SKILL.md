---
name: api-contract
description: Design error, validation and idempotency behavior for an HTTP contract.
---

# Api Contract

Define request bounds, identity, tenant and authorization checks. Specify state change, response schema and replay behavior under the same key. Document conflict and timeout follow-up reads.

Return the contract-table with scope, revision, evidence and remaining uncertainty. Follow repository rules and the local policy decision. Stop if permission or required independent review is missing.

## Example

Submit twice under one idempotency key and inspect the second response externally.
