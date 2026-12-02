# QR Crypt QR Protocol Specification v3 (Post-Quantum)

This document is the normative specification of the v3 post-quantum wire format:
the `OCM3` message and the `OCI3` public identity. The implementation
(`src/crypto/pq/*`, `src/workers/pq-crypto.worker.ts`, `native/hqc5-wasm/`,
`vendor/hqc-5/`) and the golden fixtures in `tests/pq/*` follow this document.

v3 changes only the post-quantum path. The symmetric `OCA2` / `OCK2` artifacts,
their HKDF-SHA-256 derivation, and the `OCF2` frame wrapper stay v2 and are
specified in [qr-protocol-v2.md](qr-protocol-v2.md). This document restates only
what v3 changes about them.

The v2 post-quantum format is retired, not migrated. `OCM2` / `OCI2`, the OCF2
artifact types `pq-message` / `pq-public-identity`, `ML-DSA-87`, and the suite
`ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM` are rejected at every active
boundary. v2 post-quantum keys and ciphertexts are unrecoverable by design.

## 1. Prefixes and artifact types

| Prefix | `artifactType` in `OCF2` | Version | Contents |
|---|---|---:|---|
| `OCM3:` | `pq-message-v3` | 3 | Hybrid-KEM, SLH-DSA-signed message envelope (§4) |
| `OCI3:` | `pq-public-identity-v3` | 3 | Public identity: composite KEM key and signing key (§8) |
| `OCA2:` | `sym-message` | 2 | Symmetric message envelope (unchanged; v2 §3.1) |
| `OCK2:` | `symmetric-key` | 2 | Symmetric AES-256 key envelope (unchanged; v2 §3.2) |
| `OCF2:` | *(frame)* | 2 | Multi-frame QR transport (unchanged shape; §9) |

- `OCM3` / `OCI3` / `OCA2` / `OCK2` are the single-payload (paste) forms and the
  logical artifact types. QR display always goes through `OCF2`.
- A retired or unknown prefix is `INVALID_QR_PREFIX`. That covers `OCM2`, `OCI2`,
  `OCP2`, `OCS2`, `OCB2`, and the v1 family `OCM1` / `OCK1` / `OCP1` / `OCB1`.
- `guardQrFrameV2` admits only the four artifact types above. A frame carrying
  `pq-message` or `pq-public-identity` fails as `INVALID_QR_PAYLOAD` on the
  first decoded frame, before any assembly.

## 2. Canonical CBOR profile

The profile is unchanged from [qr-protocol-v2.md](qr-protocol-v2.md) §2: maps
with text keys, text strings, byte strings, and non-negative integers only;
definite lengths; preferred integer encoding; bytewise key order; re-encode
equality on decode. The structural caps also stay:

| Cap | Value | Largest v3 user |
|---|---:|---|
| Decoder input | 1–128,000 B | `MAX_ARTIFACT_BYTES_ABSOLUTE` |
| Entries in one map | 8 | `QrFrameV2`; v3 envelopes have 7 |
| Map entries across one value | 13 | `PublicIdentityBundleV3` with `name` (7 + 3 + 3) |
| UTF-8 bytes per map key | 18 | `senderSigningKeyId` |
| UTF-8 bytes per text value | 300 | `name` (at most 100 UTF-16 units) |
| Nesting depth | 8 | — |

The composite KEM key and ciphertext are single byte strings (§3), so v3 adds
no map entry and no longer key.

## 3. Suite, algorithms, and sizes

| Role | Active value |
|---|---|
| `WireSuite` | `ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` |
| `PqKemAlgorithm` | `ML-KEM-1024+HQC-256` (composite KEM) |
| `PqSignatureAlgorithm` | `SLH-DSA-SHA2-256f` |
| `PqProfileId` | `maximum` |
| UI algorithm ids | `A256GCM`, `MLKEM1024_HQC256_SLHDSA256F_A256GCM` |
| `SymSuite` | `HKDF-SHA256+A256GCM` (unchanged) |

`resolveSuite(kem, signature)` derives the suite from the selected keys' actual
algorithms and admits only the pair (`ML-KEM-1024+HQC-256`,
`SLH-DSA-SHA2-256f`). `suiteComponents(suite)` is its inverse. Every other
suite, KEM, signature, or profile identifier is rejected as
`UNSUPPORTED_ALGORITHM` or `INVALID_QR_PAYLOAD`. The only exception is boot's
read-only preference allowlist ([boot-and-reset-v2.md](boot-and-reset-v2.md) §2).

Fixed sizes (`src/crypto/pq/profiles.ts`, bytes):

| Component | Implementation | Public key | Runtime secret key | Ciphertext / signature | Shared secret | Seed |
|---|---|---:|---:|---:|---:|---:|
| ML-KEM-1024 (FIPS 203) | `@noble/post-quantum` 0.7.1 | 1,568 | 3,168 | 1,568 | 32 | 64 |
| HQC-256 (HQC-5, `pqc-hqc/hqc` v5.1.0) | `hqc5.wasm` (§11) | 7,237 | 32 (`seed_kem`) | 14,421 | 32 | 32 |
| Composite `ML-KEM-1024+HQC-256` | Worker | 8,805 | never combined or stored | 15,989 | 64 (the IKM, §5) | 64 + 32, drawn independently |
| SLH-DSA-SHA2-256f (FIPS 205) | `@noble/post-quantum` 0.7.1 | 64 | 128 | 49,856 | — | 96 |

`HQC-256` is this application's name for the HQC-5 parameter set (security
category 5) of the HQC v5.1 specification, reference implementation tag
`v5.1.0` (commit `06567ccbad10580d78dd7863b15d23f41076d57f`). It is not a
finalized NIST FIPS standard. A later standardized HQC that changes any byte is
a new protocol version, not an update to v3.

The composite byte order is normative:

- Composite public key: bytes `[0, 1568)` are the ML-KEM-1024 public key;
  bytes `[1568, 8805)` are the HQC-256 public key.
- Composite ciphertext: bytes `[0, 1568)` are the ML-KEM-1024 ciphertext;
  bytes `[1568, 15989)` are the HQC-256 ciphertext.

Splitting returns owned copies. Any other composite length is
`INVALID_QR_PAYLOAD`. Runtime secret keys are expanded from seeds and never
reach the wire or persistent storage (§7).

## 4. Message envelope (`OCM3`)

```typescript
PqMessageEnvelopeV3 = {
  version: 3
  type: "pq-message-v3"
  suite: WireSuite               // the single active suite of §3
  recipientKemKeyId: string      // base64url, 22 characters (16 raw bytes)
  kemCiphertext: bytes(15989)    // ML-KEM-1024 ciphertext || HQC-256 ciphertext
  iv: bytes(12)                  // CSPRNG
  ciphertext: bytes(>= 16)       // AES-256-GCM output with the 128-bit tag at the end
}
```

Canonical key order: `iv`, `type`, `suite`, `version`, `ciphertext`,
`kemCiphertext`, `recipientKemKeyId`.

The envelope is readable without decryption. Message kind, suite, the stable
recipient KEM key identifier, IV, both KEM ciphertexts, and the ciphertext
length are visible. The sender identifier and creation time are inside the
encrypted signed body (§6). A `kemCiphertext` of any length other than 15,989
bytes is rejected before cryptographic processing. Validation also rejects a
`ciphertext` longer than the configured plaintext ceiling allows (§10).

AAD (GCM `additionalData`; not on the wire; both sides reconstruct it):

```typescript
PqAadV3 = {
  version: 3
  type: "pq-message-v3"
  suite: WireSuite
  recipientKemKeyId: string
  kemCiphertextSha256: bytes(32)  // SHA-256 of the received 15,989-byte kemCiphertext
}
```

Canonical AAD key order: `type`, `suite`, `version`, `recipientKemKeyId`,
`kemCiphertextSha256`.

## 5. Hybrid KEM and key derivation

```text
salt = UTF8("QR-CRYPT-HKDF-SALT-V3")              // 21 bytes; fixed, not on the wire

kemTranscriptHash = SHA-512(
  UTF8("QR-CRYPT-KEM-TRANSCRIPT-V3") || 0x00 ||
  UTF8(wireSuite) || 0x00 ||
  mlKemPublicKey(1568) || hqcPublicKey(7237) ||
  mlKemCiphertext(1568) || hqcCiphertext(14421)
)                                                  // 64 bytes

ikm  = mlKemSharedSecret(32) || hqcSharedSecret(32) // 64 bytes

info = UTF8("QR-CRYPT-MESSAGE-V3") || 0x00 || UTF8(wireSuite) || 0x00
       || kemKeyIdRaw(16) || iv(12) || kemTranscriptHash(64) || 0x03

key  = HKDF-SHA-512(ikm, salt, info) → AES-256-GCM (non-extractable)
```

`kemKeyIdRaw` is the 16 raw bytes under the 22-character `recipientKemKeyId`.
The trailing `0x03` is the protocol version. `info` is 171 bytes for the active
suite.

Encryption, in the PQ Worker:

1. Split the recipient's 8,805-byte composite public key (§3).
2. Encapsulate to ML-KEM-1024. Noble draws its 32-byte message `m`.
3. Encapsulate to HQC-256 with 48 bytes from the CSPRNG. The HQC-5 v5.1.0
   reference consumes them as `m` (32 bytes) then `salt` (16 bytes).
4. Draw a fresh 12-byte IV, then compute the transcript, `info`, and `ikm`.
5. Derive the key and seal the canonical `SignedMessageV3` (§6) under `PqAadV3`.
6. Zeroize both shared secrets, `ikm`, the transcript, and `info`, success or
   failure.

The design intent of this combiner:

- **Either KEM suffices.** Under standard PRF assumptions for HMAC-SHA-512, the
  derived key stays indistinguishable from random while either component shared
  secret remains unpredictable, even if the other component is broken. No
  security proof for this exact composition is claimed here.
- **Transcript binding.** The transcript binds the suite, both component
  public keys, and both component ciphertexts into `info`. A ciphertext or
  public-key change in either half changes the key, and `PqAadV3` binds the
  received `kemCiphertext` again through its hash.
- **No short-circuit.** Decapsulation runs both KEMs unconditionally. Each
  implicitly rejects a tampered ciphertext with a pseudorandom shared secret,
  so only AES-GCM authentication decides.

Decryption order (frozen):

1. Decode and validate the envelope: active suite, field lengths, ciphertext
   bounds.
2. Cross-bind the recipient identity: composite KEM algorithm, `kem.keyId`
   equal to `recipientKemKeyId`, and an 8,805-byte stored public key.
3. Decrypt both component seeds from the Vault under their own AAD (§7).
   Regenerate both component public keys and require exact equality with the
   two slices of the stored composite key before either decapsulation.
4. Run both decapsulations.
5. Compute the transcript and `info`, derive the key, and decrypt with
   `PqAadV3`. A GCM authentication failure is `DECRYPTION_FAILED`.
6. Decode `SignedMessageV3`. Require `body.recipientKemKeyId` to equal the
   envelope's and `signature.algorithm` to be `SLH-DSA-SHA2-256f`; otherwise
   `DECRYPTION_FAILED`.
7. Resolve the signing key by `body.senderSigningKeyId`. An unknown or revoked
   key yields `signed-key-unknown`; the plaintext is not shown.
8. Verify the SLH-DSA signature under the §6 context built from the recipient
   identity's own stored composite KEM public key. Failure is
   `SIGNATURE_INVALID` and the body is withheld. Only verified plaintext,
   `messageId`, and `createdAt` reach the UI.
9. Zeroize seeds, runtime secret keys, shared secrets, `ikm`, the transcript,
   `info`, and intermediate plaintext buffers in `finally`.

## 6. Inner signed message (Sign-then-Encrypt)

Every v3 message is signed. The AES-GCM plaintext is the canonical CBOR of:

```typescript
SignedMessageV3 = {
  body: {
    version: 3
    messageId: bytes(16)            // CSPRNG
    createdAt: uint                 // device-reported time (not trusted time)
    recipientKemKeyId: string
    senderSigningKeyId: string
    plaintext: bytes(0..MAX_PQ_PLAINTEXT_BYTES)
  },
  signature: {
    algorithm: "SLH-DSA-SHA2-256f"
    value: bytes(49856)
  }
}
```

Canonical key order: the root is `body`, `signature`; `body` is `version`,
`createdAt`, `messageId`, `plaintext`, `recipientKemKeyId`,
`senderSigningKeyId`; `signature` is `value`, `algorithm`.

- The signing target is the canonical CBOR of the bare `body` map.
- The SLH-DSA context binds the recipient's composite KEM public key (§3), not
  only its key ID:

  ```text
  context = UTF8("QR-CRYPT-MESSAGE-V3") || 0x00
            || SHA-256(recipientKemPublicKey(8805))   // 52 bytes; FIPS 205 allows 255
  ```

  The sender uses the public key it seals to. The receiver uses its own stored
  composite key, which decryption step 3 (§5) proved regenerates from both
  seeds. The context adds no wire bytes.
- Why the key and not only `recipientKemKeyId`: a key ID is a 16-byte label
  that any `OCI3` bundle can assert. Signed over the label alone, a recipient
  could re-seal the unchanged `SignedMessageV3` to another recipient whose
  `kem.keyId` its own bundle copied, and the sender's signature would still
  verify there (sign-then-encrypt surreptitious forwarding). With the key in
  the context, the signature verifies only for the key the sender sealed to;
  anywhere else it is `SIGNATURE_INVALID`.
- Signing uses Noble's default hedged mode: each signature draws 32 bytes of
  fresh CSPRNG randomness. Two signatures over the same body differ.
- `messageId` is not a wire-level replay-prevention mechanism. The receiving
  window keeps a session-memory receipt keyed by the authenticated message ID
  (`src/features/receipt-cache.ts`); that check is session-scoped and changes
  no wire field.
- The canonical inner message is `50,059 + h(p) + p` bytes, where `p` is the
  plaintext length and `h(p)` is its byte-string header length (1, 2, 3, or 5
  bytes).

## 7. Vault, seeds, and fingerprints

Each identity draws three seeds from three separate CSPRNG calls; no seed is
shared between algorithms:

| Role | Algorithm | Seed | Content |
|---|---|---:|---|
| `ml-kem-seed` | `ML-KEM-1024` | 64 B | FIPS 203 `d || z` |
| `hqc-seed` | `HQC-256` | 32 B | HQC-5 v5.1.0 `seed_kem`, which is also the 32-byte decapsulation key |
| `slh-dsa-seed` | `SLH-DSA-SHA2-256f` | 96 B | FIPS 205 `SK.seed || SK.prf || PK.seed` |

Only seeds are stored, each sealed with AES-256-GCM under the non-extractable
Vault key (`EncryptedSecret = { iv(12B), ciphertext }`; 80, 48, and 112
ciphertext bytes respectively). The KEM record holds `encryptedMlKemSeed` and
`encryptedHqcSeed`; the signing record holds `encryptedSeed`. Identity creation
seals all three with `Promise.allSettled`, so no seed is zeroized while a seal
is still in flight. Each seal uses its own AAD (`buildVaultAadV3`):

```typescript
{
  version: 3
  type: "qr-crypt-vault-aad"
  identityId: string
  role: "ml-kem-seed" | "hqc-seed" | "slh-dsa-seed"
  algorithm: "ML-KEM-1024" | "HQC-256" | "SLH-DSA-SHA2-256f"  // fixed by role
  keyId: string               // kem.keyId for both KEM seeds; signing.keyId for slh-dsa-seed
  publicKeySha256: bytes(32)  // SHA-256 of that component's exact public key (1,568 / 7,237 / 64 B)
}
```

Canonical key order: `role`, `type`, `keyId`, `version`, `algorithm`,
`identityId`, `publicKeySha256`. A role paired with another role's algorithm
fails closed. After a seed decrypts, its public key is regenerated and must
match the stored public key exactly before the seed is used for signing or
decapsulation (fail-closed against record substitution).

Fingerprints are the SHA-256 of:

```text
kem      = UTF8("QR-CRYPT-FP-KEM-V3") || 0x00 || UTF8("ML-KEM-1024+HQC-256") || 0x00 || publicKey(8805)
signing  = UTF8("QR-CRYPT-FP-SIG-V3") || 0x00 || UTF8("SLH-DSA-SHA2-256f")   || 0x00 || publicKey(64)
identity = UTF8("QR-CRYPT-FP-ID-V3")  || 0x00
           || canonicalCbor({ version: 3, type, identityId, kem, signing, createdAt })
```

The identity fingerprint excludes the unauthenticated, mutable `name`. It is
the authoritative person-binding comparison: all 64 lowercase hexadecimal
digits, grouped in fours, compared with the intended person through an
independent channel at import and at saved-bundle confirmation. The KEM and
signing fingerprints are supplementary. The UI acknowledgement records a
decision, not proof that the comparison happened
([threat model](../security/threat-model.md) T6).

### 7.1 IndexedDB schema

`DB_VERSION` is 5. Opening an older database deletes all five object stores
(`keys`, `preferences`, `appMetadata`, `pqIdentities`, `pqPublicBundles`) and
recreates them with the same names and unique indexes. Symmetric keys, stored
preferences including `wipeOnOnline: false`, and the deployment verdict from a
v4 database do not survive. No v2 post-quantum row can reach v3 code. This
matches the no-upgrade policy: a protected installation is sanitized and
installed fresh. The boot read exception for retired preference values guards
same-version rows only ([boot-and-reset-v2.md](boot-and-reset-v2.md) §2).

## 8. Public identity (`OCI3`)

```typescript
PublicIdentityBundleV3 = {
  version: 3
  type: "pq-public-identity-v3"
  identityId: string
  name?: string                 // 1–100 UTF-16 units; unauthenticated
  kem: {
    algorithm: "ML-KEM-1024+HQC-256"
    keyId: string
    publicKey: bytes(8805)      // ML-KEM-1024 public key || HQC-256 public key
  }
  signing: {
    algorithm: "SLH-DSA-SHA2-256f"
    keyId: string
    publicKey: bytes(64)
  }
  createdAt: uint
}
```

Canonical key order: the root is `kem`, `name`, `type`, `signing`, `version`,
`createdAt`, `identityId`; `kem` and `signing` are `keyId`, `algorithm`,
`publicKey`. `identityId` and each `keyId` are 22 base64url characters.
Only the active pair of §3 is accepted, and public-key lengths must match it
exactly. A lone `ML-KEM-1024` key, a short composite key, or an `ML-DSA-87`
signing key is `INVALID_QR_PAYLOAD`. One composite `kem.keyId` keeps the
existing unique indexes on `kem.keyId` and `signing.keyId`, which refuse
key-ID shadowing (T22).

`OCI3` has no AEAD. Its authenticity rests on the fingerprint comparison of §7.

## 9. Multi-frame transport (`OCF2`)

The frame shape, splitting, display preferences, per-artifact density clamp,
assembly invariants, timeout, and export rules are unchanged; see
[qr-protocol-v2.md](qr-protocol-v2.md) §6. The ceilings are unchanged:
128 frames, 1,000-byte chunks, a 128,000-byte artifact, and 1,663 characters
per frame string (QR version 40, EC level Q).

v3 changes only the `artifactType` allowlist (§1) and the measured worst
case. The longest v3 type name, `pq-public-identity-v3` (21 bytes), gives the
longest frame. At the 1,000-byte chunk ceiling with worst-case metadata
(frame 128 of 128, total 128,000 bytes), the frame is **1,143 CBOR bytes and
1,529 characters**, within the 1,663-character EC-Q capacity. A raw
1,100-byte chunk produces exactly 1,663 characters. It still fits EC-Q, but
the unchanged 1,000-byte chunk ceiling rejects it as `INVALID_QR_PAYLOAD`.

Frames carry no artifact digest. `pq-message-v3` authenticity comes from the
inner AEAD tag and signature; `pq-public-identity-v3` authenticity rests on the
fingerprint comparison.

## 10. Sizes, frames, and the plaintext ceiling

`VITE_MAX_PLAINTEXT_BYTES` defaults to 60,000 and admits no larger value
(`src/schemas/env-schema.ts`; `.env.prod` and `.env.example` set 60000). The
signed artifact size for a plaintext of `p` bytes is:

```text
outerCiphertext = 50,059 + h(p) + p + 16
artifact        = 66,243 + h(p) + p + h(outerCiphertext)
```

`h(n)` is the canonical byte-string header length of `n` bytes: 1 below 24, 2
below 256, 3 below 65,536, otherwise 5. `parseAppEnv` rejects a configuration
whose maximum signed artifact does not fit `VITE_QR_MAX_FRAMES` frames at the
1,000-byte maximum density.

Measured canonical CBOR sizes and frame counts
(`tests/pq/maximum-artifact-size.golden.test.ts`):

| Artifact | Bytes | Frames at 100 / 200 / 300 / 400 / 500 B | Frames at 600 / 700 / 800 / 900 / 1,000 B |
|---|---:|---|---|
| `OCM3`, empty plaintext | 66,247 | 663 / 332 / 221 / 166 / 133 | 111 / 95 / 83 / 74 / 67 |
| `OCM3`, 60,000-byte plaintext | 126,251 | 1,263 / 632 / 421 / 316 / 253 | 211 / 181 / 158 / 141 / 127 |
| `OCI3`, `name = "テスト"` | 9,129 | 92 / 46 / 31 / 23 / 19 | 16 / 14 / 12 / 11 / 10 |

Counts above 128 cannot be generated. The per-artifact clamp raises density
instead (v2 §6): with the compatible 100-byte preference, an empty `OCM3`
displays at 600 bytes (111 frames × 2,000 ms = 222 seconds of configured
dwell), and a 60,000-byte `OCM3` at 1,000 bytes (127 frames, 254 seconds). An
`OCI3` fits 128 frames at 100 bytes and is not raised. The transfer timeout
floor budgets all 128 frames at 2,000 ms (256 seconds) and rounds up to 5
minutes.

The largest plaintext whose artifact fits 128,000 bytes is 61,749 bytes; one
more byte produces 128,001 bytes. The 60,000-byte ceiling leaves that margin
unused on purpose.

## 11. HQC-256 implementation conformance

HQC-256 runs as `src/crypto/pq/wasm/hqc5.wasm`, compiled from the unmodified
reference sources in `vendor/hqc-5/` plus the portability layer in
`native/hqc5-wasm/`. Provenance, build reproducibility, and residual risk are
recorded in [security-review.md](../security/security-review.md) §1. The
protocol depends on these properties:

- **Byte compatibility.** Key generation from a 32-byte `seed_kem`,
  encapsulation from 48 bytes `m || salt`, and decapsulation reproduce the
  upstream v5.1.0 known-answer data: all 100 vectors of
  `kats/ref/hqc-5/PQCkemKAT_32.rsp` and `kats/ref/hqc-5/intermediates_values`
  (`tests/pq-vectors/hqc5-v51-kat.test.ts`). ML-KEM-1024 and SLH-DSA-SHA2-256f
  are checked against FIPS 203 / FIPS 205 ACVP vectors
  (`tests/pq-vectors/acvp-kat.test.ts`). Expected values come from upstream
  data only.
- **Isolation.** Both `@noble/post-quantum` and `hqc5.wasm` run only inside the
  PQ Worker (and Node tests). The browser main thread and the relay bundle
  never load them.
- **Fail-closed start.** On first use, the Worker fetches `hqc5.wasm` from its
  own origin (served from the service-worker precache when offline), compiles
  it, and requires zero imports, the expected exports, a fixed non-growable
  2 MiB memory, and the 1 MiB stack below every buffer. It then runs a startup
  known-answer test from `kats/ref/hqc-5/intermediates_values`: deterministic
  key generation (`SHA-256(ek)` and `dk = seed_kem`), deterministic
  encapsulation (`SHA-256(ct)` and the exact shared secret), decapsulation, and
  a one-bit-flipped ciphertext that must not decapsulate to the same secret.
  Any failure latches `WORKER_UNAVAILABLE` for the Worker's lifetime. There is
  no retry and no main-thread fallback.
- **Wipe after every call.** The bridge zeroizes its static buffers and the
  Worker zero-fills the module's stack after every key generation,
  encapsulation, and decapsulation, failing calls included. This restores the
  post-instantiation linear-memory bytes. It cannot erase copies made by the
  WebAssembly engine, the JIT, or the garbage collector.

WebAssembly is therefore required for v3 post-quantum use. Without it, the
application keeps the symmetric mode and disables every post-quantum entry
point (§12, [deviations](../develop/deviations.md)).

## 12. Error mapping (v3 post-quantum)

| Situation | Code |
|---|---|
| Unknown or retired prefix (`OCM2`, `OCI2`, `OCP2`, `OCS2`, `OCB2`, v1 family) | `INVALID_QR_PREFIX` |
| Non-canonical or malformed v3 structure, wrong composite length, or an OCF2 frame with `pq-message` / `pq-public-identity` or another unknown type | `INVALID_QR_PAYLOAD` |
| Retired suite, KEM, signature, or profile at a suite/profile boundary (`ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM`, `ML-DSA-87`, a lone `ML-KEM-1024`, 768/65, `balanced`, unsigned suites) | `UNSUPPORTED_ALGORITHM`, or `INVALID_QR_PAYLOAD` inside a decoded structure |
| Recipient mismatch, Vault/public-key regeneration mismatch, GCM failure, or inner cross-binding failure | `DECRYPTION_FAILED` |
| Signature verification failure (body withheld) | `SIGNATURE_INVALID` |
| Sender signing key not imported (import flow offered) | `SIGNING_KEY_NOT_FOUND` |
| Frame from another `transferId`, or frame inconsistency | `FRAME_MISMATCH` |
| Generation capacity exceeded (as v2 §9) | `QR_TOO_LARGE` |
| Worker, `hqc5.wasm` load/validation, or startup known-answer test failure; WebAssembly unavailable | `WORKER_UNAVAILABLE` |

`sanitizedCode()` in the Worker keeps `WORKER_UNAVAILABLE` and
`UNSUPPORTED_ALGORITHM` distinct. Every other internal failure collapses to
the operation's public code: `ENCRYPTION_FAILED` for identity creation and
encryption, `DECRYPTION_FAILED` for opening, and `SIGNATURE_INVALID` for
verification. Error text never interpolates input bytes or internal messages.

## 13. Online optical relay

The relay contract of [qr-protocol-v2.md](qr-protocol-v2.md) §10 applies with
one change: the accepted set is canonical `OCF2:` frames whose outer header
declares `artifactType ∈ {"pq-message-v3", "sym-message"}`, never both in one
transfer. A completed `pq-message-v3` set must pass
`validatePqEnvelopeV3(decodePqEnvelopeV3(bytes))` before copy or playback. A
retired `pq-message` frame fails on the first frame. The relay still performs no
AEAD, signature verification, or decryption, and its bundle contains neither
`@noble/post-quantum` nor `hqc5.wasm`. Residuals: [threat model](../security/threat-model.md)
T19 / T21.

## 14. Golden fixtures (frozen hex)

Shared fixture: `KEY_ID = "AAECAwQFBgcICQoLDA0ODw"` (raw bytes
`000102030405060708090a0b0c0d0e0f`), `createdAt = 1700000000000` (uint64
`1b0000018bcfe56800`). These values change only with a documented protocol
revision. The symmetric fixtures stay in [qr-protocol-v2.md](qr-protocol-v2.md) §8.1.

### 14.1 Byte conventions (`tests/pq/wire-bytes.golden.test.ts`)

- HKDF salt (21 B): `51522d43525950542d484b44462d53414c542d5633`
- SLH-DSA context for the composite KEM public key `0x0a×8805` (52 B), as
  concatenated segments:
  - `51522d43525950542d4d4553534147452d5633` `00`
  - `49013fcf4bf4cddedc3f2b90bbf6a64f3fde29918e2d3ce8b4420c889a0dba5c`
    (SHA-256 of the key)
- KEM transcript, with ML-KEM public key `0x01×1568`, HQC public key
  `0x02×7237`, ML-KEM ciphertext `0x03×1568`, HQC ciphertext `0x04×14421`
  (64 B):
  `5e3af0cf30e061bac1801f338979c03cde3fae5e60a15b598d06c844f5dd3d8c4336b70347fb352dc67a75d1b0e8ad695888a4dcccd679c1fed3507de308feda`
- HKDF info, with `iv = 0x55×12` and transcript `0x77×64` (171 B), as
  concatenated segments:
  - `51522d43525950542d4d4553534147452d5633` `00`
  - `4d4c2d4b454d2d313032342b4851432d3235362b534c482d4453412d534841322d323536662b484b44462d5348413531322b4132353647434d` `00`
  - `000102030405060708090a0b0c0d0e0f`
  - `55` × 12, then `77` × 64, then `03`
- Vault AAD with `publicKeySha256 = 0x11×32` and `identityId = keyId = KEY_ID`:
  - `ml-kem-seed` (186 B):
    `a764726f6c656b6d6c2d6b656d2d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d6b4d4c2d4b454d2d313032346a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111`
  - `hqc-seed` (179 B):
    `a764726f6c65686871632d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d674851432d3235366a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111`
  - `slh-dsa-seed` (193 B):
    `a764726f6c656c736c682d6473612d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d71534c482d4453412d534841322d323536666a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111`
- KEM fingerprint of `0x0a×8805`:
  `dc112aa7e61bca513833f1b9b1f3402094f042b2f75c8c2ed4b428cc119bc184`
- Signing fingerprint of `0x0b×64`:
  `effb6017aab3ae1650bd4bed65bb2614c6a757929e1bf65b177fb6f38e923a1c`
- Identity fingerprint of the §14.2 bundle (with, renamed, or without `name`):
  `2bc6fdf74ecb38752c04206e2c407543318b768e6f62f92d3b7d6a98ec653b4d`

### 14.2 Canonical CBOR (`tests/pq/canonical-cbor.golden.test.ts`)

- `PqAadV3` with `kemCiphertextSha256 = 0x22×32` (189 B):
  `a564747970656d70712d6d6573736167652d763365737569746578394d4c2d4b454d2d313032342b4851432d3235362b534c482d4453412d534841322d323536662b484b44462d5348413531322b4132353647434d6776657273696f6e0371726563697069656e744b656d4b657949647641414543417751464267634943516f4c4441304f4477736b656d4369706865727465787453686132353658202222222222222222222222222222222222222222222222222222222222222222`
- Envelope with `kemCiphertext = 0x33×15989`, `iv = 0x55×12`,
  `ciphertext = 0x66×20`: 16,189 B, SHA-256
  `b2470cf8e78bb87e0381c5ca044965e0c4ec63cb58b25570df78e69ddaa3142c`; first
  48 bytes
  `a76269764c55555555555555555555555564747970656d70712d6d6573736167652d763365737569746578394d4c2d4b`
- `QrFrameV2` carrying `pq-message-v3` (`transferId = 0x01×16`, frame 1 of 2,
  total 8, chunk `aabbccdd`; 131 B):
  `a864747970656871722d6672616d65656368756e6b44aabbccdd6776657273696f6e026a6672616d65436f756e74026a6672616d65496e646578006a7472616e73666572496450010101010101010101010101010101016c6172746966616374547970656d70712d6d6573736167652d76336f746f74616c427974654c656e67746808`
- Signing target (`messageId = 0x07×16`, plaintext `74657374`,
  both key IDs `KEY_ID`; 154 B):
  `a66776657273696f6e03696372656174656441741b0000018bcfe56800696d6573736167654964500707070707070707070707070707070769706c61696e74657874447465737471726563697069656e744b656d4b657949647641414543417751464267634943516f4c4441304f44777273656e6465725369676e696e674b657949647641414543417751464267634943516f4c4441304f4477`
- `PublicIdentityBundleV3` with `name = "テスト"`, KEM public key `0x0a×8805`,
  signing public key `0x0b×64`: 9,129 B, SHA-256
  `5129850b16194ca7c5dffc774921c27190fa57b8a59649d623fe806255513370`
- A `SignedMessageV3` with a 4-byte plaintext and a 49,856-byte signature is
  50,064 B.

### 14.3 Signed composition (`tests/pq/composition-golden.test.ts`)

A deterministic identity (fixed identifiers, seeds, Vault key, and Vault IVs)
seals `"fixed composition plaintext"` with `messageId = 0x55×16` and
`createdAt = 1700000000123`. The four CSPRNG draws are fixed in order: SLH-DSA
`opt_rand = 0xa1×32`, ML-KEM `m = 0xa2×32`, HQC `m || salt = 0xa3×48`, and
`iv = 0xa4×12`.

- `kemCiphertext` (15,989 B) SHA-256:
  `80daa61372c515a75b2d9d729978ecd3b740e1a3f28978ccf8fa1a10838ebdf5`
- Encoded envelope (66,275 B) SHA-256:
  `e2932ded541492323c9e96a9870c0e63884552ac0374f0d0cb858d0cddad6be1`
- SLH-DSA-SHA2-256f signature (49,856 B) SHA-256, under the §6 context for the
  fixture's own composite KEM public key:
  `13f8a755e20b429d5091532d35f21ed64b0988d2617cd605aac40e6918996ef2`

The test itself cross-checks these values; no external script is part of this
specification. Its `messageKey()` re-derives the message key from this
document's description alone (component providers, transcript, HKDF `info`,
`PqAadV3`; never `hybrid-kem.ts`) and opens the pinned envelope, and an
HKDF-SHA-256 derivation fails to open it. The pinned signature verifies under a
context rebuilt from §6 and fails under `UTF8("QR-CRYPT-MESSAGE-V3")` alone.
