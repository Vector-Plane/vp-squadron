# Adopt a product

Build from the [repository README](../../README.md). Keep the absolute CLI path in your shell when switching products. Run from the product root or a trusted parent. Review local policies and protected paths before scanning. Add product-specific exclusions to .squadronignore with owner permission. Use Git ignore syntax. Do not place a protocol checkout over a product or nest Git repositories. Keep the observer in an authorized adjacent directory.

For a new installation run `node "$CLI" init --target . --dry-run`. Check the project type and coverage. Repeat without --dry-run. The CLI refuses existing runbook or protocol directories. A manually adopted project needs a reviewed migration. No automatic merging takes place. Review the protocol and decide whether to add the pointer to existing agent instructions. Keep private state out of version control.

For a monorepo, choose one product directory explicitly. The discovered products array is a candidate list. Confirm shared contracts and coordinate changes outside the selected root separately. Record baseline checks only after reviewing scripts. Recognition leaves the gate REVIEW_REQUIRED. The read-only demonstration is permitted before any feature edits. On a fresh checkout with reviewed Squadron event YAML, use runbook restore --execute and runbook validate.

For an independent packaged installation, build a local tarball with npm pack and inspect its contents. Install only into a dedicated tools environment, outside the target. Keep that environment's lockfile. This project has no published registry release.
