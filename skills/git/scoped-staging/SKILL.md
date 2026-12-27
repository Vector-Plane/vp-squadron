---
name: scoped-staging
description: Plan staging boundaries without changing the index.
---

# Scoped Staging

Compare authorized paths, working tree, ignored files and index. List unrelated or mixed changes separately. Request a reviewed selection and recheck the resulting index. Do not issue staging commands.

Return the staging-plan with scope, revision, evidence and remaining uncertainty. Follow repository rules and the local policy decision. Stop if permission or required independent review is missing.

## Example

Separate an unrelated local configuration edit from the planned diff.
