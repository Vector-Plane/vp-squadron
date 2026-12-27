---
name: approved-commit
description: Review an exact commit authorization and reconcile the result.
---

# Approved Commit

Bind authorization to the project, head, staged diff, message bytes, expiry and active policies. Stop on stale plans or conflicting attribution. Preserve hooks, DCO and identity. Inspect the resulting commit without rewriting it.

Return the authorization-review with scope, revision, evidence and remaining uncertainty. Follow repository rules and the local policy decision. Stop if permission or required independent review is missing.

## Example

A changed staged hunk invalidates the previous request.
