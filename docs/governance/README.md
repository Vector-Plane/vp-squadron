# Engineering assurance and operational governance

[Delivery evidence](delivery.md) · [Master protocol](../../SQUADRON.md) · [CLI reference](../../README.md) · Decision records (`runbook/architecture/decisions/`)

## From intent to an observation

```mermaid
flowchart LR
  I[Structured intent] --> S[Requirements and decisions]
  S --> D[Maestro DAG]
  W[Discovery and document locks] --> G[Impact graph]
  S --> G
  G --> P[Simulation]
  D --> P
  P --> R[Policy and capability checks]
  L[Skill and plugin pins] --> R
  R --> B[Lease and reservation]
  B --> O[Local observation]
  O --> J[Journal and checkpoint]
  J --> V[Independent review]
  V --> Q[Release proposal]
  J --> Y[YAML and private handoff]
  Y --> A[Reviewed public copies]
```

The graph of evidence can contain cycles. Only the execution DAG imposes scheduling order. The CLI accepts a bounded [intent contract](../../schemas/intent.schema.json). A human or authorized host classifies statements before ingestion. The runtime does no free-text inference. The [example](../../examples/governance/intent.yaml) mixes a concrete observation with an unresolved critical assumption. Run it in a disposable adopted project with contract.ts, a consumer, and that file copied as intent.yaml. Commands below assume the built CLI is available as squadron.

```sh
squadron intent inspect --file intent.yaml
squadron intent inspect --file intent.yaml --execute
squadron mission simulate --mission assurance --dry-run
squadron requirements validate
squadron graph export --execute
squadron trace explain --id file:contract.ts
squadron impact plan --path contract.ts
```

The critical assumption blocks dispatch. Missing oracles, ambiguous links, unmapped sources and missing verified evidence require investigation. A changed submission creates a proposal referring to the original intent and affected tasks. It cannot rewrite the original requirements. Historical approvals and evidence cannot be inferred from a proposed change.

### Decide a request and read its history

The operator approves or rejects one exact text. The preview shows the text and its digest. `--execute` shows the text again and records the decision after [a new code that you type](#decisions-with-a-typed-code). `--digest` is optional and has to match.

```sh
squadron intent approve --mission assurance
squadron intent approve --mission assurance --execute
squadron intent reject --mission assurance --id change-ID --execute
squadron intent approve --mission assurance --id change-ID --successor assurance-2 --execute
squadron intent history --mission assurance
squadron intent history --mission assurance --json
```

Without `--id`, the decision covers the mission request. With `--id`, it covers one proposed change. Approving a change creates the request of a new mission, linked through `supersedes`. The earlier request and its mission lock stay as they were. Each mission has at most one successor, and a recorded decision is final. To change your mind, submit different content. While that change is undecided, `readiness` stays blocked. A request with an unresolved critical ambiguity cannot be approved.

`intent history` reads the journal and records nothing. It follows predecessors and successors and lists requests, proposed changes, approvals, refusals and mission plans in order, with their origin, record revision, digest and journal sequence. `IMPORTED` marks events that came from a released or quarantined import. An imported decision, approval or refusal, does not count here until the operator repeats the same decision after `recovery release`. That adds a new local record named after the import and keeps the imported one. The opposite decision is refused. So is an approval whose successor does not match the approved text (`SUCCESSOR_ALTERED`). A missing or altered link appears under `gaps`, with status `INCONCLUSIVE` and exit code 2. `readiness` explains whether the request is approved with no undecided change. A mission that was replaced by a successor reports `MISSION_REPLACED` and must not be delivered. A mission planned before its request, or for another text, reports `PLAN_NOT_BOUND`. That gap stays in the history of its successors, even when they are approved. A [delivery](../delivery/README.md) needs `readiness` to be approved when it is prepared, checked and confirmed. An agent task of a mission that has a request needs the same before each call. Without it, the task waits with the reason and nothing is reserved. Record the decision and use `mission resume`. If the request was rejected or replaced, continue in the new mission. A mission without a request runs as before, and so do tasks without an agent.

The history also lists each delivery of these missions with its commit, the digests of the accepted diffs, the confirmation and any delivery that took it back. It reads their existing records. `DELIVERY_NOT_BOUND` marks a delivery prepared for another request text, and `AUTHORIZATION_MISSING` marks a commit without its receipt. Agent runs and refused diffs are not listed. Commits made outside a delivery are unknown to it.

Request text is untrusted data. It never grants permission, the existing sensitive-value check applies before it is stored, and the text view prints it quoted with control characters escaped. These decisions use the local account as `local-operator`. They are not independent approvals and prove nothing about who typed the command. An earlier build can open a journal with these records. It lists them as ordinary changes and ignores the decisions.

Impact uses TypeScript discovery, declared relationships and the reverse closure of current and previous edges. Changed or removed nodes can still expose prior consumers. The report separates direct change, potential impact, unresolved paths, recommended review level and regression scope. A broad review is appropriate for shared contracts or identity signals. Runtime dispatch, unseen clients and external dependencies require additional observations. Treat every imported record as private, untrusted data.

## Policies and intervention

### Git access

When `git.read` is denied, protected journal views substitute `NOT_ALLOWED` for Git object IDs. This affects the response. The underlying evidence and the workspace plan retain their original identifiers. A workspace checks each member's policy separately. An aggregate view cannot assume that a narrower restriction belongs to an unrelated mission.

Live inventory and source comparison require Git access. A refusal does not mean the project is unversioned. Inspect existing receipts before resuming a delivery. Restoring read access cannot grant permission to commit or retry an operation whose result is unknown.

The [versioned defaults](../../config/governance/policy.yaml) are copied only when absent. Edit the authorized product's .squadron/policies/governance.yaml under maintainer review. The [schema](../../schemas/governance-policy.schema.json) bounds limits. The runtime also validates exact capability names, namespace wildcards such as plugin.* and the global wildcard. Unknown names invalidate the bundle. Scoped restrictions accumulate, including when a caller cannot establish a narrower scope. Core prohibitions cannot be relaxed through these files. The operator must protect the installation, policy directory and database with OS access control. Enforcement covers this runtime's mediated commands. It cannot confine unrelated native tools or people sharing its account.

| Decision | Owner | Evidence and intervention |
| --- | --- | --- |
| Critical ambiguity | Product decision owner | State the alternative behaviors and impacts. Review a change and replan |
| Broad contract, privacy or authorization impact | Project owner and qualified security or architecture reviewer | Inspect graph gaps, affected consumers, isolation and external evidence |
| Local reversible action | Authorized operator | Preview the scoped change, confirm limits and inspect the resulting receipt |
| Staging, committing or release | Authorized human principal | Bind purpose, scope, digest, policy and expiry. Verify required attribution and independent gates |
| External egress, destructive effects, production or paid services | Responsible owner with explicit platform permission | Block unsupported adapters. Require exact target, cost limits, recovery and separate authorization |

```sh
squadron tools list
squadron tools inspect --id workspace.read
squadron policy explain --action git.commit
squadron tools authorize --action network.send
squadron tools invoke --action workspace.read --path contract.ts --execute
squadron tools invoke --action report.write --path contract.ts --execute
squadron approval status
```

Only the two generic gateway operations above are callable through tools invoke. They use bounded files from the pinned discovery inventory. The read returns a digest and byte count. The write records that metadata in the journal. Other registered actions require their dedicated adapter. Authorization queries cannot issue grants. Use `approval revoke --id delivery-NAME` to preview the revocation of a delivery, then add `--execute` to record it. No code can commit it afterwards, so prepare a new delivery to commit the work. `REVOKED` always names the `delivery` it is about. Every other answer starts with "Nothing was revoked" and exits with an error: an unknown ID (`APPROVAL_UNKNOWN`, with up to five approvals that can still be revoked), a commit that has started or is done, or another process that is writing. Repeat the command in the last case. `delivery-d1` means delivery `d1`, also when another delivery is itself named `delivery-d1`. The approval of that one is `delivery-delivery-d1`. A trusted embedding can have grants that this journal does not know. `--external` records a deny receipt for such an ID in advance. It answers `RECORDED`, says that no existing approval was found and affects no delivery. Revocation confers no privileges. A trusted embedding can use the exported governance and trusted-commit contracts with external Ed25519 public keys, a single-use grant, and an operator-controlled callback. No signing key, trusted authority or committer is installed by default. Review [Git limitations](../skill-engine/README.md) before integration.

## Decisions with a typed code

Some decisions belong to the project owner. With `--execute`, the commands below show everything that the decision covers and then a new code of six digits. Type it to record the decision. Enter, a wrong code or 30 minutes end the request without a record, and the next request has another code.

| Decision | Commands that ask for a code | No code |
| --- | --- | --- |
| Work of an agent | `mission decide` and `agents review`, for every answer | |
| Consent and spending | `agents allow`, `agents settle`, `agents limit` with a higher limit | A lower limit, `agents limit --calls` |
| Work without you | `mission autonomy --mode CONTINUOUS`, `schedule activate` | `--mode ASSISTED`, `mission pause`, holding or ending a schedule |
| Requests and lessons | `intent approve`, `intent reject`, `lesson approve` | `lesson revoke` |
| Commits | `delivery commit` | `approval revoke` |
| Imported copies | `recovery release`, `recovery settle` | |
| Settings | `config apply`, `config restore`, and `setup` when it changes saved settings or creates them in an existing project | `init`, and `setup` of a new project that keeps the saved settings or creates the first ones. See [the exact rule](../deployment-profiles/README.md#declarative-path) |
| The installation | `install`, `update`, `rollback`, `uninstall` | |

**This prevents carelessness, not intent.** It does not stop an agent that can run commands in your account and decides to go around it. Such a program can open a terminal of its own, read the code and type it. It can also change files directly. `confirmation: TYPED_IN_TERMINAL` in a record therefore says how the answer arrived, not who gave it. A stronger barrier is to run the agent under another system account.

Other commands change something without a code, so an agent with a terminal can use them. They still need `--execute` where they have it, and the policy applies.

- **Can spend, within the consent and limits that you already gave:** `mission run`, `resume` and `advance`, `maestro serve`, `submit` and `resume`, `agents run` and `agents inspect`.
- **Can delete work:** `agents clean` removes the copy of a run. If the copy has uncommitted files, it needs the digest that the preview shows.
- **Can change files, tools or the journal:** `foundry scaffold` and `reconcile`, `exchange install`, `pin` and `enable`, `plugins activate` and `invoke`, `skills run`, `tools invoke`, `host configure`, and `workspace run` and `resume`.
- **Others:** `mission plan` only records a plan. `session resume` continues a mission, but refuses one with agent tasks. `mission acknowledge` only stops an alert. `delivery reconcile` only finishes a commit that you confirmed.

This is not a list of every command that writes.

The commands need an interactive terminal, without `CI`, `--json` or `--non-interactive`. Otherwise they answer `TERMINAL_REQUIRED` and record nothing. No option skips the code. `--digest` and `--confirm` are optional: they have to match what the screen shows and never replace the code. Without `--execute` the preview works everywhere and never shows a code.

Text from an agent is escaped and stays behind a `|` margin in every row, so it cannot act on the terminal or pass as a line of Squadron. Do not make the window narrower while you read, because the terminal can then break those rows again. A recording of the terminal keeps the code, which has no use after the request.

Type the code. A paste that the terminal marks is refused, and what arrived before the question is dropped. Both protections have limits. Without marks, as with `TERM=dumb` or a terminal that does not support them, Squadron cannot tell a paste from typing. A program that controls the terminal can type the code.

Other commands can write while you read. The code counts only for what the screen showed. If anything on it changes meanwhile, nothing is recorded. Records of earlier builds stay valid and have no `confirmation`. Neither has the record of a revoked lesson or of a schedule that is held or ended, because nobody types a code for that. The first builds with typed codes repeated the value of the approval there. Some records are kept outside the journal, where earlier builds also read them: the consent, the limit, a cost that no project holds and the cost of a run that the journal lost. They have no `confirmation` either. For these, only the result of the command shows it.

## Scheduling and operations

```sh
squadron budget forecast --dry-run
squadron mission simulate --dry-run
squadron mission plan --mission localcheck
squadron mission run --mission localcheck
squadron budget status --mission localcheck
squadron observe timeline --after 0
squadron observe trace --mission localcheck
squadron checkpoint list --mission localcheck
```

Simulation computes waves, equal-weight critical path, overlapping write sets, local eligibility, missing version evidence, minimum timer duration and attempt ranges. Durations exclude unknown parser and provider time. No network, charge or scheduling occurs in simulation. Revalidate at use. The local controller bounds parallelism, attempt count, task deadlines and active time. A recorded operator pause stops both clocks until an explicit resume. A crash or an interruption without a recorded pause keeps consuming them. `budget status` reports `elapsedMs` without pauses and `pausedMs` separately. Resuming after a recorded pause continues the same attempt, and timer work restarts from zero. A crash without a recorded pause uses another attempt. Charges are attempt units. A reserved identifier can be reconciled, a settled identifier cannot be reserved again. Exhaustion blocks further useful work. Synchronous filesystem calls are cooperative and can exceed a deadline before control returns. Token costs, tenant fairness, CPU and memory quotas, provider pricing and billable usage are unavailable.

The local timeline exposes bounded journal pages, decision and attempt identifiers, elapsed samples and histogram buckets. Continue with --after using the last displayed sequence. Review missing links before drawing conclusions. An interrupted operation needs lease expiry, inspection of source and outputs, and reconciliation before resume. Do not replay effects. Initial engineering targets are zero uncorrelated assignments, one checkpoint per completed wave and local recovery within two minutes for a small disposable mission. These targets are unproven for general workloads. Back up the journal and matching source and artifacts. Protect history under project retention policy. There is no external telemetry sink or automated deletion.

## Trust, proposals and publication

```sh
squadron trust inventory --execute
squadron trust sbom
squadron provenance record --id candidate --path contract.ts --execute
squadron provenance verify --id candidate
squadron release propose --id candidate --version 1.0.0 --execute
squadron release readiness --id candidate
squadron conformance catalog
squadron conformance run --execute
squadron conformance report
```

The inventory reuses the technology graph. The CycloneDX 1.6 JSON projection explicitly marks incomplete composition. Treat inferred components, license metadata and provenance as leads for review. No advisory scan, signature, builder identity, SLSA level or legal conclusion is implied. Byte verification and workspace freshness are separate. A changed digest rejects the proposal. A matching unsigned artifact still lacks verified acceptance and deployment authority. Review compatibility, rollback and monitoring independently. There is no deploy or destructive rollback action.

The [catalog](../../config/governance/conformance.yaml) groups protocol invariants. Running it validates relationships and snapshots relevant records as NOT_EXECUTED or INCONCLUSIVE. Separate observations and independent assessment supply scoped verdicts. A successful structural validation can still report approval BLOCKED. Exit 1 denotes invalid input or a runtime error. Exit 2 covers explicit negative or unavailable outcomes, including requests for approval. Inspect nested statuses even after exit 0.

Review the [public policy](../../examples/governance/public.yaml) before running docs project --file examples/governance/public.yaml --execute in this checkout. It enables four additional reviewed summaries and public technology aggregates. Run docs build and inspect the result locally. This cannot publish software, private catalog entries or raw evidence.
