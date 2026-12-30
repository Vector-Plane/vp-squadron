# Skill Engine 1.0

Skills describe a procedure and a minimum competency. The reviewed local interpreter controls actual actions. External tools, plugins and editors do not inherit approval by loading Markdown.

## Local use

Use the compiled CLI in an adopted project, substituting its absolute path for `squadron` when running from source. Keep the task ID stable. For a Maestro DAG, supply the existing mission and task IDs so resolution can infer the action and technology.

```sh
squadron skills list
squadron skills discover --dry-run
squadron skills validate
squadron skills inspect --id squadron.discovery.inventory
squadron skills resolve --task survey --intent inventory --component .
squadron skills lock --task survey --intent inventory
squadron skills run --task survey --intent inventory --execute
squadron skills resume --task survey --intent inventory --execute
squadron runbook skills
```

Inventory executes a real bounded discovery and compares the current fingerprint with the recorded base. A completed matching attempt replays its receipt. Resolve drift, capture a new reviewed baseline and use a new task ID when scope, evidence or authority changes. An interrupted read allows at most two attempts. External or ambiguous operations must be reconciled separately. A handoff, a timer, a Foundry preflight and a Git operation each use the corresponding dedicated runtime. Generic invocation only supports inventory. A read-only dry run suppresses journal writes.

## Catalog and competency

| Scope | Mode | Qualification and evidence |
| --- | --- | --- |
| inventory and digest | Local deterministic observation | G0 scoped inventory, version and policy checks. Only the inventory analyzer has existing ACH calibration. |
| wait, handoff and Foundry | Pinned instructions and dedicated observer or planner | G0 preflight only. Does not qualify an architect or authorize generation. |
| Git status, validation and preparation | Local deterministic guard | G0 guard requirement. Local operator review remains necessary. |
| Domain, governance, staging, branch, PR, release, review and recovery guidance | Manual, REVIEW_REQUIRED | G2/G3 profile thresholds. No automatic dispatch, grading, mutation or approval. |
| Third-party import | Quarantined metadata | Unknown. External claims cannot become bundled trust. |

The source catalog has 41 entries, including 13 existing instruction packages. Six bounded first-party mechanics are enabled. ACTIVE only describes runtime enablement of a pinned mechanic. It gives no human authorization, publisher attestation, specialist grade or independent acceptance. External signed package verification and registry downloads are unavailable.

Policy checks precede loading execution context. The engine resolves exact transitive dependencies in order, rejects collisions, invalid ranges, cycles and declared conflicts, and fails closed on unavailable tools, unknown versions or revoked pins. A task receives only selected instructions and compact documentation evidence. In the absence of independently measured effectiveness, ranking uses the applicable reviewed procedure, smaller context and stable ID. Do not accept an unverified claim from a handoff. Recheck actual symbols and installed versions.

`skills export --id squadron.discovery.inventory` returns a portable JSON pack including the manifest, instructions and lock. Handle it privately. Native hosts support different skill locations and commands. No native settings or hooks are installed. No enforcement travels with this output. Review manual material through `skills inspect` and the source directory.

## Authoring and local trust

1. Review the [Agent Skills format](https://agentskills.io/specification) and [repository conventions](https://agents.md/). Start with [impact-notes](../../templates/skill/impact-notes/skill.yaml). Use the same lower-case name in the directory and SKILL.md. Keep the description synchronized.
2. Validate the [manifest](../../schemas/skill.schema.json). Specify a stable namespace, exact version, actual owner, license or UNLICENSED, applicability, trigger, inputs, output, acceptance, required tools, effects, validators, budgets and review obligations. Restrict references to package files and the installed protocol. Neither declared tools nor requested permissions confer privileges.
3. In an authorized target, place each reviewed directory under `.squadron/skills/<name>` or a namespace subdirectory. Use `skills validate --file proposals/impact-notes` for an individual source. Use `skills discover` for a bounded project rescan. Name and version collisions are rejected. Never mount an untrusted script in a host auto-execution location.
4. Use `skills install --file proposals/impact-notes --dry-run` first. Adding `--execute` records only a quarantine receipt. No code is copied or run. `skills plan-update --file proposals/impact-notes` reports the candidate. `skills approve` is blocked pending a trusted reviewer. The released local catalog accepts only reviewed bundled assets. The catalog digest in src/skills/pin.ts covers the reviewed [catalog](../../config/skills/catalog.json). Each package hash covers ordered filenames and bytes, separated by NUL. Re-pin through a reviewed code change. An update needs a version change, compatibility review and new task lock.
5. For a bundled package, `skills deprecate --id ID` or `skills revoke --id ID` previews impact. Only an authorized maintainer should add `--execute`. Revocation persists across replay, prevents reuse and cannot be softened by deprecation. No skill-owned files are erased. Restore an independently reviewed version and replan affected tasks rather than rewriting evidence.

Use [the default overlay](../../config/skills/defaults.yaml) as the starting point for `.squadron/policies/skills.yaml`. The [policy schema](../../schemas/skill-policy.schema.json) accepts only additional prohibitions, mandatory IDs, exclusions, bounded context and stricter Git requirements. Each overlay has scope, target, deny, mandatory, exclude and contextBytes. Use * as a quoted target for all contexts. Organization, workspace and project controls accumulate. Component, domain, specialist, mission and task rules narrow applicability. Unresolved contexts conservatively apply restrictions. Higher-level denials and required controls cannot be removed. The [lock schema](../../schemas/skill-lock.schema.json) covers the exact ordered dependency tuple and policy hash. SQLite and journal-backed private YAML carry lock history. A replacement host must restore the journal and use the same trusted package.

## Git guard

```sh
squadron git status --dry-run
squadron git validate-message --file message.txt --dry-run
squadron git commit-message --dry-run
squadron git commit-message --task reviewed --file message.txt --execute
squadron git commit --task reviewed --file message.txt
```

The preparation step requires a real, authorized, nonempty index. The fourth command records a reviewed plan only. The final CLI command checks for stale staged data, message and policy and always blocks in the absence of a trusted host adapter. `git status` and `git commit-message` list each staged file with its change letter (`A`, `M` or `D`) when the whole index is eligible. The list has at most 100 files and does not show the content of the diff. No command stages, commits, pushes, rewrites history, installs a hook or changes identity. The optional [embedding boundary](../../src/skills/authorization.ts) accepts only a trusted host callback and independently provisioned public-key authority. It checks the signed one-time scope and reserves the grant before delegation. A host must preserve the caller’s existing hooks, Git identity and signoff. After a host action the adapter reads the resulting commit, compares the exact message, staged tree and parent, and flags drift. A crash leaves a spent reservation for manual reconciliation. No authorized live commit or signing service was available, so this path remains unverified.

Linux Git inspection uses the system executable with bounded arguments, no ambient credentials, disabled external diff and text conversion and a private local Git root. Unsupported Git layouts, dynamic filters, linked worktrees, broad or sensitive paths, binary files and oversized output need separate review. All staged paths must already be in authorized scope. Proposal text describes observed files, never an inferred business change. Confirm intent manually before any action.

A staged diff or message that resembles a credential is refused. The result names the file, line and side in `sensitiveAt`, or the message line in `sensitiveLine`, and never repeats the text. A file name that holds a credential is shown as `REDACTED`. In program source, a keyword may be assigned a constructor call when its arguments are plain names and the call ends its line. Messages, configuration and prose have no such exception. Other assignments after `password`, `secret`, `token`, `api_key`, `access_key` or `authorization` stay refused, including function calls and type annotations. A value on the line below its name counts too, in a diff, a message or the output of a check, across blank lines, comments, an opening quote or parenthesis and a YAML block mark. A nested YAML key is not a value. Separate hunks and files are never joined. A value that is concatenated, encoded or too far from its name for the diff context can pass.

The header follows a strict subset of [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). Types, scope vocabulary, a 72-character ceiling, imperative English verb vocabulary, body separation, promotional attribution, unverified references, DCO and common sensitive patterns are deterministic checks. The validator uses [Git trailer parsing](https://git-scm.com/docs/git-interpret-trailers) for actual files and conservative terminal-block parsing for in-memory drafts. Automatic coauthors are prohibited regardless of case. A technical reference such as `fix(adapter): preserve Codex response metadata` is allowed. Required attribution conflicts block rather than falsify authorship. Semantic truth, legal duties, authorship, all languages and arbitrary secret formats cannot be determined mechanically. Verify them independently. See [staged diff](https://git-scm.com/docs/git-diff) and [Git commit](https://git-scm.com/docs/git-commit).

## Evaluation and learning

Use `skills evaluate` for package validation and `skills evaluate --file labels.yaml` for up to 32 synthetic Git message cases in an isolated disposable product. Supply version 1, skill squadron.git.message-validation, a non-sensitive reference and a samples array with message and expected fields. Use VALID or BLOCKED labels established independently. The evaluator records input hashes, timings, agreement, false acceptances, false rejections and a previous score only for the identical dataset. A disagreement fails the run. No grade, release or automatic policy promotion follows. Per-model token cost, broad domain efficacy and transfer reliability remain unknown. Keep labels outside the product repository. For a measured guard evaluation, inspect the journal path and use `skills propose --id squadron.git.message-validation --task EVALUATION_UUID --execute` to record a review proposal. Require a new reviewed version, repeat the comparison, monitor the result and preserve the previous evidence.
