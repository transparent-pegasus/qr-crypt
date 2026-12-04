# Security Review Record (v3 Post-Quantum)

This document is the **factual record** for the release completion condition
"independent security review of the adopted libraries". Completion is judged in
the following two categories. The current operational review scope is the
single active post-quantum suite
`ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` (signing mandatory;
[qr-protocol-v3.md](../spec/qr-protocol-v3.md)), including the in-repository
HQC-256 WebAssembly module, plus the symmetric suite `HKDF-SHA256+A256GCM`
(`sym-message` / `symmetric-key`). Removed vocabulary (the v2 post-quantum
format and suite, `ML-DSA-87`, unsigned suites, ML-KEM-768 / ML-DSA-65 /
`balanced`, v1 prefixes, RSA) is absent from active domain unions, writes, and
cryptographic and wire dispatch — there is no retained four-suite wire/codec
contract. Boot alone keeps a read-only preference exception for `RSA-HYBRID`
and `MLKEM1024_MLDSA87_A256GCM` so an old same-version stored value cannot make
`wipeOnOnline=false` unreadable; repository normalization replaces either with
`A256GCM`, and no RSA or v2 post-quantum operation remains. `DB_VERSION = 5`
deletes every store of an older database, so no v4 row reaches that guard.

- **implementation-complete**: The state in which the in-repository
  implementation, tests, and documentation are complete. It can be reached with
  all of the following in-repository conditions satisfied while this document
  still records "independent third-party audit: not performed".
  - The maximum identity, Worker, encryption, decryption, storage,
    OCI3/OCF2, and OCA2/OCK2 paths pass composition/integration/UI tests.
  - Negative tests reject removed vocabulary (the v2 post-quantum prefixes,
    artifact types, suite, and `ML-DSA-87`; v1 prefixes; the retired single-key
    `OCP2` / `OCS2` prefixes; unsigned suite strings; 768/65; `balanced`) before
    any cryptographic processing.
  - Boot can read the retired `RSA-HYBRID` and `MLKEM1024_MLDSA87_A256GCM`
    algorithms solely to preserve a same-version `wipeOnOnline=false`, after
    which the repository returns the active `A256GCM` default. Removed
    `defaultPqProfile` and `requireSignature` fields are ignored and omitted
    rather than restored.
  - `tests/pq/maximum-artifact-size.golden.test.ts` pins the canonical CBOR raw
    byte counts in the table below, the OCF2 frame counts across the internal
    100–1,000B chunk set, both exact display preference pairs and the
    per-artifact effective density clamps, real EC-Q generation for every
    displayable frame, the 1,529-character
    worst-metadata payload at the 1,000B ceiling, and boundary agreement with
    the env capacity guard. `tests/pq/sym-envelope.golden.test.ts` pins the
    sym-message overhead (131 B) and plaintext ceiling (853 B).
  - The FIPS 203 / FIPS 205 ACVP and HQC-5 v5.1.0 KATs,
    `aube run check:hqc-wasm`, and `aube run test` / `aube run typecheck` pass,
    and the `aube run bench:pq` maximum reference figures plus the README and
    protocol documents are updated.
- **release-approved**: Not reached until an independent third-party review of
  the selected versions and the whole application is recorded
  (**external blocker**). Until then, the UI, README, and CI consistently
  display experimental / not independently audited.

Self-investigation and self-authored documents (including this one) are no
substitute for independent review and do not close the blocker.

Maximum fixture re-verified 2026-12-02 in the passing complete Vitest run
(115 files / 2,131 tests, §1.13), including
`tests/pq/maximum-artifact-size.golden.test.ts` (`maxPlaintext=60,000B`,
`name="テスト"` — the literal fixture string):

| artifact | canonical CBOR (bytes) | compatible-preference frames | default-preference frames |
|---|---:|---:|---:|
| signed empty / max | 66,247 / 126,251 | 111* / 127* | 67 / 127 |
| OCI3 bundle | 9,129 | 92 | 10 |
| sym-message at plaintext ceiling | 1,000 (exactly one frame) | 1 | 1 |

The compatible preference clamps density to 600B for the empty signed
message (111 frames) and to 1,000B for the maximum signed message (127
frames); both, marked `*`, retain the 2,000ms dwell. The OCI3 bundle fits 92
frames at 100B without a clamp. The symmetric row is verified by
`tests/pq/sym-envelope.golden.test.ts`. The v2 rows recorded on 2026-11-05
(signed 6,570 / 126,576 B, OCI2 4,402 B) are retired with that format.

Plaintext ceilings are algorithm-specific; owners live in `src/lib/limits.ts`
and the suite size tables beside them. The post-quantum path accepts at most
60,000 UTF-8 bytes (`VITE_MAX_PLAINTEXT_BYTES`, default and upper bound; a
60,000-byte signed message is 126,251 B in 127 frames). The single-frame
symmetric path
(`sym-message` / `OCA2`) is capped at `MAX_SYM_PLAINTEXT_BYTES` = 853
(`FRAME_CHUNK_MAX_BYTES` − `SYM_MESSAGE_OVERHEAD_BYTES` − `AES_GCM_TAG_BYTES`).
The same single-frame constraint is enforced when an OCF2 frame is decoded;
[qr-protocol-v2.md](../spec/qr-protocol-v2.md) §3.1 owns that invariant and
its generation/decode error split.

Verified 2026-07-30: the labelled compatibility-switch contract (exact pairs,
atomic write, per-artifact clamp, dwell-not-cadence) matches
[qr-protocol-v2.md](../spec/qr-protocol-v2.md) §6. The automatic reader-based
selector was removed; that same section owns the display contract.

Receiver allocation ceiling, the 1,529-vs-1,663 frame fit, and related wire
budgets: [qr-protocol-v2.md](../spec/qr-protocol-v2.md) §6 and
[qr-protocol-v3.md](../spec/qr-protocol-v3.md) §§9–10.

Verified 2026-07-30: assembly timeout floor and default match
[qr-protocol-v2.md](../spec/qr-protocol-v2.md) §6 (dwell-only floors are not
measured cycle times).

**Long-text export, measured 2026-12-02** on the Linux desktop host (Intel
Core i7-10870H; headless Chromium with the Pixel 7 emulation project, one
worker), using the 60,000-byte signed v3 fixture of `tests/e2e/downloads.spec.ts`
against the ordinary production build of this record's application source
(§1.13):

| step | measurement |
| --- | --- |
| encryption | 753 ms |
| split into frames | 96 ms |
| first frame render | 7 ms |
| complete 127-frame ZIP export | 5,014 ms |
| archive size | 9,621,057 B (≈9.6 MB) |
| artifact / frames | 126,251 B / 127 frames at 1,000B |

These values come from the `long-text-metrics.json` attachment of one passing
run of that test (1/1) through the JSON reporter. They are desktop-emulation
measurements, not phone measurements or a performance comparison with earlier
runs; encryption now includes SLH-DSA-SHA2-256f signing and the hybrid KEM. The
2026-11-03 record used the retired 120,000-byte v2 fixture and is superseded.
**On-device figures for Android Chrome and iOS Safari
are not yet measured** — see [browser-matrix.md](../develop/browser-matrix.md).
The ZIP path renders frames serially, so its raster working set is roughly
one 1024px frame rather than 127 concurrent frames. This run's export time does
not establish phone latency or total browser memory use.

Numeric generated-display boot readability is append-only; non-exact
historical pairs canonicalize to the default 1,000B/200ms pair before strict
validation. The read-only `RSA-HYBRID` / `MLKEM1024_MLDSA87_A256GCM` boot
exception independently protects a same-version stored wipe flag and
normalizes to `A256GCM`. Detail:
[boot-and-reset-v2.md](../spec/boot-and-reset-v2.md) §2.

Visible dismissal follows [threat-model.md](threat-model.md) (fingerprint
confirmation is the documented non-dismissible exception).

## 1. Facts About the Adopted Libraries

**Rechecked 2026-11-03.** The unchanged exact pins match the inspected official
latest releases: [@noble/post-quantum 0.7.1](https://github.com/paulmillr/noble-post-quantum/releases/tag/0.7.1),
[hashes 2.4.0](https://github.com/paulmillr/noble-hashes/releases/tag/2.4.0),
[curves 2.4.0](https://github.com/paulmillr/noble-curves/releases/tag/2.4.0),
[ciphers 2.4.0](https://github.com/paulmillr/noble-ciphers/releases/tag/2.4.0),
and [zxing-wasm 3.1.6](https://github.com/Sec-ant/zxing-wasm/releases/tag/v3.1.6).
Exact-version GitHub published-advisory and [OSV](https://api.osv.dev/v1/query)
queries returned no entries for those five packages.

Both NIST errata workbooks
([FIPS 203](https://csrc.nist.gov/files/pubs/fips/203/final/docs/fips-203-potential-updates.xlsx),
[FIPS 204](https://csrc.nist.gov/files/pubs/fips/204/final/docs/fips-204-potential-updates.xlsx))
were read in full; their recorded rows and selected-source dispositions below
remain unchanged. Downloaded package tarballs matched registry SHA-512 integrity
and both publish/SLSA attestation subject digests, installed package contents
matched the tarballs, and provenance commits matched upstream release commits.
The zxing reader remains 946,860 bytes with SHA-256
`5003fb4b88c4fbd1fd518a2fd8c8ad365c519e183a08c03a322dddfea3cea84e`
and packaged `ZXING_CPP_COMMIT` `2c3dcfeffa7878950a58c1703c86774a428b0c91`.
These are dated known-advisory and metadata/content-consistency checks, not
independent audit, signature/log-chain verification, source rebuild, or device
assurance.

The source-diff, upgrade, and validation records below retain their original
dates. The 2026-11-03 recheck changed no package, lockfile, pin, or override;
its local verification is recorded separately in §1.9.

**Rechecked 2026-11-05 for the §1.12 manual candidate.** The official
Noble post-quantum and zxing-wasm release signals still match the selected pins;
their exact-version published GitHub advisory queries returned no entries and
both frozen package audits passed. Both downloaded NIST errata workbooks have
the same SHA-256 bytes as the full 2026-11-03 assessment, so its recorded
selected-source dispositions remain applicable. Package/lock bytes are unchanged;
this does not replace the dates of the earlier tarball/provenance checks or establish an
independent audit. The complete 1,799-test run includes the KATs and size goldens;
§1.12 records the current browser, native and packaged-artifact evidence.

**Rechecked 2026-12-02 for the v3 post-quantum suite.** The exact Noble pin
`0.7.1` is still the official latest release (published 2026-08-27); the
exact-version GitHub published-advisory query and the OSV query returned no
entries. v3 selects ML-KEM-1024 and, newly, SLH-DSA-SHA2-256f from that same
package; ML-DSA is no longer imported. The FIPS 203 potential-updates workbook
(SHA-256 `edf899c89762449f43d7713883caeefc2e4ae9ae98d5a76b339547db22cb3ac7`)
still lists only rows 16–17, dispositioned below. The
[FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) page (published
2024-08-13) listed no potential-updates workbook or planning note on that date.
FIPS 204 no longer governs an active algorithm. The decoder check found the
official `zxing-wasm` latest release `v3.1.8` (published 2026-11-24) against the
assessed exact `3.1.6`, so `scripts/check-assessed-releases.sh` fails as
designed. That release is unassessed and outside the v3 change; the decoder pin
is unchanged ([threat-model.md](threat-model.md) §5.1). Root `aube audit --json`
exited 0 with no advisories and zero vulnerabilities across 440 dependencies,
and the deploy-lock audit printed "No known vulnerabilities found". These are
dated known-advisory and metadata checks, not an independent audit.

**Decoder pin moved 2026-12-04.** At the owner's request, `zxing-wasm`
moves from exact `3.1.6` to exact `3.1.8`. The 3.1.8 assessment below records
the release, source-diff, tarball, provenance, signature and advisory evidence.
The reader is now 946,307 bytes with SHA-256
`8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d` and packaged
`ZXING_CPP_COMMIT` `f66b8ab4909e2ce33a1dc68add372e8d2ef99007`. Noble is
unchanged at `0.7.1`, and `scripts/check-assessed-releases.sh` reports both
pins matching their official latest releases. These are dated known-advisory
and metadata/content-consistency checks, not an independent audit.

### @noble/post-quantum 0.7.1 (exact pin; version ranges forbidden)

- [Released 2026-08-27](https://github.com/paulmillr/noble-post-quantum/releases/tag/0.7.1).
  The [0.7.0→0.7.1 comparison](https://github.com/paulmillr/noble-post-quantum/compare/0.7.0...0.7.1)
  was assessed before selecting this exact version. The resulting lock changes
  only post-quantum `0.7.0` → `0.7.1` and ciphers/curves/hashes `2.3.0` →
  `2.4.0`; all unrelated pins, integrities, and overrides are preserved.
- All three Noble runtime requirements are now exact `2.4.0`, including
  curves' hashes requirement. All four packages require Node `>=20.19.0`,
  compatible with this repository's pinned Node `26.5.0`.
- **Not independently audited.** The selected
  [security statement](https://github.com/paulmillr/noble-post-quantum/blob/0.7.1/README.md#security)
  names a self-audit of **0.6.1 in April 2026**, not an independent audit of
  0.7.1. The release's auditor acknowledgement is not an audit report. Older
  audit statements in the transitive libraries do not establish exact-2.4.0,
  PQ, or whole-application coverage. Experimental status and the
  `release-approved` blocker remain.
- The 2026-09-07 assessment found no matching reviewed GitHub advisories or
  OSV entries for PQ 0.7.0/0.7.1 or ciphers/curves/hashes 2.3.0/2.4.0.
  `aube audit --json` on the upgraded lock exits 0 with no advisories and
  zero vulnerabilities in every severity across 778 dependencies. These are
  dated known-advisory checks, not evidence that vulnerabilities cannot exist.

**Active-source disposition (assessed 2026-09-07).** The then-selected
[ML-KEM](https://github.com/paulmillr/noble-post-quantum/blob/0.7.1/src/ml-kem.ts),
[ML-DSA](https://github.com/paulmillr/noble-post-quantum/blob/0.7.1/src/ml-dsa.ts),
and [utilities](https://github.com/paulmillr/noble-post-quantum/blob/0.7.1/src/utils.ts)
retained the adapter's API and wire sizes. The ML-DSA rows are historical since
v3 (2026-12-02); SLH-DSA follows the table:

| Active change | Application reachability and limit |
| --- | --- |
| ML-KEM key-generation cleanup | `try/finally` clears temporary K-PKE secret-key and public-key-hash buffers. The Worker supplies its own seeds and remains responsible for them; library-generated seed cleanup is not the normal application path. |
| ML-KEM encapsulation cleanup | The application omits optional randomness, so cleanup of the generated 32-byte `m` and randomness half of `kr` applies. `m` is the shared-secret preimage, not application plaintext. The returned shared-secret half survives; caller-supplied vector randomness is unchanged. |
| ML-KEM decapsulation cleanup | K-PKE now clears `v` after it has become the recovered polynomial `w`. The implicit-rejection selection is not a new constant-time implementation. |
| ML-DSA signing cleanup | Four rejected-iteration exits clear working buffers before retrying. This reaches randomized ML-DSA-87 signing; it does not add a function-wide exception cleanup guard. |
| ML-DSA options and byte copies | Public sign/verify validate a frozen, null-prototype snapshot of own options. Plain `{ context }` calls remain valid; the snapshot does not clone referenced byte arrays. `copyBytes` avoids an overridable iterator during KEM public-key validation. No application exploit or protection of a compromised JS realm was demonstrated. |

**SLH-DSA, newly selected 2026-12-02.** The 0.7.0→0.7.1 diff of
[`src/slh-dsa.ts`](https://github.com/paulmillr/noble-post-quantum/compare/0.7.0...0.7.1)
(+44/−13) adds option-key allowlists to the internal sign and verify surfaces
(signing forwards only `extraEntropy`; verification rejects any option), reads
address words from own properties only, and marks the SHAKE parameter sets as
uncompressed explicitly. No parameter, hash, or encoding change appears in that
diff. The adapter passes the recipient-bound 52-byte context
([qr-protocol-v3.md](../spec/qr-protocol-v3.md) §6) and lets Noble draw its
default 32-byte hedged randomness for each signature. This is a diff reading
plus the FIPS 205 ACVP keyGen/sigGen/sigVer vectors, not a source audit of
`slh-dsa.ts`.

These changes reduce retained mutable working state. They do **not** establish
complete exception-path cleanup, constant-time JS/JIT execution, physical
erasure, or removal of GC/JIT/native copies. In particular, encapsulation's
new `finally` does not clear the shared-secret half of `kr` if encryption
throws. The adapter continues to own sensitive returned subarrays and clears
the old view when it copies them. No new application-specific exploit was
demonstrated by this assessment, and no exact-stack leakage bound follows.

The published import closure, recomputed 2026-12-02 from the two selected
entry points, includes PQ `ml-kem`, `slh-dsa`, `_crystals`, and `utils`;
hashes `sha2`, `sha3`, `hmac`, `_md`, `_u64`, and `utils`; and curves `utils`,
`abstract/fft`, and `abstract/modular`. This is source reachability, not a
measurement of the final tree-shaken bundle. The 2026-09-07 transitive
disposition below covered the earlier ML-KEM/ML-DSA closure; `sha2`, `hmac`,
and `_md`, newly reached through SLH-DSA, were not separately assessed for
2.3.0→2.4.0 and are exercised only through the FIPS 205 vectors.

| Transitive 2.3.0→2.4.0 disposition | Active effect |
| --- | --- |
| [hashes](https://github.com/paulmillr/noble-hashes/compare/2.3.0...2.4.0) | SHA3 changes are formatting only and `_u64` is unchanged. Utility option merging uses a fresh null-prototype object, checks plain objects, and rejects own `__proto__`; this reaches SHAKE configuration. |
| [curves](https://github.com/paulmillr/noble-curves/compare/2.3.0...2.4.0) | Its active `abool`, `FFTCore`/`reverseBits`, and generic modular-helper source files are unchanged. Curves is not wholly unimported. |
| [ciphers](https://github.com/paulmillr/noble-ciphers/compare/2.3.0...2.4.0) | No module is in the selected import closure. It remains a supply-chain dependency, not the implementation of this application's AES-GCM. |

Falcon, ML-DSA (since 2026-12-02), Noble's own hybrid combiners, prehash
XOF/OID enforcement, prepared-key surfaces, and Noble's new PQ WebCrypto wrapper
are unselected. The v3 combiner is QR Crypt's own (`src/crypto/pq/hybrid-kem.ts`,
[qr-protocol-v3.md](../spec/qr-protocol-v3.md) §5). Transitive curve-specific,
KDF, stream-cipher, and WebCrypto changes are likewise not fixes to QR Crypt's
active cryptography. Browser WebCrypto supplies HKDF-SHA-512 and AES-256-GCM
for v3 messages and keeps HKDF-SHA-256 for the symmetric mode.

**Provenance disposition.** The four exact registry records provide publish
and SLSA v1 attestations. In the assessment, downloaded tarballs matched
registry SHA-512 integrity, decoded attestation subjects matched their
tarball digests (SHA-512 in the 2026-11-03 recheck), and provenance commits
matched registry `gitHead` and upstream source heads. Installed package files were compared with those
assessed tarballs. This is content/metadata consistency, **not** independent
Sigstore certificate-chain, signature, or transparency-log verification;
neither that trust-chain check nor an independent source-to-published-JS
rebuild was performed.

| Exact package | Recorded source/provenance commit |
| --- | --- |
| [post-quantum 0.7.1](https://registry.npmjs.org/@noble%2fpost-quantum/0.7.1) | `a23736036d4d5b34dd3a9e0ee312fd43d00154ac` |
| [hashes 2.4.0](https://registry.npmjs.org/@noble%2fhashes/2.4.0) | `663c2aeeffc308ac0cded59bd32f7c212adacfc2` |
| [curves 2.4.0](https://registry.npmjs.org/@noble%2fcurves/2.4.0) | `656c4364dffa44c64aa0c49914b8000b278b67a9` |
| [ciphers 2.4.0](https://registry.npmjs.org/@noble%2fciphers/2.4.0) | `d9e8a6a599e7ed729d9be03854c46a3c73bd9a79` |

**API and size check against 0.7.1 (2026-12-02).** Selected calls are
`ml_kem1024.keygen(seed64?)`, `.encapsulate(pk)`, `.decapsulate(ct, sk)`;
`slh_dsa_sha2_256f.keygen(seed96?)`, `.sign(msg, sk, { context, extraEntropy? })`,
and `.verify(sig, msg, pk, { context })`. Context is at most 255 bytes. Noble's
`cipherText` result is still mapped to the adapter's `ciphertext`.

| Algorithm | Public key | Secret key | Ciphertext / signature | Shared secret | Seed |
| --- | ---: | ---: | ---: | ---: | ---: |
| ML-KEM-1024 | 1,568 B | 3,168 B | 1,568 B ciphertext | 32 B | 64 B |
| SLH-DSA-SHA2-256f | 64 B | 128 B | 49,856 B signature | — | 96 B |

`ML_KEM_1024_SIZES`, `HQC_256_SIZES`, `KEM_SIZES` (including the 8,805 B /
15,989 B composite), `SIGNATURE_SIZES`, and `PQ_PROFILES.maximum` are pinned by
`tests/pq/canonical-cbor.golden.test.ts`; no retired algorithm or profile has a
row. The ML-DSA-87 sizes recorded on 2026-09-07 are retired with that algorithm.

**FIPS errata, assessed 2026-09-07.** Both linked workbooks were read in full.
[FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) retains the 2025-11-17
planning note; [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) links the
2026-07-31 update. Their notices say these prospective corrections introduce
no new technical requirements. The selected-source dispositions are:

| Workbook rows | Disposition |
| --- | --- |
| [203, 16–17](https://csrc.nist.gov/files/pubs/fips/203/final/docs/fips-203-potential-updates.xlsx) | Extra index-zero zeta and Algorithm 15's `v`→`w` comment: indexed powers and transformed-polynomial decoding already agree; no wire change. |
| [204, 16–23](https://csrc.nist.gov/files/pubs/fips/204/final/docs/fips-204-potential-updates.xlsx) | NTT exposition, internal `M'` naming, editorial fixes, and commitment order `mu || w1`: selected context formatting and signing/verification hash order agree. |
| 204, 24–26 | The Montgomery appendix routine is not used. Invalid signatures remain rejected; ML-DSA-87 UseHint uses its 16-value range. |
| 204, 27 | Expected repetitions become 4.36/5.14/3.91 and the optional signing-loop minimum becomes 821 instead of 814. Selected signing has no 814-iteration cap to change. These values are not measured performance. |

No active API or parameter size changes follow. KATs support the exercised
cases; they do not establish complete FIPS conformance or FIPS 140 validation.
The FIPS 204 rows are historical since ML-DSA left the active suite on
2026-12-02; the 2026-12-02 recheck above covers FIPS 203 and FIPS 205.

**Local validation, 2026-09-07.** `aube ci`, `aube run typecheck`, and
`aube run lint` passed (lint: 0 errors, 13 existing Fast Refresh warnings).
`aube run test:pq` passed 179 tests in 17 files, including the existing
negative-input, composition, size, and frozen golden coverage;
`aube run test:pq-vectors` passed all 6 tests. `aube run test` passed 1,101
tests in 91 files, including existing Worker/integration and security-copy
coverage; `aube run build:prod` passed. `aube run test:e2e` passed all 33
existing mobile-chromium scenarios (39.1s), including offline Worker crypto,
seed re-expansion after reload, CSP, and relay/receipt non-persistence.
The final install-template/packaging/header checks passed 49 tests in 5 files.
These checks exercise the upgraded
dependency on the baseline application; F1–F3 acceptance on the combined
implementation remains an integration gate.

`aube run bench:pq -- --run` completed on the Linux development host with
Node 26.5.0, aube 1.32.0, and Vitest 4.1.10. The existing benchmark runs in
both its `node` and `ui` projects; the latter is a test environment, not a
phone measurement. Mean milliseconds per operation:

| Operation | Node project | UI project |
| --- | ---: | ---: |
| ML-KEM-1024 keygen | 0.7127 | 0.8150 |
| ML-KEM-1024 encapsulate | 0.9011 | 0.9543 |
| ML-KEM-1024 decapsulate | 1.2123 | 1.2056 |
| ML-DSA-87 sign | 11.1772 | 10.3111 |
| ML-DSA-87 verify | 3.4006 | 3.3656 |

Signing relative margins were ±14.96% and ±16.10%, with 45 and 49 samples.
These are reference throughput figures, not constant-time or timing/power/EM
leakage measurements. Device support and Android/iOS browser-matrix cells were
not remeasured or restamped. That browser run exercised the long-text
measurement scenario but retained no new attachment and supplied no replacement
measurement for the table above.

**v3 reference benchmark, 2026-12-02.** `aube run bench:pq -- --run` on the
same Linux development host (Intel Core i7-10870H; Node 26.5.0, aube 1.32.0,
Vitest 4.1.12; frequency scaling not controlled) ran in the Node project only.
HQC-256 rows execute the committed `hqc5.wasm` in Node's engine; the last two
rows run the Worker's request handler in-process. Mean milliseconds per
operation:

| Operation | Mean (ms) | Samples |
| --- | ---: | ---: |
| ML-KEM-1024 keygen / encapsulate / decapsulate | 0.5947 / 0.6654 / 0.7873 | 841 / 752 / 636 |
| HQC-256 keygen / encapsulate / decapsulate (`hqc5.wasm`) | 15.6144 / 31.5426 / 62.1506 | 33 / 16 / 10 |
| SLH-DSA-SHA2-256f keygen / sign / verify | 14.1954 / 313.57 / 9.0683 | 36 / 10 / 56 |
| `encryptHybridKemV3` / `openHybridKemV3` (50,059 B inner) | 32.3072 / 63.9435 | 16 / 10 |
| `encryptPqMessage` (Vault open, SLH-DSA sign, hybrid KEM) | 359.47 | 10 |
| `openPqEnvelope` + `verifySignedMessage` | 88.7747 | 10 |

Relative margins ranged from ±0.71% to ±1.40%. Signing dominates encryption;
HQC-256 decapsulation dominates opening. These are reference throughput figures
from one run, not constant-time, leakage, or phone measurements; the
[browser matrix](../develop/browser-matrix.md) device cells remain unmeasured.

### HQC-256: vendored reference C and `hqc5.wasm` (2026-12-02)

- **Upstream source.** `vendor/hqc-5/` holds 27 C/H files and `LICENSE` from
  [`gitlab.com/pqc-hqc/hqc`](https://gitlab.com/pqc-hqc/hqc) tag
  [`v5.1.0`](https://gitlab.com/pqc-hqc/hqc/-/tags/v5.1.0), commit
  `06567ccbad10580d78dd7863b15d23f41076d57f`: the portable HQC-5 reference
  (`src/ref`), the shared `src/common` code, and `lib/fips202`. The upstream
  `LICENSE` places them in the public domain, including the bundled PQClean
  FIPS 202 code. Every file is byte-identical to the tag and locked by
  `vendor/hqc-5/SHA256SUMS`; `vendor/hqc-5/PROVENANCE.md` records the
  re-verification recipe, and `.gitattributes` disables line-ending conversion
  there. The build script and its test reject any unlisted file in that
  directory.
- **Portability layer.** `native/hqc5-wasm/` (repository license) adds the bridge
  and four headers searched before upstream's. `parameters.h` redefines
  `BITMASK` with `UINT64_C(1)`: upstream's `1UL` is 32 bits on `wasm32`, so
  `BITMASK(PARAM_N, 64)` became `1UL << 37` in `src/ref/gf2x.c:139` and
  `src/ref/vector.c:213`, which is undefined behavior and a wrong mask.
  `-Werror=shift-count-overflow` fails the build if the shim is bypassed.
  `immintrin.h` is empty (the reference includes it but calls no intrinsic), and
  `string.h` / `stdio.h` declare the few functions freestanding `wasm32` lacks;
  `bridge.c` defines `memcpy`, `memmove`, `memset`, and `memcmp`. The upstream
  files are unmodified, but the compiled code is the reference plus this layer,
  not upstream alone.
- **Bridge.** Fixed buffers hold `ek` (7,237 B), `dk` (32 B), `ct` (14,421 B),
  `ss` (32 B), and 48 bytes of caller-supplied randomness. Upstream
  `randombytes()` reads only that slot, with exact consumption: 32 bytes for key
  generation, 48 bytes (`m || salt`) for encapsulation, none for decapsulation;
  anything else fails closed. `hqc5_wipe()` zeroes every slot, and the Worker
  zero-fills the stack after every call.
- **Build.** `scripts/build-hqc5-wasm.mjs` requires `zig version` to be exactly
  `0.16.0` (scoped in `native/hqc5-wasm/mise.toml`), uses fresh temporary Zig
  caches, and compiles with `-target wasm32-freestanding -mcpu=mvp -std=c11 -O2
  -DNDEBUG -Werror=shift-count-overflow`, a 1 MiB stack, a fixed 2 MiB memory,
  stripped output, and no build ID.
- **Output.** `src/crypto/pq/wasm/hqc5.wasm` is **32,081 bytes**, SHA-256
  `1563aa54fae744bfdd931c850c6aea8bbacad9095a7a7d9b77c10c44be2320ab` (recorded in
  `native/hqc5-wasm/hqc5.wasm.sha256`). It has zero imports, 12 exports, a fixed
  non-growable 2 MiB memory, the stack at `[0, 1048576)`, and every static slot at
  or above byte 1,060,192. An instruction scan during implementation found 63
  functions and 9,251 instructions with no non-MVP opcode.
- **Reproducibility boundary.** `aube run check:hqc-wasm` rebuilds in a temporary
  directory and requires bit-for-bit equality with the committed module and its
  hash record. CI runs it in `validate` and in the release `build` job, and Route A
  requires it before the production build. Reproduction has been measured on Linux
  x86-64 only; other host operating systems and architectures are unmeasured.
  Reproduction proves that the committed bytes are what this compiler emits from
  these sources. It does not establish a benign compiler, Zig download, or
  upstream source.
- **Conformance.** `tests/pq-vectors/hqc5-v51-kat.test.ts` checks all 100 vectors
  of upstream `kats/ref/hqc-5/PQCkemKAT_32.rsp` and
  `kats/ref/hqc-5/intermediates_values`, with expected values taken from the
  upstream files at the tag, never from this implementation. The Worker's startup
  known-answer test uses `intermediates_values` (`seed_kem`, `m`, `salt`,
  `SHA-256(ek)`, `SHA-256(c)`, and `K`) plus a one-bit-flipped ciphertext that must
  not yield `K`. Any failure latches `WORKER_UNAVAILABLE`
  ([qr-protocol-v3.md](../spec/qr-protocol-v3.md) §11).
- **Runtime boundary.** The module runs only inside the PQ Worker and is fetched
  from the application's own origin, precached for offline use. It is absent from
  the main thread and the relay bundle (`tests/pq/main-thread-isolation.test.ts`,
  `tests/integration/relay-bundle-build.test.ts`). After every call, including
  failing ones, its 2 MiB linear memory returns to the post-instantiation bytes
  (`tests/pq/provider.test.ts`).
- **Residual risk.** The reference C is not masked against power or EM analysis,
  and neither it nor the WebAssembly engine running it is measured constant-time
  ([environment-threat-catalog.md](environment-threat-catalog.md) E5). Published
  timing attacks on earlier HQC versions exist; whether v5.1.0 removes them was
  not assessed. Wiping linear memory cannot erase engine, JIT, or GC copies.
  HQC v5.1.0 is the HQC team's release, not a finalized FIPS standard. The bridge,
  the portability layer, and the v3 composition are self-authored and
  self-reviewed; none is independently audited. No advisory search specific to the
  HQC reference was performed. These residuals keep `release-approved` blocked.

### zxing-wasm 3.1.8 assessment (2026-12-04)

- The official [3.1.8 release](https://github.com/Sec-ant/zxing-wasm/releases/tag/v3.1.8)
  was published 2026-11-24, after [3.1.7](https://github.com/Sec-ant/zxing-wasm/releases/tag/v3.1.7)
  (2026-11-15).
  - 3.1.7 restores legacy-browser compatibility: it builds with Emscripten 7
    and lowers the WASM, and it reads `Blob` input without `Blob.arrayBuffer()`.
    It also moves ZXing-C++ to master commit `f19f7c6e`.
  - 3.1.8 updates ZXing-C++ to
    [v3.2.0](https://github.com/zxing-cpp/zxing-cpp/releases/tag/v3.2.0) and
    removes the `type-fest` dependency.
  - The upstream v3.2.0 notes cover v3.1.1 to v3.2.0. They list "Fixed 2
    externally reported security vulnerabilities" without naming the commits,
    and the zxing-cpp repository lists no security advisory.
  - zxing-wasm 3.1.6 already shipped `2c3dcfef`, 90 commits past v3.1.1. That
    includes the MicroPDF417 undefined-behavior fix (`50d0f676`) and the
    externally reported `tryDenoise` heap-buffer-overflow fix (`ca5314ea`,
    upstream #1169). The 3.1.6 assessment below records the latter as wide-image
    out-of-bounds access prevention. The two unnamed security fixes may
    therefore have shipped already.
  - This move adds only `2c3dcfef..f66b8ab4`. QR Crypt reads only
    `QRCodeModel2` (`reader-module.ts`). On that path the added range includes:
    - QR detector NaN-to-int undefined-behavior fixes (`ecbccf2a`, `89dc3dbe`);
    - an assertion fix for a degenerate regression line (`bae71536`);
    - a detection change for round, non-compliant finder patterns
      (`39c99c9c`, upstream #1183).
  - The range's `ImageView` overflow check (`6314c780`) hardens the
    size-checked constructor, which zxing-wasm's read calls do not use.
  - These are upstream dispositions, not a demonstrated QR Crypt exploit or a
    decoder audit.
- The [3.1.6→3.1.8 source diff](https://github.com/Sec-ant/zxing-wasm/compare/v3.1.6...v3.1.8)
  has 10 commits. All files outside the test snapshots were read:
  - Emscripten moves from 6.0.12 to 7.0.1. The minimum-browser checks are set
    to 0, and new `wasm-opt` passes lower and validate the output against the
    legacy baseline.
  - `DYNAMIC_EXECUTION=0` is unchanged, so the CSP still needs only
    `'wasm-unsafe-eval'`.
  - `scripts/swc-emscripten.ts` keeps the `locateFile` URL contract that
    `reader-module.ts` relies on.
  - `readBarcodes` gains a `FileReader` fallback for `Blob` input. The
    `type-fest` removal is type-only.
  - `.browserslistrc` adds `iOS >= 13` as a build target for the shipped JS.
  - The rest are development-dependency and CI-action bumps pinned by commit,
    test, editor and lint configuration, and removal of a `bundlewatch>axios`
    override.
  - Nine commits carry GitHub web-flow signatures (committer `GitHub`). These
    show the commits were made through GitHub, not signed with a maintainer key.
  - `0327eb1`, a direct push that changes only a test timeout, is unsigned.
  - The ZXing-C++ range `2c3dcfef..f66b8ab4` (77 commits) was not reviewed
    line by line.
- The [registry tarball](https://registry.npmjs.org/zxing-wasm/3.1.8) matches
  its published SHA-512 integrity and SHA-1. Reader WASM is **946,307 bytes**,
  SHA-256 `8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d`.
  - That equals the package's own `ZXING_WASM_SHA256` export.
  - The packaged `ZXING_CPP_COMMIT` export records
    `f66b8ab4909e2ce33a1dc68add372e8d2ef99007`, the commit tag `v3.2.0` points
    to ("release: prepare v3.2.0").
- The release tag resolves to `dda443157c31f7bac615a7087250924b715b6f06`, also
  named by the registry's
  [SLSA resolved dependency](https://registry.npmjs.org/-/npm/v1/attestations/zxing-wasm@3.1.8).
  - That provenance records `.github/workflows/release.yml` on `main`, a
    GitHub-hosted runner, and run 45441770838.
  - Both publish and provenance statement subjects use SHA-512 and match the
    downloaded tarball. The registry record supplies no `gitHead`.
  - Both registry ECDSA signatures verify with the
    [official registry keys](https://registry.npmjs.org/-/npm/v1/keys) (key
    ID `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U`).
  - This checks metadata/content consistency. The assessment did not verify
    the Sigstore certificate/log chain or reproduce WASM from source.
- The official GitHub
  [published-advisory query](https://api.github.com/advisories?ecosystem=npm&affects=zxing-wasm%403.1.8)
  for `zxing-wasm@3.1.8` and the [OSV](https://api.osv.dev/v1/query) query
  returned no records on 2026-12-04. That scope does not prove that no
  vulnerabilities exist.
  - ZXing-C++ v3.2.1 (2026-12-03) adds:
    - QR decoder spec-conformance checks (`3325a54f`);
    - a fix for the 3.2.0 Micro QR detection regression (`7cb00607`, upstream
      #1193);
    - a `BitArray` undefined-behavior fix (`9463eab7`).
  - No zxing-wasm release ships v3.2.1 yet. Upstream advises waiting for 3.2.2
    because of a PDF417-only regression (#1205). Neither regression is in QR
    Crypt's format set.
- Integrated checks on 2026-12-04 (commit `27ccfd6`):
  - The lockfile moves only `zxing-wasm`. It drops `type-fest` 5.10.0 and its
    child `tagged-tag` 1.0.0, which had no other parent.
  - Both the production and relay builds emit the reader as a hashed
    same-origin `assets/zxing_reader-*.wasm`, byte-identical to the package
    file. The service worker precaches it with revision `8451d7fe…`.
  - The only `jsdelivr` string in either bundle is the library's default URL
    template, normalized as
    `https://fastly.jsdelivr.net/npm/zxing-wasm@3.1.8/dist/${}/${}`.
  - The relay build's checker allows exactly that template
    (`scripts/relay-bundle-allowlist.mjs`). In both builds, the `locateFile`
    in `reader-module.ts` returns the same-origin asset for every `.wasm`
    request, and `connect-src 'self'` blocks external fetches.
  - `public/_headers` is unchanged. `tests/e2e/security.spec.ts` still requires
    `'wasm-unsafe-eval'` and rejects bare `'unsafe-eval'`.
  - These passed locally: typecheck, lint (no errors), the full Vitest suite
    (2,144 tests in 115 files), both builds, both package audits and
    `scripts/check-assessed-releases.sh`. Browser E2E runs in CI.
  - No Vitest test decodes with the real reader, and the PWA E2E only warms it.
    Real decoding of QR Crypt frames with this reader is exercised by the Native
    relay Windows job (`native-relay.spec.ts`, 17 synthetic camera frames of a
    v3 message). It passed with all 18 WebView2 cases in Native relay runs
    [47242308324](https://github.com/transparent-pegasus/qr-crypt/actions/runs/47242308324)
    (pull request) and
    [47242508830](https://github.com/transparent-pegasus/qr-crypt/actions/runs/47242508830)
    (push).
  - Physical-device decode cost, independent audit and
    environment-independent reproduction remain unverified.

### zxing-wasm 3.1.6 assessment (2026-10-29)

- The official [3.1.6 release](https://github.com/Sec-ant/zxing-wasm/releases/tag/v3.1.6)
  was published 2026-10-19. Its changes include wide-image out-of-bounds access
  prevention, reduced temporary allocations, and cleanup of C++ result vectors
  after `readBarcodes`, including conversion failures. This is an upstream
  disposition, not a demonstrated QR Crypt exploit or a decoder audit.
  The release track assessed the
  [3.1.2→3.1.6 source diff](https://github.com/Sec-ant/zxing-wasm/compare/v3.1.2...v3.1.6),
  including result fields and build/publication changes. Camera downscaling
  bounds the wide-image prerequisite; repeated decoding makes cleanup relevant.
- The [registry tarball](https://registry.npmjs.org/zxing-wasm/3.1.6) matches
  its published SHA-512 integrity and SHA-1. Reader WASM is **946,860 bytes**,
  SHA-256 `5003fb4b88c4fbd1fd518a2fd8c8ad365c519e183a08c03a322dddfea3cea84e`.
  The packaged `ZXING_CPP_COMMIT` export records
  `2c3dcfeffa7878950a58c1703c86774a428b0c91`.
- The release tag resolves to
  `354547ec9c1c1816d666fe0a6e2695f75a4cdc89`, also named by the registry's
  [SLSA resolved dependency](https://registry.npmjs.org/-/npm/v1/attestations/zxing-wasm@3.1.6).
  Both publish and provenance statement subjects use SHA-512 and match the
  downloaded tarball. The registry record supplies no `gitHead`.
  The release track also verified registry ECDSA signatures with the
  [official registry keys](https://registry.npmjs.org/-/npm/v1/keys), retrieved
  through the registry's own trust channel.
  This checks metadata/content consistency; the documentation assessment did
  not verify the Sigstore certificate/log chain or reproduce WASM from source.
- The official GitHub
  [published-advisory query](https://api.github.com/advisories?ecosystem=npm&affects=zxing-wasm%403.1.6)
  for `zxing-wasm@3.1.6` returned no records on 2026-10-29. That scope does not
  prove absence of vulnerabilities.
  The exact-pin move still requires integrated same-origin asset routing,
  precache, reader-readiness and CSP checks. Physical-device decode cost,
  independent audit, and environment-independent reproduction remain unverified.

### zxing-wasm 3.1.2 (historical 2026-08-02 record)

- Replaces `@zxing/browser` (removed). `@zxing/library` remains a **devDependency**
  only, used by unit and Playwright helpers to decode generated PNG pixels; it is not
  in the shipped bundle
- npm provenance ✓. Upstream is ZXing-C++ compiled to WebAssembly via Emscripten;
  the packaged reader binary is built from zxing-cpp commit
  `179be6ac9c1b2a75ff0017a237c6546fea3c7d12`
- Shipped artifact: `zxing-wasm/reader/zxing_reader.wasm`, 1,065,866 bytes,
  SHA-256 `0e8d688d71932ebb6b8b33f700d43d3cb997f59ed9cab3c05102d7f10288a392`
  (recomputed from `node_modules` on 2026-07-26). Vite emits it as a hashed
  same-origin asset and Workbox precaches it; the library's default CDN fetch is
  overridden by a module-scope `locateFile`. **No CDN, no runtime network request**
- Release evidence now includes an archive-internal `SHA256SUMS.files` covering
  every other ZIP member, fixed clean-checkout rebuild-and-compare instructions,
  and a CI gate that compares two production builds' sorted file sets and
  per-file hashes in one runner
- **The published binary still has not been independently reproduced from
  source.** The CI gate establishes same-environment determinism only;
  environment-independent reproducibility remains unverified. Cosign attests
  provenance (which workflow built from which commit), not source-to-binary
  correspondence. An attacker controlling the CI environment can still publish
  a correctly signed backdoor, which only an independent rebuild comparison can
  detect. Trust also continues to include the lockfile pin, npm provenance
  attestation, and recorded zxing-wasm SHA-256 rather than a zxing-wasm
  from-source rebuild
- **Not independently audited**; the exact-version published GitHub advisory query
  returned no entries on 2026-11-05
- Consequence for CSP: live `script-src` / `'wasm-unsafe-eval'` facts are owned
  by [threat-model.md](threat-model.md) §2
- Attacker-controlled camera pixels now reach a C++/Emscripten parser. See
  `docs/security/threat-model.md` T5 for the resulting denial-of-service residual
- Phone-side cost (decode latency, peak memory, long tasks, teardown responsiveness)
  is **not yet measured**; see `docs/develop/browser-matrix.md`

### Supply Chain

- Locked in `aube-lock.yaml` (must be committed). For the v1-era supply-chain
  decisions and the current re-check table, see `docs/security/threat-model.md` §5.1
- ZIP output is an in-house store-only implementation with no added dependency (`fflate` was rejected for lacking provenance)
- **RESOLVED (dev chain, re-verified 2026-07-29)**: `sharp` — `GHSA-f88m-g3jw-g9cj`
  (CVE-2026-33327 / CVE-2026-33328 / CVE-2026-35590 / CVE-2026-35591,
  GHSA published 2026-07-21; affected versions below 0.35.0). Former path:
  `wrangler@4.113.0` → `miniflare@4.20260721.0` → `sharp@0.34.5` exact-pin.
  Fixed by bumping wrangler to 4.114.0 (`miniflare@4.20260722.0` →
  `sharp@0.35.2`).
- **RESOLVED (runtime dep, 2026-07-25)**: `react-router` —
  `GHSA-qwww-vcr4-c8h2` (published 2026-07-24, high): RSC Mode CSRF bypass;
  vulnerable `>=7.12.0 <8.3.0`. The vulnerable path (React Server Components
  mode with server-executed actions) was never used by this client-only PWA,
  and the dependency was upgraded to `react-router@8.3.0` exact (the
  `react-router-dom` wrapper, which ends at 7.x, was replaced by
  `react-router` directly).
- **HISTORICAL RESOLUTION (dev chain, 2026-07-25; found stale
  2026-08-08)**: `brace-expansion` — `GHSA-mh99-v99m-4gvg` (high): DoS via
  unbounded expansion; vulnerable `<=5.0.7`. Paths: `workbox-build` → `glob` →
  `minimatch` → `brace-expansion@5.0.7` and `workbox-build` → … →
  `minimatch@5` → `brace-expansion@2.1.2` (build tooling only; inputs are
  repo-controlled glob patterns). Both selectors were forced to `5.0.8`. That
  version was itself vulnerable under `GHSA-rgw5-rvv9-x895`, published
  2026-07-30, which bypassed the mitigation this pin existed for. The
  2026-08-02 record asserting that `aube audit` exited 0 was already stale when
  written.
- **RESOLVED (build/test/deploy chain, 2026-08-08)**: `brace-expansion` was
  forced to `5.0.9` for both the `@5` and `@2` selectors; `2.1.4` is also
  patched, and using one 5.x version for both selectors was a deliberate
  one-version-in-the-graph decision. Only `brace-expansion@5` remains overridden
  to `5.0.12` (2026-10-12 remediation); the `@2` consumer and override were
  removed with `workbox-build`. Additional overrides then forced `fast-uri@3.1.5`,
  `nanoid` (now `3.3.18`, after the 2026-08-14 remediation), and
  `undici@7.29.0`. These packages are build, test, or deploy tooling and none is
  in the browser bundle. The known-advisory set grew from seven findings to
  eight during remediation; after the overrides, `aube audit` reported no known
  vulnerabilities on 2026-08-08.
- **RESOLVED (build chain, 2026-09-06)**: `fast-uri` moved from `3.1.5` to
  `3.1.6`; an override now pins `browserslist@4.28.7` instead of locked
  `4.28.6`. These close the six findings published to the GitHub Advisory
  Database on 2026-09-01/2026-09-02, individually recorded in
  [threat-model.md](threat-model.md) §5.1. Their Workbox/Babel/AJV paths have
  no direct application imports; the URI-parser findings do not establish
  application SSRF exposure. Only these two package versions and their lock
  references changed; every unrelated pin, integrity, and override remains
  unchanged. `aube ci` passed and `aube audit` reported no known
  vulnerabilities on 2026-09-06. Independent audit and release approval
  remain unresolved.
- **RESOLVED (build/test/deploy chain, 2026-09-12)**: exact overrides moved
  `sharp` `0.35.2` → `0.35.4` and `baseline-browser-mapping` `2.10.44` →
  `2.11.0`; Vitest and its locked sibling family moved `4.1.10` → `4.1.11`.
  Wrangler `4.114.0`, Miniflare `4.20260722.0`, workerd `1.20260722.1`, and
  every cryptographic pin remained unchanged. The affected paths and bounded
  reachability are recorded in [threat-model.md](threat-model.md) §5.1. None
  is imported by the deployed application, and this remediation changes no
  protocol, cryptographic suite, runtime network policy, or user workflow.
- **RESOLVED (build/test/deploy chain, 2026-10-12)**: exact overrides moved
  `brace-expansion` `5.0.9` → `5.0.12` (both selectors), `fast-uri` `3.1.6` →
  `3.1.8`, `undici` `7.29.0` → `7.29.1`, and `sharp` `0.35.4` → `0.35.5`; a new
  exact override pins `source-map-js@1.2.2`. These close the findings the
  scheduled external-security workflow reported from 2026-09-29 (three) through
  2026-10-11 (eighteen). Wrangler, Miniflare, workerd, and every cryptographic
  pin remained unchanged. The affected paths, each advisory, and bounded reachability are recorded in
  [threat-model.md](threat-model.md) §5.1. None is imported by the deployed
  application, and this remediation changes no protocol, cryptographic suite,
  runtime network policy, or user workflow.
- **RESOLVED (runtime and build/test/deploy chain, 2026-10-25)**: Zod moved
  `4.4.3` -> `4.6.6`, including the lint toolchain's copy through a new exact
  override; Vite moved `8.2.1` -> `8.2.4` and the Vitest family `4.1.11` ->
  `4.1.12`. Exact overrides moved `fast-uri` `3.1.8` -> `3.1.9` and `undici`
  `7.29.1` -> `7.30.1`; a new exact override pins `serialize-javascript@7.1.3`.
  These close all 17 findings from scheduled maintenance run `40089131460`
  (2026-10-24), reproduced locally before the change. Unlike the previous
  tooling-only remediation, Zod is imported by application validation. Each
  advisory, patched floor, affected path, and the Zod release's
  compromised-source/history-rewrite provenance check are recorded in
  [threat-model.md](threat-model.md) §5.1. Every cryptographic and QR-reader pin
  remains unchanged. No protocol, persisted-preference contract, network
  policy, or offline updater changes.
  Validation on 2026-10-25: frozen install and audit passed (zero findings,
  774 total dependencies); `make check` passed 97 files / 1,376 tests, with
  zero lint errors and the same 13 existing warnings. The production build
  retained 18 precache entries; the full mobile-Chromium suite passed 42/42
  tests with retries disabled, including offline crypto, CSP/non-persistence,
  and the damaged-artifact browser check. The release helper confirmed the
  exact Noble `0.7.1` pin still matches the official release. This is targeted
  remediation evidence, not a complete §3 review or independent audit; full
  freshness-unit dates remain unchanged.
- CI `validate` runs `aube audit` after `aube ci` on every push and pull
  request targeting `main` or `dev`. The approved 2026-09-07 maintenance
  contract additionally requires scheduled/manual, read-only external audit
  and exact-pin/latest-upstream comparison, extended on 2026-10-29 to cover
  both Noble and the decoder without short-circuiting either check; see
  [deployment.md](../develop/deployment.md). Local verification is recorded
  in §1.4; hosted workflow execution is separate evidence. Neither check
  updates an offline installation or maintains this written record automatically.
- Supply-chain pins re-verified clean on 2026-07-29: `eslint-config-prettier@10.1.8` and the rollup OMT `aube.overrides` entry (path and alias removed with `vite-plugin-pwa` on 2026-11-02; §1.8). `react-hook-form@7.82.0` was also pinned here until 2026-07-30, when it was removed from the dependency graph entirely: it was never imported by the application, so the pin guarded nothing.

**Release/decoder reconciliation, 2026-10-29.** Release-track source
`505de894faf1601736d2cacc15c96e88fd1d7186` selects decoder 3.1.6 and action-run
Wrangler 4.155.0, removes unused root Wrangler and its exclusive sharp
override, and retains Noble 0.7.1. Its isolated no-override Wrangler graph
audit passed; the project audit then failed on the existing low-severity
deepmerge advisory recorded in threat-model §5.1. Its local monitor passed
both official release comparisons. These are scoped author/self-review
results; the separately authored regressions and ordinary/extracted
browser suites still require integrated verification. The earlier dated
nonpublication and non-reproduction records remain in force.

Wrangler 4.155.0's [official release](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.155.0)
was published 2026-10-28 at `a09957ab53d871802993dda0dab73b5d0a7fdff1`.
The release track matched registry tarball integrity, registry ECDSA
signatures, and decoded provenance subject/source linkage. It did not perform
full Sigstore trust-policy verification. Exact action-tool selection does not
freeze its future transitive installation closure or establish source-to-binary
correspondence; no deployment was performed.

**Locked deploy toolchain, 2026-11-02.** `deploy/package.json` pins Wrangler
4.155.0 exactly; pinned aube 1.32.0 installs the reviewed graph from committed
`deploy/aube-lock.yaml` with `aube -C deploy ci` (35 packages resolved).
The deploy graph remains separate from root `aube.overrides`. The default
install leaves the `esbuild@0.28.2` and `workerd@1.20261023.1` build scripts
unexecuted; `deploy/node_modules/.bin/wrangler --version` still prints
`4.155.0`. `aube -C deploy audit` prints "No known vulnerabilities found".
CI `validate` installs, audits, and version-smoke-tests this lock on every push
and pull request targeting `main` or `dev`; daily/manual security maintenance
installs and audits it too. The deploy job runs the locked CLI from
`${{ runner.temp }}`, with only `contents: read` and Cloudflare credentials
scoped to its two upload steps. It creates no GitHub Deployment records.
The lock constrains dependency resolution; this audit and CLI smoke test do
not establish benign source, source-to-binary correspondence, or runner
integrity. No hosted deployment was performed for this check.

**Dependency residual recorded 2026-10-30; resolved by removal 2026-11-02 (§1.8).**
The 2026-10-29 deepmerge
assessment reproduced the library defect but found its sole call in the
reviewed build graph clones fixed internal defaults. No published fixed
upstream dependency path was found. Unfiltered `aube audit` still exited 1
with one low finding; the reachability bound supplies no audit pass or gate
exception. The gate then remained blocked, with root verification pending. See
[threat-model.md](threat-model.md) §5.1 for the path, prerequisites and closure
criteria. No suppression or fresh passing unit stamp is recorded.

The 2026-09-12 freshness re-check retained the exact
`@noble/post-quantum@0.7.1` pin. It remained the latest official release, its
tagged security policy continued to support `>=0.7.1`, and its tagged README
continued to state that the library has not been independently audited. The
current FIPS 203/204 potential-updates workbooks contained nothing newer than
the substantive 2026-09-07 assessment above, so that source assessment and its
benchmark measurements keep their original date. This re-check does not
establish independent audit, constant-time JavaScript, physical erasure, FIPS
conformance, or release approval.

**External-security remediation validation, 2026-09-12.** Source commit
`118f2172822040ac9c9db5dfc2eb8d82cc7d96a1` and tree
`602cc0513aa1aaeeda7478a0c967bc7001de8e5e` passed the frozen install and
zero-known-advisory gate (662 packages; 779 dependencies; zero findings at
every severity). `make check` passed typecheck, lint with zero errors and 13
pre-existing warnings, and 97/97 files with 1,376/1,376 tests. The production
build transformed 2,180 modules and generated 18 precache entries; the
ordinary browser suite passed 42/42 tests.

The registered Noble checks passed 17/17 files and 187/187 PQ tests, 1/1 file
and 6/6 upstream-vector tests, and both Node and UI benchmark groups for all
five ML-KEM-1024/ML-DSA-87 operations; the release helper confirmed official
`0.7.1` equals the exact pin. A build carrying that full source commit produced
a 19-member static archive with SHA-256
`04c8421f6d96dd1235dff76906f55bcdf70e43f2b8cd344834d962fdc7125d71`.
The standalone damaged-artifact check passed 1/1 with no skips or retries; the
extracted-archive gate passed 42/42 browser tests with no failures, skips, or
retry classifications and verified the same archive digest and all members
before and after. Hosted external-security workflow `34627963314` also passed
on this commit. These checks establish the tested source/artifact identity,
not deployment, independent audit, or release approval.

## 1.1 Findings F-01 / F-02 / F-03 (2026-07-28)

Self-review findings closed or deferred on branch `feat/receipt-and-key-id-guard`.
They do not close the external `release-approved` blocker.

### F-01 — Route A install procedure completeness

- **Found:** the README carried a partial Route A procedure while the archive's
  `INSTALL.txt` was the only self-contained copy that reaches the offline device;
  mandatory independent rebuild-and-compare was easy to understate.
- **Shipped:** `docs/develop/install-route-a/README.md` holds the complete Route A
  procedure, including pre-extraction container validation and an independent
  comparison that accounts for every archive member; both READMEs keep a summary
  plus a link. High-assurance use must use Route A only.
- **Closed 2026-08-03 — `INSTALL.txt` source derivation:** the release workflow
  no longer inlines that text. `docs/develop/install-route-a/INSTALL.template.txt`
  is the single versioned copy, rendered by `scripts/generate-install-txt.mjs`,
  whose only caller-supplied input is the independently authenticated source
  commit; the release version comes from `package.json` and the Cosign version
  from the release workflow, both inside the authenticated checkout, so no value
  from the archive under inspection feeds back into the comparison. Route A §5
  step 4 is now a byte comparison instead of an instruction-level reading, and
  the whole archive — payload, `INSTALL.txt`, and the regenerated manifest — is
  byte-compared. The archive copy carries the same operational contract as this
  repository's document: pre-extraction container validation before anything is
  written to disk, and the manifest reconstruction plus full-root comparison.
  A `.gitattributes` LF pin keeps two clean checkouts of one commit rendering
  identical bytes, so the mandatory diff cannot fail on an honest release.
  Contract pinned by `tests/unit/generate-install-txt.test.ts`.
  This narrows F-01 only; source-to-binary correspondence still depends on the
  independent rebuild being performed (§1, zxing-wasm entry).

### F-02 — Replayed / re-presented ciphertext

- **Found:** a recipient had no in-app signal that the same ciphertext had already
  been accepted, and nothing refused a reused authenticated message ID carrying
  different ciphertext.
- **Shipped:** decryption returns the authenticated `messageId` and `createdAt`.
  `src/features/receipt-cache.ts` keeps one module-local receipt map in each
  loaded app window's JavaScript realm (bounded at `MAX_SESSION_RECEIPTS`,
  oldest-first eviction). A matching ciphertext hash is flagged behind an
  explicit reveal; an authenticated message ID seen with different ciphertext
  is refused as `MESSAGE_ID_REUSED`. The map is not shared with other tabs or
  windows. Reload/restart resets it; `clearReceipts` also runs from the wipe
  coordinator's buffer-drop step and the boot controller's transient-clear path.
  Nothing frame- or assembled-artifact-derived is persisted: the §1 / T11 / T19 /
  clean-origin boot-gate invariant is unchanged. Receipt identity and verdict
  rules: [threat-model.md](threat-model.md) §5.
- **Deferred / open security-design decision — persistent cross-session replay
  detection:** implementing it requires relaxing the
  no-frame-or-artifact-derived-persistence invariant, device-keyed opaque tags
  instead of a public ciphertext hash, `receivedMessages` ownership in
  `readBootDecision` (`src/app/boot/boot-controller.ts`), and matching changes
  to `docs/spec/boot-and-reset-v2.md` (§2 sensitive-store scan). Not
  implemented here.
- **Also deferred:** conversation IDs, monotonic sequence numbers, hash chains,
  and adding an inner message ID to `sym-message` (all wire-format changes).

### F-03 — Imported-bundle key-ID shadowing

Closed under unique indexes and `KEY_ID_CONFLICT` / `DUPLICATE_KEY` refusal; see
[threat-model.md](threat-model.md) T22. **Deferred:** hiding an unverified
signer's plaintext behind an explicit action, and binding the sender public key
into the signing target.

## 1.2 Findings NSR-01 / NSR-02 / NSR-04 / NSR-05 / NSR-06 (2026-08-03 and 2026-08-08)

Two advanced-adversary reviews of the same tree, one in-repository and one
external, reconciled against the code before anything was implemented. They do
not close the external `release-approved` blocker, and neither review was
independent of this repository in the sense §4 requires.

Two claims in the external review were **not** reproducible and were rejected
rather than acted on: it cited a production revision that does not exist in this
repository, and it stated that the symmetric encrypt path already re-resolved
its key from storage at action time, which contradicted both the code and the
T14 residual as they stood at the time.

### NSR-01 — Stale key lifecycle state at encryption

- **Found:** the post-quantum branch took whole recipient and sender objects
  from the encryption page's cached list, so `encryptPq`'s revocation, trust,
  and status checks ran against a snapshot. A bundle revoked, or an identity
  rotated or deleted, in another tab after selection stayed invisible, and one
  further message could be encrypted to it.
- **Shipped:** the request carries ids on both branches and `encryptMessage`
  resolves them, so those rejections apply to what storage holds at press time.
  Pinned by the stale-record tests in `tests/ui/encrypt-page.test.tsx`.
- **Residual, unchanged:** a lifecycle write landing between that lookup and the
  cipher call. See [threat-model.md](threat-model.md) T14.

### NSR-02 — Version-tag action references in secret-bearing workflows

- **Found:** `github-release.yml` pinned every external action to a commit while
  the CI and promotion workflows used major-version tags — including the job
  that hands the Cloudflare API token, account id, and workflow token to
  `wrangler-action`.
- **Shipped:** every external `uses:` in every workflow is a full commit,
  checkouts no longer persist credentials, and
  `tests/unit/workflow-action-pins.test.ts` fails the suite on a new unpinned
  action. `mise-action` reuses the commit `github-release.yml` already pins.
- **Residual:** pinning stops silent tag movement. It does not secure a
  compromised runner, the GitHub control plane, or a malicious pinned revision.

### NSR-04 — Relay cleanliness going stale during a session

- **Found:** the clean-origin proof held its exclusive lock only while it ran,
  so a key written in another tab after publication left the origin relaying
  while it was no longer clean — the residual race T19 recorded.
- **Shipped:** a relay session holds the same lock for its lifetime
  (`acquireRelayLease`, released in the relay's single teardown path); a writer
  already inside the lock denies the session rather than queueing behind it.
  Proved from a second browser context in `tests/e2e/online-relay.spec.ts`,
  including a teardown that never touches the UI.
- **Residual:** write paths that take no lock at all — imported public bundles,
  deletes, renames, usage stamps — are outside the lease. None is counted by the
  clean-origin proof.

### NSR-05 — Relay accepted multi-frame symmetric transfers

- **Found:** the single-frame rule for `sym-message` / `symmetric-key` lived only
  in `qrFrameV2Schema`. The offline assembler reached it through
  `validateQrFrameV2`; the relay decoded through `guardQrFrameV2` and did not. A
  crafted two-frame `sym-message` was accepted at every split boundary,
  restoring the chunk-length partition as a covert channel on the exact path T21
  describes.
- **Shipped:** the rule moved into `guardQrFrameV2`, so every OCF2 frame decode
  path inherits it, and the superseded Zod clause was deleted rather than left as
  a second owner. Pinned by `tests/unit/relay-frames.test.ts`,
  `tests/ui/online-relay.test.tsx`, and
  `tests/pq/maximum-policy-boundaries.test.ts`.
- **Residual, unchanged:** the 277-bit covert floor in the smallest legitimate
  symmetric transfer. This removes one additional channel; it does not close T21.

### NSR-06 — Cosign identity-policy bypass in Route A verification

- **Found:** the release workflow pinned Cosign v3.0.6. High-severity
  [GHSA-fx35-mq7g-6g98](https://github.com/sigstore/cosign/security/advisories/GHSA-fx35-mq7g-6g98),
  published 2026-08-06, affects Cosign v3 through v3.1.2. When a legacy JSON
  bundle's `cert` value failed X.509 parsing, `verify-blob` could treat it as a
  raw public key and then skip certificate-chain and certificate-policy checks.
  A substituted bundle could therefore produce `Verified OK` while bypassing
  the `--certificate-identity` and `--certificate-oidc-issuer` policy Route A
  depends on.
- **Shipped:** the workflow's installed signer and isolated verifier image now
  pin [Cosign v3.1.3](https://github.com/sigstore/cosign/releases/tag/v3.1.3),
  including the verifier image index digest
  `sha256:9e5c2f2edc34351160407ca3416c61855bdf9403c3c5936e0f0be7fc261611b8`.
  The English and Japanese Route A procedures retain independent provisioning
  and authentication and require v3.1.3 or later.
- **Residual:** the repository controls its workflow pin, but the Route A
  verifier supplies their own Cosign binary; that version floor is an
  instruction, not an enforced control. The CI `aube audit` gate checks npm
  packages and would never have detected this Cosign advisory. The independent
  rebuild remains mandatory: this change removes an identity-policy bypass, not
  the source-to-binary gap.
- **Bootstrap follow-up, 2026-10-30:** the earlier signer/image correction did
  not patch the installer's embedded v3.0.6 verifier. The merged upstream
  installer commit and vetted bootstrap digest are recorded in §1.6. On that
  date, v4.1.2 was the latest tagged installer and retained the affected
  bootstrap. Recipient-side independent verifier provisioning remains required.

### Recorded, not implemented

- Independent third-party audit, independent reproduction of the release from
  source, and an authenticated rebuild toolchain remain the open external
  blockers (§1, §4). No repository change closes them.
- The T21 covert-egress floor (277 bits in the smallest legitimate symmetric
  transfer) is an architectural residual; reducing it further is a wire-format
  change and was not attempted here.
- The widened-QR promotion condition was recorded as unmet in
  `docs/develop/browser-matrix.md` rather than silently satisfied.

## 1.3 Merged 2026-08-12 nation-state-security review round (closed 2026-08-14)

Three same-skill runs reviewed revision `db082c7`. Exactly two have file-backed
reports under gitignored `.tmp/`: `nss-review-20260812-db082c7.md` (Claude,
NSS-R1–NSS-R8 plus the merge addendum) and `nss-codex-pY-20260812.md` (Codex
pY, NSR-01–NSR-10). The third run, Codex pW, was in-pane only; its executable
evidence — typecheck and lint passed, 75 Vitest files / 1,016 tests passed, 31
Playwright tests passed, the production build passed, and `aube audit` was
clean — is preserved in the first report's merge addendum. These are
same-skill self-investigations, not an independent review in the sense §4
requires.

The owner decisions and merged dispositions were taken as follows:

- **D1 — option A:** retain the permanent wipe-on-online switch with typed
  confirmation and acknowledgment parity; retain the one-transition
  maintenance token. The boot and wipe decision logic did not change.
- **D2 — default:** show the symmetric-key fingerprint at import and require
  an independent-channel comparison acknowledgment, without a wire,
  storage-schema, or persisted trust-state change.
- **D3 — accepted:** take the relay and README precision work. This reverses
  the earlier r1 misattribution: the existing PNG / ZIP / clipboard disclaimer
  did not refute the tension between persistent-storage and transfer claims.
- **D4 — approved and taken:** upgrade the exact `@noble/post-quantum` pin to
  0.7.0 through the complete `crypto-noble` unit; its audit, PQ, vector, and
  benchmark gate passed.
- **D5 — superseded 2026-09-07:** the owner approved external
  scheduled/manual maintenance for advisories and unassessed Noble releases.
  The required workflow and helper are described in
  [deployment.md](../develop/deployment.md); local verification is recorded
  in §1.4. Offline installations still have no updater.

NSS-R8 remains `REPOSITORY_IMPLEMENTABLE` but deliberately deferred. Re-open
unverified-signer plaintext gating first if operator reports show the current
destructive identity alerts being ignored. Consider cross-session replay
persistence only with the device-keyed opaque-tag design named in F-02.
Sender-key binding is a wire revision.

The exact-device leakage campaign remains an `EXTERNAL_ASSURANCE` follow-up.
Evaluating a hardened native backend remains an architectural decision if
side-channel resistance becomes a requirement. Operator Cosign currency,
Route A navigation-response checking, the T21 277-bit covert-egress floor, E8,
and T13 retain their recorded deployment, external-assurance, or architectural
boundaries. This round changes no external-assurance status: the independent
third-party audit and environment-independent release reproduction blockers
stand, and `release-approved` remains unreached.

**Architectural residual (NSR-07).** As recorded in this round, the sole active
post-quantum suite concentrated confidentiality in ML-KEM-1024 and authenticity
in ML-DSA-87. No independently different component preserved the corresponding
property if that structured-lattice family failed. Hybridization or
diversification would be a versioned-protocol redesign requiring independent
design review, not a dependency swap.

**Updated 2026-12-02 (v3).** The v3 redesign takes that step after the
2026-11-30 lattice publications ([threat-model.md](threat-model.md) T14).
Confidentiality now requires both ML-KEM-1024 (module lattice) and HQC-256
(quasi-cyclic codes) to fail, and authenticity rests on SLH-DSA-SHA2-256f
(hash-based), so the structured-lattice concentration no longer describes the
active suite. The residual is narrower but remains `ARCHITECTURAL_RESIDUAL`:
HQC-256 follows the HQC v5.1.0 reference, not a finalized FIPS standard; the
combiner, Worker integration, WebAssembly bridge, and portability layer were
designed and reviewed within this development process, with no independent
design review or audit; the hybrid adds nothing against a shared failure (the
CSPRNG, HKDF-SHA-512 / AES-256-GCM, the combiner code, or the device); and
`OCM2` ciphertexts captured before the cutover keep their v2 protection. This is
a concentration record, not evidence of a present break.

## 1.4 F1–F5 follow-up (2026-09-07)

The integrated application, tests, Noble 0.7.1 dependency graph, and release
controls were verified at `66076e0eb5be608424230c9ec6474fbd7d1e94c4`, based on
`1ae9cf5c675068b30d8b5e3a8f7fa092106824a5`. Subsequent evidence and freshness
edits change documentation only. An independently assigned agent source review found no
remaining Critical or Important implementation findings. These local results
are not a production-release approval or evidence of hosted signing/publication.

Evidence classification clarified 2026-10-29: the assigned agent review and
regression authorship are self-review within this development process, not an
independent third-party audit. Browser results below use desktop Chromium with
mobile emulation; they supply no Android/iOS physical-device measurements or
evidence that an operator performs the comparison correctly.

The assessment assumes persistent targeting of a few installations across
provisioning, use, captured ciphertext, and retirement. Supply-chain influence,
unsupervised custody, nearby observation, and browser/OS/firmware compromise
remain relevant; device access, observation duration, and attack cost remain
uncertain. No demonstrated mathematical break or unlimited adversary is
assumed. Honest Web Locks/IndexedDB and cooperating sensitive writers bound
the relay control; an independently trusted comparison channel bounds
person-binding. See [environment-threat-catalog.md](environment-threat-catalog.md).

| Item | Review severity | Control class | Implemented behavior |
| --- | --- | --- | --- |
| F1 — abbreviated fingerprint authentication | HIGH when short codes are the authentication check | `REPOSITORY_IMPLEMENTABLE` | `formatFingerprint` and `Fingerprint` display all 64 lowercase hexadecimal digits. The composite identity is authoritative at import and saved-key confirmation; complete KEM/signing hashes are supplementary. EN/JA instructions require the intended person's full digest through an independent channel. Symmetric import also requires full comparison. |
| F2 — stale relay admission | MODERATE | `REPOSITORY_IMPLEMENTABLE` | `BootController.acquireRelaySession(signal)` acquires the exclusive lease before reading actual key/PQ-identity/Vault stores, validates lifecycle, and retains that lease through teardown. Missing callback/locks, cancellation, failed or dirty reads, and stale lifecycle reject and release. `refreshRelayEligibility` supplies display state only. |
| F3 — packaged-browser verification gap | MODERATE | `REPOSITORY_IMPLEMENTABLE` | `E2E_ARTIFACT_ROOT` runs the full browser suite from the extracted ZIP without rebuilding. Complete member and archive checks run before and after; the exported tested digest is checked at signing and publication. A package-only damaged-JavaScript regression requires a real browser failure and healthy controls. |
| F4 — crypto dependency assessment | LOW | `REPOSITORY_IMPLEMENTABLE` | Exact Noble 0.7.1 follows the active/transitive assessment and selected-version checks in §1. A daily/manual read-only maintenance workflow audits the lock and compares the exact pin with the official latest release, failing on an unassessed version or fetch error. |
| F5 — header documentation mismatch | LOW | `REPOSITORY_IMPLEMENTABLE` | Threat model, Route A EN/JA instructions, environment references, and archive template agree: an absent/failing persisted sentinel-response verdict blocks boot. This checks the sentinel, not actual navigation or arbitrary asset responses. Actual-server validation remains `DEPLOYMENT_ENFORCED`. |

Verification on 2026-09-07:

- Frozen `aube ci` and `make check` passed on the verified revision:
  **96 files / 1,305 tests**, typecheck, and lint with zero errors and 13
  existing Fast Refresh warnings. Production build passed; `aube audit`
  reported no known advisories. The selected Noble graph also passed
  **179 PQ tests** and **6 independent vector tests**; §1 records their scope.
- The complete ordinary browser suite passed **40/40**, with no retries.
  Independent fingerprint regressions cover every digest position, former
  modulo aliases, suffix differences, EN/JA acknowledgements, trust gating,
  and the 320px comparison layout. Relay regressions complete real sensitive
  writes in a second context before admission and cover lease retention,
  pending-read cancellation, delayed acquisition, and lifecycle rejection.
- The complete extracted-archive browser suite passed **40/40**, with no
  rebuild or retries. ZIP SHA-256 was
  `5f6ee82a14a142889beba28f4ad31cf3866c8a2c8be4abb963e6a7a2a3f336e0`;
  all **19 members** and the ZIP digest matched before and after testing,
  and the exported tested digest matched. Both browser suites observed
  `QR_CRYPT_DAMAGED_ARTIFACT_EXECUTED` from the damaged asset while the
  healthy control booted and the original tree remained unchanged.
- Release helper regressions, all four workflows, release shell scripts and
  promotion inline shell blocks passed their tests/lints. Action tag pins
  matched, and the live upstream comparison passed for Noble 0.7.1.
  [deployment.md](../develop/deployment.md) records the archive contract and
  limits of these local checks.

The eight freshness invariants passed unchanged; only the nine affected
units were reviewed and stamped. Unrelated due `toolchain` and
`browser-support` units were not refreshed. The recorded host measurements
above do not fill the real-device browser matrix.

These severities describe the original findings' consequences within their
stated scope, not five demonstrated exploits. No key recovery, application
exfiltration, or exact-stack side-channel resistance was established.
E8/T21 valid-egress risk (QR, clipboard, PNG, ZIP, removable media), retained
old decryption keys, bounded window-memory replay detection, best-effort wipe,
and export/media residue remain. Independent audit, exact-device leakage
assessment, authenticated tooling, independent rebuild, actual deployment
checks, custody, and procedure effectiveness remain external work.

## 1.5 Correctness follow-up (2026-09-07)

The integrated correctness fixes and current-format cleanup passed the required
local checks at `e66ab694f9ba499190318698200293d31226ac25`, unchanged before
and after verification. Exact commands, outputs, and artifacts are retained in
`.tmp/final-verification.md` and its command logs.

- `make check` passed **97 files / 1,368 tests**, including UI/boot, PQ,
  ACVP KAT, multipart, publication, parser, and size-golden coverage, with no
  skips reported. Typecheck passed; lint reported zero errors and 13 existing
  Fast Refresh warnings. `aube audit` found no known vulnerabilities.
- `aube run bench:pq -- --run` completed five operations in each of Node and
  jsdom (10 local measurements). Actionlint 1.7.12 and ShellCheck 0.11.0
  passed all **4 workflows, 4 shell scripts, and 2 parsed promotion run
  blocks**. The official Noble release comparison passed for 0.7.1; all
  **8 freshness invariants** passed unchanged.
- The ordinary and extracted-archive browser suites each passed **40/40**,
  with zero skipped, unexpected, or flaky results and no retries. The ordinary
  production build passed; the archive suite served extracted bytes without
  rebuilding. Both suites observed `QR_CRYPT_DAMAGED_ARTIFACT_EXECUTED` from
  the damaged JavaScript while healthy controls and unchanged originals
  booted. The ordinary evidence run repeated an earlier 40/40 pass after a
  verifier-only JSON filename collision; no source changed.
- The ZIP digest and all **19 extracted members**, including `INSTALL.txt`
  and `SHA256SUMS.files`, matched before and after the archive suite. All
  **17 application payload files** matched the ordinary tested build. The
  actual ZIP SHA-256, `SHA256SUMS`, and exported `tested_archive_sha256` agreed:
  `13b980fb6a05915b06bcf74782b5a53e13f2388f81e18568601ce155ca00d948`.

The unimplemented `OCB2` prefix, backup-type branches, and synthetic backup
sizing were removed; unknown inputs remain rejected. The longest current
1,000B frame (`pq-public-identity`) measures **1,525 characters**. The raw
1,100B case measures **1,659 characters**, fitting EC-Q's 1,663-character
capacity but rejected by the unchanged 1,000B chunk limit. Active artifact
bytes and frame-count goldens remain unchanged.

Publication regressions execute the actual inline publisher with stubbed
GitHub and Docker/Cosign boundaries. Live signing/publication was not performed;
hosted CI and final independent review remain separate gates. The assurance
limits and `release-approved` blocker above remain unchanged.

`size-goldens` was stamped 2026-09-07 after its tests passed in the complete
suite; other unit dates and all invariants were retained. The capacity documentation
review and Linux Chromium Pixel 7 emulation do not supply Android Chrome or
iOS Safari device measurements: `browser-support` remains incomplete with
`last_checked: null`, and [browser-matrix.md](../develop/browser-matrix.md)
is unchanged. The unrelated due `toolchain` update was not performed.

## 1.6 Integrated repository verification (2026-10-30)

The verified application source is
`4861fd9680539d57ff5d41b8d1c4b7f2aaa07f10`. Recorded local checks passed:
`make check` (**102 files / 1,577 tests**, typecheck and lint with zero errors
and 13 existing warnings), production build, and deterministic rebuild with
identical file sets and SHA-256 hashes. The complete ordinary and extracted-ZIP
Chromium suites each passed **43/43**, with no retries. Both execute damaged-JS
failure/healthy controls and the actual timer/128-frame relay regression.

The **2,184,610-byte** ZIP and all **19 members** matched before/after browser
execution. Original packaged, tested and actual ZIP SHA-256 agreed:
`da48a34b4256f0f419034336c90d479f896165175846c972c1b3a699a9c0da25`.
The five-case Node-only reference benchmark passed; mean milliseconds were
0.5548/0.6938/0.8158 for ML-KEM keygen/encapsulate/decapsulate and
9.6414/2.2986 for ML-DSA sign/verify. These are throughput references, not
physical-device, constant-time or leakage measurements; older tables retain
their original dates and scope.

The separately reviewed CI follow-up `686b6b2df2ef7e957e599820415b285ddabbd262`
(integrated as `f61f79bae352cebde5aa4069d4546cc087c527d5`) selects merged
[installer PR #252](https://github.com/sigstore/cosign-installer/pull/252), commit
`af595e623eec1ede52d6322f53b635d5def0a95a`. Its embedded and requested Cosign
are 3.1.3; the Linux amd64 hardcoded SHA-256 is
`4629c757b7618056f8ddd7e2625ae9fdd94c0372a65049520bc7d9df9efc7f71`,
checked before execution. At that assessment, the latest tagged installer v4.1.2
remained affected; this is an upstream-commit exception, not a new release tag.
Artifact upload v7.0.2/download v8.0.2 use exact SHAs; Wrangler action v4.0.0 and binary
4.155.0 remain selected. Static upstream/source/digest checks support this
bootstrap correction, separately from the application runs above.

Unfiltered audit at that assessment still reported the one low deepmerge
advisory (§5.1 of the threat model). No passing deps/crypto-noble/security-review stamp or hosted-CI
pass follows. ci-actions awaits matching green hosted CI. Initial packaging
without COSIGN_VERSION stopped before ZIP creation; the corrected workflow
environment passed. A multiline metadata harness check was corrected to an
HTMLParser; all nine static checks passed. These diagnostics changed no product
code. Evidence is development-process self-review on desktop Chromium, not
signing/publication, independent source rebuild, third-party audit, actual-server
assurance or Android/iOS device measurement. `release-approved` is not reached.

## 1.7 Targeted PR #129 CI recheck (2026-10-31)

The graph at `ce93ff0aea88731eadd993a97855e351723d7e91` acquired two additional
moderate audit findings after its hosted runs: glob GHSA-3g3m-2fjr-6pw4 and
minimatch GHSA-g3hv-75wg-m249. Exact overrides to glob 14.0.3 and minimatch
11.0.3 remove them. The assessed source, compatibility bounds and removal
conditions are recorded in [threat-model.md](threat-model.md) §5.1 and the
freshness registry. No direct dependency or deepmerge path changes.

Local verification of that source with the two overrides passed frozen
installation, typecheck, lint (zero errors and the existing 13 warnings),
**102 test files / 1,577 tests**, production build, and the full ordinary
Chromium suite (**43/43**, retries disabled). The first post-update unit run
hit the existing 20-second child-process limit in the offline release
publication fixture. All 47 publication tests and then the complete suite
passed on recheck, without code, assertion or timeout changes; the transient
timeout's cause was not established. With the same build-SHA input, all
28 production files and their hashes matched the pre-update build.

Unfiltered audit on 2026-10-31 still exited 1 solely for deepmerge
GHSA-gcqx-w48m-w2h4, left unchanged at the owner's request while awaiting an
upstream fix. Hosted `validate` therefore still stopped before typecheck/lint/unit/build; the local
commands above were run separately past that stop. The repository has no
formatting CI gate; an additional diagnostic found the same 180 inherited
formatting warnings, with no newly affected files. No passing audit,
hosted-validate pass, freshness stamp, release approval or independent review
is implied. Security disclosures and the physical-environment catalog retain
their existing scope.

## 1.8 Service worker built from repository source (2026-11-02)

`src/sw/service-worker.ts` replaces the `vite-plugin-pwa` generator with
`workbox-core`, `workbox-precaching`, `workbox-routing`, and
`workbox-strategies`, each a direct `^7.4.1` runtime dependency. The build
emits one unminified classic `dist/sw.js` script (about 75.8 kB), with no
`import`, `importScripts`, or separate `workbox-<hash>.js` runtime.
`scripts/precache-manifest.mjs` supplies 11 precache URLs: with content hashes
normalized, membership matches the previous worker except for the removed
`workbox-window` chunk. The static manifest is `public/manifest.webmanifest`.

The worker retains `clientsClaim()`, precaching, outdated-cache cleanup,
the `/index.html` navigation fallback excluding `/about/`, and the
NetworkOnly sentinel route. Its generator admits exactly `js css html svg
png wasm webmanifest`, keeping the sentinel's `txt` out of precache.
Registration uses the browser API for `/sw.js` with scope `/`, only in
production and when service workers are supported. The repository worker
adds no `skipWaiting()` call or message listener; Workbox's default router
still handles its own `CACHE_URLS` message type, as the generated worker did.
This preserves the browser-replacement residual and sentinel-only wipe evidence.

Against integration tip `8d1199e`, the locked graph shrinks from 713 to 439
package versions (274 removed). Removing `vite-plugin-pwa` / `workbox-build`
resolves deepmerge GHSA-gcqx-w48m-w2h4 by removal and eliminates the former
`glob@11` (GHSA-3g3m-2fjr-6pw4), `minimatch@5.1.9`, rollup OMT alias,
`serialize-javascript` (GHSA-m5mm-p8h7-m29v), and `fast-uri` paths recorded in
[threat-model.md](threat-model.md) §5.1. The OMT alias, serialize-javascript,
fast-uri, glob, and `brace-expansion@2` overrides are deleted. Eight remain:
`brace-expansion@5`, `minimatch`, `browserslist`, `nanoid`, `undici`, `zod`,
`baseline-browser-mapping`, and `source-map-js`. The `minimatch@11.0.3`
override still protects the eslint/typescript-eslint graph.

Unfiltered `aube audit` exits 0 on 2026-11-02 and prints:

```text
No known vulnerabilities found
```

Implementation verification at `f4fb190` / `d62dc2e` recorded **1,604/1,604**
unit/integration/UI tests, **43/43** ordinary browser tests, real packaging,
and byte-identical production rebuild checks passing. This is scoped local
implementation evidence and a dated known-advisory result. It does not
establish benign upstream source, hosted-CI success, independent review, or
release approval, and no `last_checked` stamp is advanced.

## 1.9 Local review-followup verification (2026-11-03)

The retained `make check` run exited 0: 105 files / 1,638 tests, including the
unchanged PQ goldens and upstream-vector KATs; typecheck passed and lint reported
0 errors / 13 existing warnings. Static checks after the E2E timing-harness
adaptation also exited 0. The ordinary full mobile-chromium browser suite passed
43/43 with two workers. Root `aube audit --json` exited 0 with no advisories and
zero vulnerabilities in every severity across 439 dependencies. The official
latest-release helper exited 0 with Noble 0.7.1 and zxing-wasm 3.1.6 matching
the exact pins. No package or lockfile changed.

Clean source `e832072ad780398749d8887e0cbfca60bba6bcea` passed the production
build/package and exact extracted-archive browser gate: 43/43 with eight
workers. ZIP and all 17 extracted members verified before and after the run;
packaged and tested archive SHA-256 matched:
`b8eeb673048800d93cabe4d2a0be215d198390ae5ea91daa8e3324eda7872af9`.
Both full browser suites include the healthy/damaged-asset regression. An
additional passing extracted-byte test with one worker supplies the retained
`long-text-metrics.json` values above from the same source and archive.

This is local, unsigned source/artifact verification. No signing, publication,
deployment, or new hosted-CI evidence follows. Independent audit, signature/log
trust-chain verification, independent source rebuild, physical-device
measurements, and `release-approved` remain unestablished.

## 1.10 Relay bundle integration and native-host contract (2026-11-03)

At `1a9f16544a0d9d750c494d4226317245c8a071d5`, the isolated relay bundle was
reconciled with current dependencies and web admission/build-identity fixes.
The complete default suite passed 1,788 tests in 108 files. The real relay build
measured 2,043 graph module IDs and four final files; its unchanged strict
module/output gates and negative build cases passed. The only URL-template
allowance change replaces the obsolete decoder 3.1.2 template with the exact
installed 3.1.6 template; it permits no CDN request.

Header-less relay browser tests passed 7 Chromium and 4 WebKit cases. Three
individual WebKit cases remain skipped because their clipboard grant or fake-camera
setup is Chromium-specific. Common CSP, own-file requests/no SW, sym/pq playback,
non-message rejection and close/reopen cleanup executed in both engines. Chromium
clipboard readback used actual browser APIs, but decoder inputs and visibility
events were injected and the camera source was synthetic. No native host or
physical-camera result follows from these browser checks.

The [native host contract](../spec/native-relay.md) records the device prohibition,
missing response-policy limits, OS/runtime residuals and product/package/publication
gates. The separately retained [G0r snapshot](../develop/native-spikes/g0r-20261025.md)
records all 16 observations and their original source identity. Five native hosts
each passed 14/16; automatic clipboard failures, absent physical capture and absent
independent native PNG-content readback remain explicit. Native implementation and
release assurance must be established on their own candidates; no independent
third-party audit or release approval is added by this integration.

Follow-up source `caeef7181119964a82908a7f470583de10d52879` passed the complete
1,794-test suite in 109 files, type checking, and lint (13 existing warnings).
The relay inventory remains 2,043 module IDs and four files. Ordinary web E2E
and the extracted static-package suite each passed all 45 cases, including the
delayed display-probe regression and healthy/damaged JavaScript controls.
The packaged suite verified ZIP SHA-256
`8d1ce05e31e52780c7d921827ea045c95022beb0bd22bf2d0e582faee26b50e7`
and all 17 extracted members before and after execution. Production rebuilds
were byte-identical. These are PWA checks; they do not establish native runtime,
MSIX, physical-device or publication gates.

## 1.11 Windows native runtime checkpoint (2026-11-04)

Source `75b1324965b9a966a544f0191d6abb8b19e38bd1` and its identical-tree PR
merge `6e2a8bc96cef476f78ce9d7b9ab34d1fe7cc5232` each reached all 18 native-suite
cases: **16 passed, 2 failed, no skips, retries or flaky results**. The
[push execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41681837866)
and [PR execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41681845127)
used Windows Server 2025 build 26100 and WebView2 `156.0.4314.50`.
The push EXE SHA-256 is
`2a068c7ee0a909d0c2b318feaf3a50877dbf6b03b9988b0b2f755c785c25cad7`;
its evidence ZIP SHA-256 is
`949b7be294aef3286890c1e6253f04b120c6b25c512d82b594c5233560e0c464`.
All 14 actual-native attachments bind source, EXE, assets and locks to the owned
process/window, measured RID 8192/non-elevated token, owned CDP endpoint, and
successful owned-process/profile cleanup. Four other cases exercise portable
launcher/evidence boundaries.

All five OS lifecycle cases passed: active minimize/hide, late camera acquisition,
playback teardown and pending real-canvas cancellation. The compiled hide mutant
failed only the intended DOM-hide assertion while the original passed. Actual
native clipboard text matched all frames with Windows CRLF separators; native
PNG readback decoded correctly. Camera input was synthetic. Popup denial, denied
internal IPC and initial/reloaded asset identity also passed. Playwright attachment
uses `noDefaults: true` so test-side focus emulation does not conceal OS visibility.

Acceptance remains blocked: external navigation made a GET to the owned inert
loopback sink despite preserving the application page, and the download case
observed completed progress. The fixture's two explicit CDP download `allow`
settings prevent this from proving native-default download behavior. Request-stage
confinement and safe native-default download observation require their own verified
corrections. The High-token rejection, compiled navigation/ACL controls and
independent launcher deadline/owned-descendant cleanup control passed; an earlier
intermittent 15-second PowerShell-helper timeout remains unexplained. Native
freshness dates remain unset. This is no Windows 11 client, physical-camera,
AppContainer, MSIX, store or independent-audit approval.

The request-stage correction at `aa29dd363c6c7a69d9730f7bb2ed253b619ab7db`
was measured in same-tree PR merge `d5d13794380e344cfb63023b4f12812cec75a2ce`
([execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41686771209)).
The controlled navigation sink received **zero requests**; passive evidence showed
one GET attempt, a local 403 response, then `net::ERR_ABORTED`, with no observed
DNS/connect/request-start timing. The server would return 200 if reached. Exact
application origin, heading and the single original page remained intact. The
suite still reported 16/18 because its retained zero-CDP-request assertion rejects
that locally answered attempt, and the separate download still completed. This
distinguishes request intent from measured server contact; it does not prove OS
network isolation. All 14 native identities/token/cleanup records and the existing
lifecycle/clipboard/control checks remained valid on that PR execution.
EXE SHA-256: `019e90969dabf7628e7805ab28c02bbe40626774340da60199de8fec18160077`;
evidence ZIP SHA-256:
`b295cce18df6fd9c59fd99e2defb2a696b9ddbacc54dc6c1d21668b1972aeb16`.
The separate [push execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41686759046)
failed in the original PowerShell token helper before obtaining a token observation;
its later native cases did not execute. That failure remains recorded alongside the
PR result, and native acceptance remains incomplete.

Ordinary CI passed for this source. Separately, frozen source
`1522a49dd964c15f5a71edbc9738fe6933223738` passed deterministic PWA rebuilding and
all 45 packaged E2E cases with retries disabled. ZIP SHA-256
`b900687a05e63b00b78805fd681d608c527e8094bcbdcf9c8aa6220d61bbfe03`
and all 17 extracted members matched before/after testing. This unsigned local
PWA artifact is not a later native candidate's artifact.

## 1.12 Windows manual relay candidate (2026-11-05)

Source `ae8dffac47489823fc67d75f9c169c8548be672f` passed the maintained
[Windows execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41913956770),
attempt 1: **18 passed, no skips, retries, flaky results or global errors**.
The runner was Windows Server 2025 build 26100 with WebView2 `156.0.4314.50`.
All 14 actual-native records identify the original EXE, source, locks and owned
process/window/CDP endpoint, with Medium RID 8192 and `elevated=false`.
The other four cases exercise portable launcher/evidence boundaries.

The original download retained native `default` behavior without a CDP save path.
Matching canceled GUIDs and complete empty before/final inventories establish
the measured denial. The isolated one-site allow mutant failed the same denial
assertion with a completed GUID and the exact contained 27-byte inert payload.
Both records passed the independent report replay, including helper normal
exit/EOF, candidate drainage, and owned root/parent removal. The linked helper
manifest matched the product manifest; source/EXE/locks and selected PowerShell
identities were retained. The helper is excluded from default builds and the kit.
The High-token guard, compiled navigation/ACL/hide controls, launcher exit/timeout
and descendant-cleanup controls also passed. Native clipboard text/PNG readback,
synthetic-camera lifecycle, exact embedded assets and locally answered navigation
with zero owned-sink requests passed on this candidate.

Earlier failures remain failures. The `5ff18c2` diagnostic execution `41869381043`
measured original/mutant download behavior but failed nested-report aggregation.
Source `392589b51d5e5bcd078c14685a734d2f45a26c32`
([execution](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41906878486))
passed 17/18: its download was canceled, but a process-membership guard rejected
cleanup, retained the directories and correctly blocked acceptance. The rejected
process identity was not captured, so its cause is unresolved. The new candidate
adds bounded rejection diagnostics without changing ownership/deletion guards or
deadlines; its success is not evidence of a causal fix. Separately, two runtime
string checks now reject malformed GUID/frame identifiers, with 50 independent
regressions passing after the recorded 16 failing cases before the fix.

The [Windows 11 x64 manual kit](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41913956770/artifacts/13365052221)
contains exactly 11 files: original EXE, build identity, Japanese instructions,
sample manifest and seven synthetic samples. Downloaded ZIP/member hashes,
sample provenance, CRLF text bytes and the actual EXE's AMD64/PE32+ identity were
verified. Direct PE imports contained no VCRUNTIME, MSVCP or WebView2Loader DLL;
this is not a claim that dynamic runtime dependencies are absent. WebView2 Runtime
remains required. The CI artifacts have limited retention.

| Artifact | SHA-256 |
| --- | --- |
| Original `qr-crypt-relay.exe` | `fbde9fd90bb3bdb5c0c68589107847b66e9a0d59229da3a67c36f05227445cc9` |
| Manual kit ZIP (3,103,164 bytes) | `193603c997094be3831bb779434c076e248e3cfa666c25799fefe40631ba9e2e` |
| Evidence ZIP (165 members) | `4b9f3132926d6ce9ed337bee09da53ef9c6b54c3451c2cd12c907f7dc5d2e05d` |

[Ordinary CI](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41913956836)
passed 1,799 tests in 110 files, all 45 web E2E cases, and 11 relay browser cases
with three existing, individually identified API skips. Typecheck and both package
audits passed; lint retained 13 existing warnings and no errors. Native dependency
checks passed; `RUSTSEC-2024-0370` and `RUSTSEC-2024-0429` remain informational
notices outside the inspected Windows target graph. A separate local deterministic
production rebuild and all 45 packaged PWA E2E cases passed on the same source,
with retries disabled and all 17 members unchanged before/after execution
(ZIP SHA-256 `b58a8cf39ebee6b5c45efb505aae9e652ba26ef3f6dd0610706bcbca81111f40`).
That PWA archive is not the Windows kit.

This milestone enables manual tests of the **unsigned developer relay**, using
synthetic samples on a separate online Windows PC. Windows 11 client and physical
camera behavior are the next measurements. MSIX, AppContainer, Store publication,
fixed offline-release interoperability and independent third-party audit remain
unapproved. CI success and these hashes do not attest a benign compiler, runtime
or OS, and do not authorize use on a device that holds or has held keys,
identities or plaintext.

## 1.13 v3 post-quantum cutover verification (2026-12-02)

The v3 implementation (commits `987cea5` through `be0786d`, based on `origin/dev`
`0aa35aaa982bd836d813372e7bce5b5bbae1034e`) and this documentation update were
verified locally on 2026-12-02 on Linux x86-64 (Intel Core i7-10870H, Node
26.5.0, aube 1.32.0). The documentation update changes no application source.

- `aube run check:hqc-wasm`: exit 0, printing `src/crypto/pq/wasm/hqc5.wasm: 32081 bytes, sha256 1563aa54fae744bfdd931c850c6aea8bbacad9095a7a7d9b77c10c44be2320ab, reproduced`.
- Root `aube audit` and `aube -C deploy audit`: no known vulnerabilities (§1).
- `make check`: typecheck passed; lint reported 0 errors and the 13 existing Fast Refresh warnings; Vitest passed 115/115 files and 2,131/2,131 tests.
- `make build-prod` and `aube run build:relay`: both passed. `dist/` holds the precached `assets/hqc5-DxDrOtg3.wasm` (32,081 B) beside the zxing reader; `dist-relay/assets/` holds only the zxing reader WASM, one script, and one stylesheet, with no `hqc5` file.
- `make e2e` and `aube run test:e2e:relay`: the web suite passed 46/46 in mobile-chromium (Pixel 7 emulation), and the relay suite passed 11 with the 3 known WebKit API cases skipped (text/PNG clipboard capture and fake-camera start), both in `make e2e` and in the separate relay run.
- `aube run bench:pq -- --run`: all 13 benchmarks completed (§1).
- Freshness invariants: all eight `verify` commands passed; invariants are verified and never stamped. Units whose `verify` passed on this tree carry `last_checked: 2026-12-02` in `.claude/skills/freshness/targets.yaml`; the others keep their earlier dates.

The ordinary browser suite ran on the production build served with `_headers`,
in headless Chromium with Pixel 7 emulation. No packaged-archive suite, hosted CI,
Windows native run, signing, or publication was performed for v3. The Windows
evidence in §1.12 used the retired two-frame `pq-message` kit and does not cover
the 17-frame `pq-message-v3` kit. No Android or iOS device was measured. These are
development-process self-checks, not an independent third-party audit;
`release-approved` is not reached.

## 2. Prohibited Claims (UI / README / CI)

None of the following may be used in UI, README, or CI displays.

- "FIPS certified" (implementing the FIPS 203/205 algorithms is distinct from FIPS 140 certification), or any statement that HQC-256 is a FIPS standard (it follows the HQC v5.1.0 reference)
- "completely secure" (a safety declaration without independent audit)
- A positive "audited" or "independently audited" for Noble, the HQC WebAssembly module, or the application (no independent audit is recorded; §4)
- "masked", "constant-time", or "side-channel resistant" (the HQC reference C is unmasked, and neither JavaScript nor WebAssembly execution is measured constant-time)
- "secure erase" / "complete deletion" (see docs/spec/boot-and-reset-v2.md)

The security screen must state explicitly: noble and the HQC-256 WebAssembly
module are not independently audited; neither the JavaScript nor the
WebAssembly implementation guarantees side-channel resistance; JS memory erasure
has limits (zeroize is incomplete due to GC, internal copies, and
optimizations). The EN/JA catalog keys `settings.security.caveat.1`–`caveat.3`
carry these statements.

## 3. Per-Release Verification Checklist

1. Check the latest FIPS 203 / FIPS 205 errata (on the relevant NIST CSRC pages)
   and the HQC releases at `gitlab.com/pqc-hqc/hqc`. A different HQC release or a
   finalized HQC standard is a protocol revision, not a dependency update
2. Check the `@noble/post-quantum` changelog, known vulnerabilities, and advisories
   and the `zxing-wasm` release/advisory assessment, reader WASM hash/size,
   upstream commit, and provenance. A decoder change never moves Noble incidentally
3. Confirm the KATs (`aube run test:pq-vectors`: FIPS 203/205 ACVP and HQC-5
   v5.1.0) are all green and that `aube run check:hqc-wasm` reproduces
   `hqc5.wasm` bit for bit from `vendor/hqc-5/` and `native/hqc5-wasm/`
4. Confirm the bundle makes no external network references **and** that
   same-origin traffic stays on the no-payload allowlist. Same-origin alone
   is not sufficient: a regression that POSTed relay text to this origin
   would still be same-origin. e2e (`tests/e2e/security.spec.ts` and
   `tests/e2e/online-relay.spec.ts`) must assert:
   - **Allowlist (methods, paths, and query keys):** static/PWA resources;
     recurring `HEAD /manifest.webmanifest?reach=…` (display probe); boot
     `GET /reachability-sentinel.txt?n=…` (destructive probe; the same
     response also yields the deployment-header verdict, so no additional
     request is made for it). No other
     runtime requests. Every allowed request must carry no query key beyond
     the two named above — checking method and path alone would let an allowed
     static GET carry a payload field in its query.
   - **Negative matrix after capture / copy / paste / playback / rejection /
     close / `pagehide` / timeout:** a unique relay payload marker and a
     marker from each sender-controlled `sym-message` / `pq-message-v3` field plus
     the refused `OCK2` / public-key artifact bytes are absent from request URLs
     including query names and values, request header names and values, request
     bodies, every IndexedDB database's schema names — database, object-store
     and index names and key paths — as well as its keys/values, CacheStorage
     metadata/bodies (static shell permitted), localStorage (only `{oc-theme,
     oc-lang, oc-offline-ack-pending, oc-online-tab}`), browser-context cookies
     (including HttpOnly), console,
     `window.onerror` / unhandled rejections, visible error text,
     `document.title`, `location.href`, and history state. **One marker set
     covers every sink**; a request oracle that searches fewer markers than the
     storage oracle is the hole this line exists to close. The byte-aware
     storage oracle's self-test plants a typed-array value marker, a marker
     that appears only in an object-store name, and an HttpOnly cookie marker,
     and requires exactly those three matches.
   - **Window-realm receipts must never appear in IndexedDB, localStorage, or
     CacheStorage.** Receipts are intentional module-memory residue in one loaded
     app window only (`src/features/receipt-cache.ts`), not shared with other tabs
     or windows. Reload, transient clear, wipe, or oldest-first bounded eviction
     removes detection coverage. A change that persists them fails this gate: it
     would store a frame- or assembled-artifact-derived value, break the
     clean-origin boot gate's "no frame- or artifact-derived residue" premise,
     and contradict `docs/security/threat-model.md` §1 / T11 / T19.
   - Errors use fixed i18n / `AppError` mappings — never interpolate raw
     input, frame metadata, `transferId`, hashes, or `caught.message`.
5. Review the `aube-lock.yaml` diff (provenance maintained)

## 4. Items to Record Here When the Independent Review Completes (Template)

- Reviewing party (basis of independence) / review period
- Target commit hash, build hash, `@noble/post-quantum` version, and transitive
  lock; the `hqc5.wasm` SHA-256, the `vendor/hqc-5` upstream commit, and the Zig
  version
- Scope (the maximum-mainline libraries, the vendored HQC reference with its
  WebAssembly bridge and portability layer, the protocol designs in
  docs/spec/qr-protocol-v3.md and docs/spec/qr-protocol-v2.md including the
  hybrid KEM combiner, the application implementation, and the single-active
  suite / `sym-message` / `symmetric-key` wire contract, including the
  `hkdfSalt` wire-field removal and IV-bound fixed-salt HKDF)
- List of findings, fix commits, and re-verification results
- FIPS 203/205 errata and HQC release check result

**Current status: none of the above is recorded (no independent third-party audit has been performed). release-approved has NOT been reached.**
