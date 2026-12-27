# Linux packaging observation · 2026-12-27

Scope REL-1. The implementing agent exercised the reviewed local checkout through the independent sibling project file `src/release.ts`. A separate local comparison script checked the recorded fields after each run. This is implementer evidence. Independent qualified acceptance remains BLOCKED. No OS package was installed, no registry was contacted by the build and no signing, deployment, workflow dispatch, privilege elevation or publication occurred.

| Sibling campaign | Observation | SHA-256 of `evidence/<campaign>/release.json` |
| --- | --- | --- |
| release-red1 | Missing modules and absent artifacts before implementation | cbbafb790643b2da6e096aa79c237539d289c8eb454d7fd99712570d0e093fe5 |
| release-green1 | npm refused the same empty path for user and global configuration. Separated the private config paths. | 6bdff41827b065c41363b347db1eb6099ffeeaf8760b3f8bdfd78f66eae46e6e |
| release-green2 | 18 observations matched and scratch removed | 4d06c848f950629343905979c149284752e4250a03212fb097bce0c5cc65f5a1 |
| release-final1 | 18 observations matched after stricter metadata checks and scratch removed | 7d7b6fe69c5a93dba694cbe35e85d9a39ef77ee402daa5fa83a0101dd70bb60f |

The final **core-only** candidate at `release/output/release-final1` is local and gitignored. It predates this guide, completion of the Workbench and later code edits. The checkout had no Git revision. The two successful builds had different inputs in nine compiled files under CLI, Control API, profiles, live and runbook. They cannot establish reproducibility. No distribution-ready system package or cross-platform verification is claimed.

| Candidate member | Bytes | SHA-256 |
| --- | ---: | --- |
| SHA256SUMS | 619 | 6565b44e39fbc282e5195a7c38e109ae3512e9a3d6e6ef207dc72169d4e02c0e |
| squadron_3.0.0~dev1_amd64.deb | 5452258 | cfd9796b0a3a2e27f4df3fc324e963e9c6616d533697b824ec20d1427b7b6c5a |
| squadron-3.0.0-linux-x64.tar.gz | 5437528 | a8392f89c11fa1492617f90bf7fa0487f2776d8dadc86bf3a6d30f042c8d5897 |
| vectorplane-squadron-3.0.0.tgz | 5383528 | 50dae7ef3767e5199367f7587ab7b2986c2b7e5132a600ef979b04cd48423ade |

R01–R09 observed a preview with no output directory, rejected publish option, creation, rejected wrong digest, matching checksum list, release refusal, duplicate-build refusal and unsigned metadata with a disabled mirror and 12 declared core dependency entries. R10–R15 read the amd64 field, extracted both layouts, invoked each launcher and observed version 3.0.0, help and local diagnostics. The final campaign took 59.257 seconds in total, including 36.243 seconds of assembly. Diagnostics took 6.028 seconds for Debian extraction and 8.457 seconds for the portable layout. These timings describe one run on the shared development machine.

The release TypeScript project and sibling scenario passed strict compilation. ESLint reported no errors for the release tools. The manual workflow parsed as YAML locally. It has not run on a hosted runner. The [release instructions](README.md) list remaining gates and regeneration steps.
