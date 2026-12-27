# Community governance

Vectorplane maintains Squadron. Sergio D. Storino Junior is the original copyright holder and initial maintainer. See [Vectorplane](https://vectorplane.ai). For community or licensing questions use [contact@vectorplane.ai](mailto:contact@vectorplane.ai) or [contato@vectorplane.ai](mailto:contato@vectorplane.ai). For vulnerabilities follow [security reporting](SECURITY.md).

## Participation

The [Community License](LICENSE.md) permits free forks, patches, sharing and internal business use. It restricts sale, resale and paid access to Squadron. This is a source-available project. The [Open Source Definition](https://opensource.org/osd) requires free redistribution including sale. Forks and independently published extensions may propose improvements through the same review process. Respect third-party licenses. Public catalog inclusion is a separate decision.

A contributor proposes a change and retains authorship. Reviewers inspect compatibility, data exposure and failure cases. A different verifier checks reproducible evidence. Maintainers resolve disagreements in a documented decision, identify responsible owners and authorize integration. Anyone can propose a change. Only a maintainer with repository permissions can authorize merging, tagging or publication. No automated approval substitutes for an authorized person. Record conflicts of interest and request an independent reviewer when needed.

## Decisions and release policy

Use [the RFC template](templates/community/rfc.md) before changing a public interface, trust boundary, governance, schema, storage or migration. Discuss alternatives in the approved repository channel. An RFC moves from proposed through review to accepted, deferred or rejected by a recorded maintainer decision. An accepted change still requires implementation and verification. Supersede decisions explicitly.

Use patch versions for compatible fixes, minor versions for additions and major versions for breaking stable contracts. Record affected versions, migration, any deprecation window, coexistence limits and the last safe rollback point. The core, declarative SDK and profile contracts have separate versions. Preview features carry no promise of backward compatibility. Preserve historic evidence and pin old packages until in-flight work has been reconciled.

Before release, inspect the source revision, lockfile and bundled dependencies, license notices, SDK compatibility, changes, approval scope and platform evidence. Check artifact hashes independently, run the external workflow, restore a disposable backup and document limitations. Require a reviewed advisory check before publication. Treat missing authorizations, unresolved critical issues and unavailable mandatory review as blockers. No releases, public repository, marketplace, verified signing identity or security certification are implied.
