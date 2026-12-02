// Sole owner of shared domain types.
// This module is dependency-free; adding imports is prohibited because UI-test module
// mocks would become cyclic. Suite derivation (resolveSuite/suiteComponents) lives in
// crypto/pq/suites.ts, and it is the only conversion the active protocol needs: the one
// symmetric identifier is spelled the same in the UI and on the wire, so no UI-to-wire
// mapper exists to route through.

// ---------------------------------------------------------------------------
// Algorithm IDs and suites (symmetric and post-quantum).
// ---------------------------------------------------------------------------

export type UiAlgorithm = "A256GCM" | "MLKEM1024_HQC256_SLHDSA256F_A256GCM"

export const SYM_SUITE = "HKDF-SHA256+A256GCM" as const
export type SymSuite = typeof SYM_SUITE

export type QrEcLevel = "L" | "M" | "Q" | "H"

export type SymmetricKeyStatus = "active" | "rotated"

export interface StoredKeyRecord {
  id: string
  name: string
  kind: "symmetric"
  algorithm: "A256GCM"
  fingerprint: string
  createdAt: number
  lastUsedAt?: number
  useCount: number
  status: SymmetricKeyStatus
  rotatedFromId?: string | undefined
  rotatedAt?: number | undefined
  symmetricKey: CryptoKey
}

// ---------------------------------------------------------------------------
// v3 post-quantum algorithms and suites. The composite KEM is ML-KEM-1024 and
// HQC-256 (HQC-5 v5.1.0) concatenated in that fixed order on the wire.
// ---------------------------------------------------------------------------

// Component algorithms exist only inside the composite KEM: providers and Vault AAD
// name them, the wire never does.
export const ML_KEM_COMPONENT_ALGORITHM = "ML-KEM-1024" as const
export const HQC_COMPONENT_ALGORITHM = "HQC-256" as const

export const PQ_KEM_ALGORITHMS = ["ML-KEM-1024+HQC-256"] as const
export type PqKemAlgorithm = (typeof PQ_KEM_ALGORITHMS)[number]

export const PQ_SIGNATURE_ALGORITHMS = ["SLH-DSA-SHA2-256f"] as const
export type PqSignatureAlgorithm = (typeof PQ_SIGNATURE_ALGORITHMS)[number]

export type VaultComponentAlgorithm =
  | typeof ML_KEM_COMPONENT_ALGORITHM
  | typeof HQC_COMPONENT_ALGORITHM
  | PqSignatureAlgorithm

export const PQ_PROFILE_IDS = ["maximum"] as const
export type PqProfileId = (typeof PQ_PROFILE_IDS)[number]

export const WIRE_SUITES = [
  "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
] as const
export type WireSuite = (typeof WIRE_SUITES)[number]

// ---------------------------------------------------------------------------
// v3 Vault: one independent seed per component algorithm.
// ---------------------------------------------------------------------------

export interface EncryptedSecret {
  iv: Uint8Array
  ciphertext: Uint8Array
}

export type VaultSecretRole = "ml-kem-seed" | "hqc-seed" | "slh-dsa-seed"

// ---------------------------------------------------------------------------
// v3 post-quantum identities.
// ---------------------------------------------------------------------------

// active: may encrypt and sign / rotated: decryption and verification only (old generation) /
// revoked: disabled on this device (decryption only; revocation is not propagated externally)
export type PqKeyStatus = "active" | "rotated" | "revoked"

export interface PqKemKeyMaterial {
  algorithm: PqKemAlgorithm
  keyId: string // 22-character base64url encoding of 16 random bytes (KEY_ID_PATTERN).
  publicKey: Uint8Array // ML-KEM-1024 public key || HQC-256 public key.
  // Vault encryptions (AAD = buildVaultAadV3) of seeds from independent CSPRNG calls.
  encryptedMlKemSeed: EncryptedSecret
  encryptedHqcSeed: EncryptedSecret
  fingerprint: string // sha256 hex from pqKeyFingerprint("kem", ...).
}

export interface PqSigningKeyMaterial {
  algorithm: PqSignatureAlgorithm
  keyId: string
  publicKey: Uint8Array
  encryptedSeed: EncryptedSecret // SK.seed || SK.prf || PK.seed, independent of the KEM seeds.
  fingerprint: string
}

// Record in the pqIdentities store (keyPath: id).
// Rotation occurs per identity: create the new generation with a new id and new keyId,
// and retain the previous-generation row with status="rotated" for decryption/verification only.
export interface PostQuantumIdentity {
  id: string
  name: string
  profile: PqProfileId
  kem: PqKemKeyMaterial
  signing: PqSigningKeyMaterial
  identityFingerprint: string // Fingerprint of the public tuple excluding name.
  status: PqKeyStatus
  rotatedFromId?: string // ID of the previous-generation identity (lineage).
  rotatedAt?: number
  revokedAt?: number
  createdAt: number
  lastUsedAt?: number
}

// ---------------------------------------------------------------------------
// v3 public-key bundles and imported records.
// ---------------------------------------------------------------------------

export interface PublicIdentityBundleV3 {
  version: 3
  type: "pq-public-identity-v3"
  identityId: string
  name?: string
  kem: {
    algorithm: PqKemAlgorithm
    keyId: string
    publicKey: Uint8Array
  }
  signing: {
    algorithm: PqSignatureAlgorithm
    keyId: string
    publicKey: Uint8Array
  }
  createdAt: number
}

export type PqTrustLevel = "unverified" | "fingerprint-confirmed"

// Record in the pqPublicBundles store (keyPath: recordId).
// identityId is sender-asserted, so it is not unique.
export interface PqPublicBundleRecord {
  recordId: string
  identityId: string
  name?: string // Unauthenticated display name from the bundle; never use alone as trusted UI.
  kem: {
    algorithm: PqKemAlgorithm
    keyId: string
    publicKey: Uint8Array
    fingerprint: string
  }
  signing: {
    algorithm: PqSignatureAlgorithm
    keyId: string
    publicKey: Uint8Array
    fingerprint: string
  }
  identityFingerprint: string
  trust: PqTrustLevel
  trustConfirmedAt?: number
  revokedAt?: number // Local disablement; not propagated externally.
  bundleCreatedAt: number // Wire createdAt: device-asserted time, not trusted time.
  importedAt: number
  lastUsedAt?: number
}

// ---------------------------------------------------------------------------
// v3 signed inner message (the AES-GCM plaintext). The signing target is the
// canonical CBOR of the body alone.
// ---------------------------------------------------------------------------

export interface SignedMessageBodyV3 {
  version: 3
  messageId: Uint8Array // Fixed 16B from the CSPRNG; not replay prevention.
  createdAt: number // Device-asserted time, not trusted time.
  recipientKemKeyId: string
  senderSigningKeyId: string
  plaintext: Uint8Array
}

export interface SignedMessageV3 {
  body: SignedMessageBodyV3
  signature: {
    algorithm: PqSignatureAlgorithm
    value: Uint8Array
  }
}

// ---------------------------------------------------------------------------
// v3 PQ outer envelope and AAD; symmetric v2 envelopes are unchanged.
// ---------------------------------------------------------------------------

export interface PqMessageEnvelopeV3 {
  version: 3
  type: "pq-message-v3"
  suite: WireSuite
  recipientKemKeyId: string
  kemCiphertext: Uint8Array // ML-KEM-1024 ciphertext || HQC-256 ciphertext.
  iv: Uint8Array // 12B CSPRNG
  ciphertext: Uint8Array
}

export interface PqAadV3 {
  version: 3
  type: "pq-message-v3"
  suite: WireSuite
  recipientKemKeyId: string
  kemCiphertextSha256: Uint8Array // Receiver recomputes it; GCM authentication binds the ciphertext.
}

export interface SymMessageEnvelopeV2 {
  version: 2
  type: "sym-message"
  suite: SymSuite
  keyId: string
  createdAt: number
  iv: Uint8Array
  ciphertext: Uint8Array
}

export interface SymAadV2 {
  version: 2
  type: "sym-message"
  suite: SymSuite
  keyId: string
  createdAt: number
}

export interface SymmetricKeyEnvelopeV2 {
  version: 2
  type: "symmetric-key"
  algorithm: "A256GCM"
  keyId: string
  createdAt: number
  key: Uint8Array
}

// ---------------------------------------------------------------------------
// PQ decryption result. signed-key-unknown has no plaintext property;
// the type prevents constructing one. senderSigningKeyId supports the signing-key import path.
// Both receipt values are authenticated as part of the inner message body. createdAt is
// device-asserted metadata, not trusted time.
// ---------------------------------------------------------------------------

export type PqDecryptResult =
  | {
      kind: "signed-valid"
      plaintext: Uint8Array
      messageId: Uint8Array
      createdAt: number
      senderSigningKeyId: string
    }
  | { kind: "signed-key-unknown"; senderSigningKeyId: string }

// ---------------------------------------------------------------------------
// Multipart QR frames (OCF2, frame shape unchanged since v2; see
// docs/spec/qr-protocol-v2.md §6). The artifact types are an allowlist: retired
// v2 PQ types are rejected on the first frame.
// ---------------------------------------------------------------------------

// Every active envelope type can be transported in frames; message types are not storable.
export const ARTIFACT_TYPES = [
  "pq-message-v3",
  "sym-message",
  "symmetric-key",
  "pq-public-identity-v3",
] as const
export type ArtifactType = (typeof ARTIFACT_TYPES)[number]
export type StorableArtifactKind = Exclude<ArtifactType, "pq-message-v3" | "sym-message">

// Symmetric artifacts are single-frame by owner decision (docs/develop/deviations.md).
// Enforced in guardQrFrameV2 so every OCF2 frame decode path inherits it; see
// docs/spec/qr-protocol-v2.md §3.1.
export const SINGLE_FRAME_ARTIFACT_TYPES: ReadonlySet<ArtifactType> = new Set([
  "sym-message",
  "symmetric-key",
])

export interface QrFrameV2 {
  version: 2
  type: "qr-frame"
  transferId: Uint8Array // 16 random bytes.
  artifactType: ArtifactType
  frameIndex: number // Zero-based (0..frameCount-1).
  frameCount: number // 1..PROTOCOL_MAX_FRAMES(128)
  totalByteLength: number // Total raw artifact-CBOR byte length.
  chunk: Uint8Array // Slice of raw artifact-CBOR bytes; double base64url is prohibited (§D1).
}

// ---------------------------------------------------------------------------
// Preferences. Theme is owned by localStorage "oc-theme", outside the database.
// ---------------------------------------------------------------------------

export const DEFAULT_GENERATED_DISPLAY_PAIR = {
  frameBytes: 1_000,
  frameIntervalMs: 200,
} as const

export const COMPATIBLE_GENERATED_DISPLAY_PAIR = {
  frameBytes: 100,
  frameIntervalMs: 2_000,
} as const

export type GeneratedDisplayPair =
  | typeof DEFAULT_GENERATED_DISPLAY_PAIR
  | typeof COMPATIBLE_GENERATED_DISPLAY_PAIR

export interface Preferences {
  defaultAlgorithm: UiAlgorithm
  autoClearPlaintextAfterEncrypt: boolean
  backgroundClearEnabled: boolean
  frameBytes: number // Generated 100–1000 in 100B steps; stored as one exact display pair.
  frameIntervalMs: number // Generated 200–1000ms plus 2000ms; stored as one exact display pair.
  transferTimeoutMinutes: number // Default 10.
  wipeOnOnline: boolean // Default true.
  resetChurnMb: number // 0–512, default 0 (experimental option).
}

// Construct Preferences literals by spreading this value as the single source;
// preferences-repository / limits.ts validate numeric ranges.
export const PREFERENCE_DEFAULTS = {
  frameBytes: DEFAULT_GENERATED_DISPLAY_PAIR.frameBytes,
  frameIntervalMs: DEFAULT_GENERATED_DISPLAY_PAIR.frameIntervalMs,
  transferTimeoutMinutes: 10,
  wipeOnOnline: true,
  resetChurnMb: 0,
} as const satisfies Partial<Preferences>
