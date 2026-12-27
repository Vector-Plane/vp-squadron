---
name: migration-plan
description: Assess a schema, index or tenant isolation change without applying SQL.
---

# Migration Plan

Compare expand and contract phases, read compatibility and lock risks. Identify index write cost, RLS policy and tenant boundary assumptions. Record restore prerequisites and avoid data changes without explicit authorization.

Return the migration-plan with scope, revision, evidence and remaining uncertainty. Follow repository rules and the local policy decision. Stop if permission or required independent review is missing.

## Example

Review the effect of a nullable tenant column during a staged rollout.
