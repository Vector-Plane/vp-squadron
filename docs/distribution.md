# Distribution and federation evidence

Version 1.0.0 companion · Squadron 3.0.0 · Unreleased · Linux x64 · Node 24.22.2 · npm 11.19.1

Proposed requirements (`runbook/specifications/distribution.yaml`) · Work graph (`runbook/missions/distribution/plan.yaml`) · [Earlier review](governance/delivery.md) · [Setup](deployment-profiles/README.md) · [Installer](install-update-uninstall/README.md)

This assessment concerns a local development build from an unborn Git branch. The portable record links independent observations and scope limits. Organizational release, external provider, signing, production and qualified G2/G3 review gates remain **BLOCKED**.

| Requirements | Mechanism | Local evidence | Limits |
| --- | --- | --- | --- |
| DX-1–4 | New console and draft FSM on a private Journal | Linux PTY paused during integration, resumed into OFFLINE, opened the configured console, interrupted reconfiguration and resumed. Noninteractive bare invocation exited 2. Help, version, diagnostics and preview created no user directories. | Single operator. No remote connection. |
| DX-5–6 | Existing host inventory and recognition with an adoption preview | Terminal mapped a folder containing spaces and an accented letter, retained its AGENTS.md and reopened the selected alias. | Installation metadata cannot establish account access. Pointer edits remain separate. |
| DX-7, 9, 17 | New local archive validator and private launcher | Two interim local npm packages completed install, switch, rollback and launcher removal. Digest mismatch and unsafe members were rejected. The final candidate needs separate digest evidence. | Linux x64 only. No platform signatures or automated migrations. Preserve old releases. |
| DX-8, 12 | Read-only journal diagnostics and profile checks | Invalid duplicate YAML blocked diagnostics and was preserved. Enterprise plan returned BLOCKED. CI listener and online requests failed before dispatch. | Port conflict checks occur on bind only. |
| DX-10, 15, 16 | Private project registry, typed contract links, isolated reads | Two disposable project databases retained matching hashes. A single-step inspection resumed from its receipt. Imported aliases required explicit local bindings. | No cross-project writes, remote transport or tenant isolation. |
| DX-11 | Existing Maestro with profile ceilings | Applied STANDALONE, OFFLINE and CI_CD settings separately. The default simulation used parallelism 2. Reducing parallelism and attempts to 1 blocked the same workload. Configuration restore returned the previous settings. | No external workload, live billable usage or OS resource enforcement. |
| DX-13–14 | Classification checks, hold review, historical handoff guard and snapshot replay | Private CLI snapshot of 33,447 bytes restored all 21 captured events in 1,286 ms of replay. Validation observed 23 events including two receipts. Negative drills rejected changed bytes, an occupied target, restricted history and encryption requirements. | No credentials, binaries, source, external artifacts or native sessions. Plaintext, no automatic deletion. Timings are individual measurements. |
| DX-18 | Existing authenticated Control Center extended with portfolio and data status | Twelve real Axios observations evaluated against center-v1. Chromium visited 13 views at 320 and 1320 CSS pixels, exercised keyboard pairing and search, and observed empty browser storage. | No exhaustive accessibility, desktop or other-browser certification. |

A separate reviewer identified six concerns during implementation. Changes added checks for historical handoff restrictions, data permissions before inspection, profile and setup arguments, adoption fingerprint and revision, staging ancestry and noninteractive execution, and read-only projection repairs. Independent observation is separate from qualification. The runbook index (`runbook/index.yaml`) identifies the evidence and checkpoints by sequence.

## Recheck a candidate

Follow the [build guide](install-update-uninstall/README.md), compare package and lock digests through an independent channel and use a new staging folder. Exercise first run under isolated XDG roots. Follow the [two-project walkthrough](workspaces/README.md) and [snapshot drill](data-governance/README.md). Use the reviewed sibling harness for HTTP and a separate evaluator for verdicts. Reconcile managed files and active operations before changing profiles or launching another version. On a fresh source checkout, inspect the YAML history before restoring the local database. Never substitute an earlier archive or a planning result for final build verification.
