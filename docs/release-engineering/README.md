# Local development candidates

**The release gate is blocked.** The source tools build unsigned Linux x64 candidates for private inspection. No download link, trusted key, native runtime bundle, package repository, production release or cloud mirror exists here. Keep distribution local until the owner approves the exact revision, evidence, license review and signatures.

## SPEC REL-1 · Artifact contract

Build from a reviewed checkout with a compatible external Node 24 runtime (24.14 through 24.x), npm 11 next to the Node executable, GNU tar, gzip, dpkg-deb and a non-root account. Reserve at least 256 MiB in both the project volume and /tmp. The measured host used Node 24.22.2, npm 11.19.1, GNU tar 1.34 and dpkg-deb 1.21.22. The local build expects locked dependencies already available. Follow the [private installation guide](../install-update-uninstall/README.md) to prepare a fresh checkout.

From the repository root, inspect current changes and build the reviewed source first. Never reuse a directory with stale compiled modules.

```sh
git status --short
npm run typecheck
npm run lint
npm run build
npm run build:ui
node node_modules/typescript/bin/tsc -p release
node node_modules/eslint/bin/eslint.js release/*.ts
node release/build.ts --candidate local-ui
```

Read the plan. To assemble that candidate in a new private directory, use the following command.

```sh
node release/build.ts --candidate local-ui --execute
```

The release tools write only a fresh directory under `release/output` and temporary staging directories. They use `npm pack --offline --ignore-scripts` with a private temporary cache. Review package inputs, lockfiles and build outputs first. Building runs the compiled distribution validator from this checkout and system packaging tools. It assumes a trusted build host and does not sandbox arbitrary source. A project npmrc blocks packaging. No package is installed on the OS.

A package contains the Workbench by default. Install its locked dependencies through the approved local preparation process before `npm run build:ui`. Without the built page the plan stops and names the command. Inspect `apps/workbench/out` and the third-party and asset notices in `apps/workbench/NOTICES.md`. For a package without a local page, plan with `node release/build.ts --candidate local-cli --cli-only`. Add `--execute` only after review. Workbench candidates require an exported index and notices and reject browser source maps. `--workbench` is still accepted and changes nothing.

### Verification and recovery

The assembly report includes the SHA-256 of SHA256SUMS. Require a separately authenticated and independently reviewed checksum for any file received from another person. Calculating a checksum from that same download cannot identify the publisher. On the same trusted build host a self-comparison detects byte changes only.

```sh
node release/verify.ts --candidate local-ui --sha256 "$reviewed_digest"
```

Exit 0 returns PLAN, CANDIDATE or MATCH according to operation. Exit 2 means BLOCKED. The verifier requires a private owner-only directory, compares every expected artifact with the anchored checksum list, checks policy and version and rereads the bounded npm archive. It does not establish runtime health, provenance or package-manager compatibility. Adding `--release` always blocks. These two commands never publish. Publication has its own tools and a signed record. The existing managed launcher accepts the npm tarball only. Follow the [local release workflow](../install-update-uninstall/README.md) for dry-run, local authorization, previous version recovery and removal.

Each candidate uses one immutable-by-convention name. A concurrent builder cannot reserve the same name after another has done so. Members move into the new directory one at a time, with SHA256SUMS last. Incomplete output has no valid seal. After interruption preserve the directory, check for an active builder and review scratch files before approved cleanup. Retry with a new name. Never auto-restore user files, rewrite the journal, erase an installation or downgrade evidence policy. A build does not change the active launcher.

## ADR REL-1 · Reuse the existing package and trust boundary

The adapter takes the root npm package through the same archive validator as the managed launcher. This keeps one dependency closure, license check, schema pin, npm file allowlist and archive size limit. Copying a repository recursively could leak owner data. The Linux packaging stage writes only validated regular files, a fixed relative launcher, inventory and notices. The runtime and project remain separate. Distribution input is the compiled product with bundled production dependencies. A compatible external Node is required in PATH. The Debian dependency also requires a compatible system package entry.

| Member | Content and boundary |
| --- | --- |
| `vectorplane-squadron-*.tgz` | npm package with project license, compiled CLI and pinned runtime dependencies |
| `squadron-*-linux-x64.tar.gz` | Portable directory with `squadron/bin/squadron` and `squadron/lib/squadron` |
| `squadron_*~dev1_amd64.deb` | Development package with `/usr/bin/squadron`, `/usr/lib/squadron` and copyright notices. No package maintainer scripts, service, hook or PATH changes. |
| `candidate.json` | Version, distribution tree and lock hashes, available revision, tool versions, scope, policy digest and blocking gates |
| `sbom.cdx.json` | CycloneDX 1.6 inventory generated from packaged runtime identities and lock metadata. Optional UI inputs are listed separately. |
| `THIRD-PARTY-NOTICES.txt` and `LICENSE.md` | Collected package notices, original license and credits. Preserve them and respect independent dependency and trademark rights. |
| `SHA256SUMS` | Digest list covering the seven members above |

The application license is the VectorPlane Squadron Community License 1.0. Its restrictions remain in effect. The SBOM records the lockfile integrity value and a separately computed unpacked tree digest for each core dependency. It does not independently re-download and authenticate every upstream tarball, identify every embedded browser transitive library, verify SBOM schema conformance or constitute a legal review. Native layouts include the SBOM and notices. The npm archive has the original individual licenses and the inventory sidecars travel separately.

The build normalizes tar ordering, owner, group and timestamps. A fixed SOURCE_DATE_EPOCH of 946684800 is an encoding choice. It does not describe a release date. Byte reproducibility still requires two isolated builds of one reviewed source revision, identical toolchain and dependency inputs, clean output and comparison of all artifacts. Git revision may be null and cleanliness unverified. These conditions block publication.

## SPEC REL-2 · Publication contract

1. A tag builds nothing unless its form, version, lockfile, changelog, branch and checkout agree.
2. Two isolated builds of the same commit are identical, and the published bytes are the tested bytes.
3. A record signed by each named person covers all seven gates, the reviewed commit and the digest of every package file. Only the owner passes the authorization gate, and another person verifies. A missing, partial, expired or changed record blocks.
4. Nothing becomes public until every uploaded digest matches. A failed run leaves no public release.
5. A repeated run never replaces a published file. Promotion and withdrawal never change a file or a tag. A promotion needs an open policy and an immutable release that holds exactly the signed files.
6. No signing key or registry token is stored. GitHub identifies the workflow for the attestation.

## ADR REL-2 · One path from commit to public files

Building again at publication would release bytes nobody tested, so the workflow carries one verified candidate to the end. Previews use the final version number, because a suffix would change the bytes and the installer accepts only `3.x.y`. A third-party release action would add outside code to the only job that can write. The cost is a new number for each broken preview and a build that must stay reproducible.

## ADR REL-3 · Approval bound to the exact files

An environment approval alone names no file and no evidence. An unsigned record could be written by anyone, or any agent, with push access. The record therefore uses OpenSSH signatures from security keys, and each signature must show a PIN and a touch. Two people with two keys are needed. Keys stored in a file were rejected, because any program in the same account can use them.

GitHub does not hold the root of trust. Someone with write access can change these tools, and the owner's login can change the environment. The digest of the reviewer list in the environment only catches mistakes. Each release therefore includes its signed record, so people can check it with a list of keys that they got outside GitHub. This finds a false release but cannot prevent it.

## Platform and governance matrix

| Host | Local candidate | Native install / upgrade / rollback | Next evidence |
| --- | --- | --- | --- |
| Linux x64 | Development Debian and portable archive | NOT_EXECUTED | Disposable native OS exercise with explicit owner authorization |
| Linux arm64 | NOT_EXECUTED | NOT_EXECUTED | Native build host and target-specific dependency validation |
| Windows x64 | NOT_EXECUTED | NOT_EXECUTED | Windows runner and reviewed installation scope, signing and removal plan |
| macOS Intel / Apple Silicon | NOT_EXECUTED | NOT_EXECUTED | Separate native validation, signed packaging and notarization approval |

The [manual workflow](../../.github/workflows/release-validation.yml) is a validation template for Linux, Windows and macOS. Dispatch requires a reviewed revision and permission to use the runner and networked npm dependency restoration. It uses read-only repository permission, pinned checkout and Node setup actions, no persisted checkout credentials, no publishing action and no signing or deployment secrets. Source validation, CLI help and version precede the Linux-only development assembly. The Linux job also records a [local qualification report](qualification.md) and [IDE impact plan](ide-plan.md) in its output. These observations do not confer release authority. No workflow was dispatched as part of local validation. Do not execute on unreviewed workflows, source, dependencies or privileged runners. Reassess action revisions and runner availability before dispatch.

The [policy](../../release/policy.json) records closed gates. The R2 mirror stays disabled with no bucket, secret or upload client. Any future distribution mirror needs separate owner approval, independently verified immutable public releases, revocation, cost and retention review. Do not use Live Relay storage, private inventory, journals, customer data or local evidence. On suspected compromise, freeze distribution, quarantine the implicated digest, preserve local evidence and request independent review before replacing the candidate or changing a trust root.

## Public distribution boundary

Use the [offline reconciliation preview](mirror.md) to compare only allowlisted candidate objects. GitHub Releases are the canonical channel. R2 would be optional after a versioned canonical release is independently signed, downloaded and verified. The current policy denies all publication. Do not bind the live Worker to a release mirror. The manual validation workflow checks the Workbench source on its Linux job and packages the exported static files.

## External observation

From the separate sibling harness root run the following only against the reviewed sibling checkout. Use a unique name. The command performs real local assembly, temporary extraction and CLI execution. To observe an already prepared static Workbench build add `--workbench`.

```sh
node src/release.ts --run-id release-local1 --execute
```

Read `evidence/release-local1/release.json` locally. A separate evaluator must compare all expected fields, require the full 18 observations and verify cleanup. The probe uses disposable directories and a clean environment. It never installs Debian or npm packages, calls remote endpoints or starts a system daemon. CLI diagnostics here cannot establish browser behavior. See [local measurements](evidence.md).

## Reference record

Checked on 2026-12-27. The scoped Node v24.22.2 offline pack for task `release` covers the existing local SQLite runtime, digest `9a41dd1c697cb0d869565d02a3dea0ca5333e9a1717ecdf97ffe120bb8889fac`. The package tools use [npm pack v11](https://docs.npmjs.com/cli/v11/commands/npm-pack/), [dpkg-deb](https://manpages.debian.org/bookworm/dpkg/dpkg-deb.1.en.html), [GNU tar](https://manpages.debian.org/bookworm/tar/tar.1.en.html) and [CycloneDX 1.6](https://cyclonedx.org/docs/1.6/json/). Workflow review used [GitHub security guidance](https://docs.github.com/en/actions/reference/security/secure-use) and [manual dispatch documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch). [R2](https://developers.cloudflare.com/r2/) remains an unconfigured option.
