# REL-2 · Offline release mirror reconciliation

The release team can compare a locally reviewed [candidate](README.md) with operator-supplied metadata without contacting a bucket. The resulting JSON describes hypothetical changes. Publication is disabled. This tool has no transport, credential lookup, remote discovery, delete, URL generation, signing or upload path. The disabled R2 setting is enforced independently of the inventory.

## Prepare the input

Select the exact SHA-256 of SHA256SUMS through a separate trusted review channel. The tool checks byte identity. It cannot authenticate a reviewer, establish trusted authorship or verify that the supplied list reflects a real bucket.

Prepare a private inventory for one candidate only. Include only relative object names in the allowlist. Supply the raw SHA-256 of each object and its byte size. Do not substitute a multipart ETag. The operator must exclude unrelated objects or confidential metadata before using the tool. This synthetic example describes one present object in the local UI development candidate.

```yaml
apiVersion: squadron/v3
kind: MirrorInventory
candidateSha256: 85e0c4f70e108349d9de139170f4d45f9cbcfa471dc58a077c2a851b2699f76b
objects:
  - key: LICENSE.md
    size: 2462
    sha256: d890356676adb4d82fb08f14748a61660de7e4020b1d9f43d7930975fe6144aa
```

From the reviewed checkout with built distribution modules and Node 24, redirect the inventory into the preview.

```sh
node release/mirror.ts --candidate release-ui1 --sha256 "$reviewed_digest" --inventory - < inventory.yaml
```

Use `objects: []` to model an empty mirror. File names, byte counts and exact lowercase SHA-256 values must match the schema. The YAML document is limited to 16 KiB. The parser rejects duplicate keys, unknown properties, malformed documents, unsupported tags and aliases. The policy pins seven names for version 3.0.0. Changing the version requires reviewing that allowlist. Object names cannot include a path, URL or identifier outside it. Candidate metadata stays local. SHA256SUMS references the digest and filename of candidate.json, whose contents remain excluded.

## Interpret the result

Exit 0 means a completed PREVIEW, including when inventory entries conflict. Exit 2 indicates BLOCKED input or verification. Compare each local file against the inventory using both digest and size. A MATCH applies only to operator-provided metadata. MISSING contributes one hypothetical single-object PUT and its actual byte count. CONFLICT calls for investigation and never schedules overwrite. The estimate excludes retries, metadata reads, storage duration, multipart requests, taxes and costs. No actual requests are issued. The report pins policy and inventory digests. Freshness is unknown, including for an exact match.

The mandatory release verification runs first against the full candidate, including the private manifest. The preview checks the allowlisted bytes again against the checksum anchor. Even a perfect match cannot confer credentials, independent signature review, publication approval or production status. Preserve conflicting versions and investigate against source and independent evidence before authorizing any future remote workflow.

## Local observation

Use the dedicated sibling harness with the pinned UI candidate present. From that sibling root run `node release-lab/mirror.ts mirror-local1 --execute` with a fresh campaign identifier. Compare every expected and observed field outside the collector. Fixtures are synthetic local metadata only. There is no R2 coverage.

On 2026-12-27 the Linux x64 UI candidate contained seven eligible files totaling 19,184,740 bytes. The empty inventory estimated seven PUTs, the matching inventory zero and the partial fixture one PUT of 2,462 bytes. Separate size and digest discrepancies each produced one conflict without overwrite. Invalid flags, anchors, document shapes, keys, paths, aliases, tags and lengths were rejected. The collector recorded a zero-request field for each preview. This is local process evidence without packet capture. No credentials or external access were used.

| Sibling campaign | External comparison | SHA-256 of mirror.json |
| --- | --- | --- |
| mirror-red1 | 17 mismatches before implementation | af598bc3244e2dd8ac6650d01e1996a753d0a26da6c4e58ebccdeff004670c7e |
| mirror-green1 | 17 matched | 2dc8d12d5e64b46d2e80a5dff789a0b9eef48df0742ce5480bfa2e65c9df79db |
| mirror-red2 | Added 2 scenarios. Duplicate CLI anchor accepted unexpectedly. | 8f5af4b7b5d78b027f90b7fea5022cc499766758a178ddc11b34cb06bb6f7ffd |
| mirror-final1 | 19 matched after enforcing one occurrence per required flag | 75a6007f811f07a5d1ae344d5f5913647bdc877246480d966b377849c145b025 |

The implementing agent compared the observations separately from collection. The final campaign took 18.971 seconds on Node 24.22.2. Strict TypeScript and local ESLint checks passed for the preview. Independent approval remains blocked. The offline documentation pack for task mirror identified yaml 2.9.1 as DISCOVERED with metadata only. The local parseDocument symbol and duplicate-key handling were exercised directly. Consulted [YAML parsing](https://eemeli.org/yaml/#parsing-documents) and [R2 operations](https://developers.cloudflare.com/r2/pricing/) on the same date. No hosted rate, price or service-level commitment is assumed.
