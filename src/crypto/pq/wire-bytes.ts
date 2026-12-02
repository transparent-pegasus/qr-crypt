// Byte conventions for v3 post-quantum messages and the unchanged v2 symmetric mode.
// The byte strings for HKDF salt/info, the KEM transcript, the SLH-DSA context, Vault
// AAD, and PQ fingerprints must match the hexadecimal golden fixtures in
// tests/pq/wire-bytes.golden.test.ts.
import {
  SYM_SUITE,
  type PqKemAlgorithm,
  type PqSignatureAlgorithm,
  type PublicIdentityBundleV3,
  type VaultComponentAlgorithm,
  type VaultSecretRole,
  type WireSuite,
} from "@/schemas/domain"
import { AppError } from "@/crypto/errors"
import {
  encodeCanonicalCbor,
  type CanonicalCborValue,
} from "@/crypto/pq/canonical-cbor"
import { HQC_256_SIZES, KEM_SIZES, ML_KEM_1024_SIZES } from "@/crypto/pq/profiles"
import { fromBase64Url } from "@/lib/base64url"
import { concatBytes, sha256, sha256Hex, sha512, utf8ToBytes } from "@/lib/bytes"
import { IV_BYTES, KEY_ID_PATTERN, KEY_ID_RAW_BYTES } from "@/lib/limits"

// Domain-separation labels are part of the wire protocol.
const SYM_MESSAGE_DOMAIN_V2 = "QR-CRYPT-SYM-MESSAGE-V2"
const HKDF_SALT_DOMAIN_V2 = "QR-CRYPT-HKDF-SALT-V2"
const PQ_MESSAGE_DOMAIN_V3 = "QR-CRYPT-MESSAGE-V3"
const HKDF_SALT_DOMAIN_V3 = "QR-CRYPT-HKDF-SALT-V3"
const KEM_TRANSCRIPT_DOMAIN_V3 = "QR-CRYPT-KEM-TRANSCRIPT-V3"
const KEM_TRANSCRIPT_HASH_BYTES = 64

// A fresh array prevents callers from mutating the process-wide protocol value.
// The v2 salt keys the unchanged symmetric mode (crypto/aes-gcm.ts) only.
export function hkdfSaltV2(): Uint8Array {
  return utf8ToBytes(HKDF_SALT_DOMAIN_V2)
}

// Fixed HKDF-SHA-512 salt for v3 PQ messages; never carried on the wire.
export function hkdfSaltV3(): Uint8Array {
  return utf8ToBytes(HKDF_SALT_DOMAIN_V3)
}

// SLH-DSA signing context (FIPS 205 context, at most 255B), 52 bytes:
//   UTF8("QR-CRYPT-MESSAGE-V3") || 0x00 || SHA-256(recipient composite KEM public key)
// Binds the recipient's key, not its attacker-assertable keyId, so a recipient cannot
// re-seal a signed message to someone else as if it had been addressed to them.
export async function slhDsaContextV3(
  recipientKemPublicKey: Uint8Array,
): Promise<Uint8Array> {
  if (
    !(recipientKemPublicKey instanceof Uint8Array) ||
    recipientKemPublicKey.byteLength !== KEM_SIZES["ML-KEM-1024+HQC-256"].publicKeyBytes
  ) {
    throw new RangeError("recipient KEM public key length")
  }
  return concatBytes(
    utf8ToBytes(PQ_MESSAGE_DOMAIN_V3),
    Uint8Array.of(0x00),
    await sha256(recipientKemPublicKey),
  )
}

// keyId (22 base64url characters) → raw 16 bytes before decoding.
export function keyIdRawBytes(keyId: string): Uint8Array {
  if (!KEY_ID_PATTERN.test(keyId)) throw new AppError("INVALID_QR_PAYLOAD")
  let raw: Uint8Array
  try {
    raw = fromBase64Url(keyId)
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
  if (raw.byteLength !== KEY_ID_RAW_BYTES) throw new AppError("INVALID_QR_PAYLOAD")
  return raw
}

function assertLength(bytes: Uint8Array, length: number): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}

// KEM transcript (frozen wire contract), binding the suite, both component public
// keys, and both component ciphertexts into the HKDF info:
//   SHA-512(UTF8("QR-CRYPT-KEM-TRANSCRIPT-V3") || 0x00 || UTF8(wireSuite) || 0x00
//           || mlKemPk(1568) || hqcPk(7237) || mlKemCt(1568) || hqcCt(14421))
export async function kemTranscriptHashV3(
  suite: WireSuite,
  mlKemPublicKey: Uint8Array,
  hqcPublicKey: Uint8Array,
  mlKemCiphertext: Uint8Array,
  hqcCiphertext: Uint8Array,
): Promise<Uint8Array> {
  assertLength(mlKemPublicKey, ML_KEM_1024_SIZES.publicKeyBytes)
  assertLength(hqcPublicKey, HQC_256_SIZES.publicKeyBytes)
  assertLength(mlKemCiphertext, ML_KEM_1024_SIZES.ciphertextBytes)
  assertLength(hqcCiphertext, HQC_256_SIZES.ciphertextBytes)
  return sha512(
    concatBytes(
      utf8ToBytes(KEM_TRANSCRIPT_DOMAIN_V3),
      Uint8Array.of(0x00),
      utf8ToBytes(suite),
      Uint8Array.of(0x00),
      mlKemPublicKey,
      hqcPublicKey,
      mlKemCiphertext,
      hqcCiphertext,
    ),
  )
}

// HKDF info (frozen wire contract):
//   info = UTF8("QR-CRYPT-MESSAGE-V3") || 0x00 || UTF8(wireSuite) || 0x00
//          || kemKeyIdRaw(16 bytes) || iv(12 bytes) || kemTranscriptHash(64 bytes) || 0x03
// The trailing 0x03 is the protocol version. Salt is hkdfSaltV3().
export function hkdfInfoV3(
  suite: WireSuite,
  recipientKemKeyId: string,
  iv: Uint8Array,
  kemTranscriptHash: Uint8Array,
): Uint8Array {
  assertLength(iv, IV_BYTES)
  assertLength(kemTranscriptHash, KEM_TRANSCRIPT_HASH_BYTES)
  return concatBytes(
    utf8ToBytes(PQ_MESSAGE_DOMAIN_V3),
    Uint8Array.of(0x00),
    utf8ToBytes(suite),
    Uint8Array.of(0x00),
    keyIdRawBytes(recipientKemKeyId),
    iv,
    kemTranscriptHash,
    Uint8Array.of(0x03),
  )
}

// Symmetric HKDF info (unchanged v2 symmetric wire contract):
//   info = UTF8("QR-CRYPT-SYM-MESSAGE-V2") || 0x00
//          || UTF8("HKDF-SHA256+A256GCM") || 0x00
//          || keyIdRaw(16 bytes) || iv(12 bytes) || 0x02
export function hkdfInfoSymV2(keyId: string, iv: Uint8Array): Uint8Array {
  if (!(iv instanceof Uint8Array) || iv.byteLength !== IV_BYTES) {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
  return concatBytes(
    utf8ToBytes(SYM_MESSAGE_DOMAIN_V2),
    Uint8Array.of(0x00),
    utf8ToBytes(SYM_SUITE),
    Uint8Array.of(0x00),
    keyIdRawBytes(keyId),
    iv,
    Uint8Array.of(0x02),
  )
}

// ---------------------------------------------------------------------------
// Vault AAD: versioned deterministic CBOR, one per component seed.
// After decrypting a seed, regenerate the component public key with keygen, require an
// exact match with the stored public key, and only then proceed to sign/decaps (fail
// closed on record substitution).
// ---------------------------------------------------------------------------

export interface VaultAadFieldsV3 {
  identityId: string
  role: VaultSecretRole
  algorithm: VaultComponentAlgorithm
  keyId: string // kem.keyId for ml-kem-seed/hqc-seed; signing.keyId for slh-dsa-seed.
  publicKeySha256: Uint8Array // SHA-256 of the exact component public key (32B).
}

export function buildVaultAadV3(fields: VaultAadFieldsV3): Uint8Array {
  if (!KEY_ID_PATTERN.test(fields.identityId) || !KEY_ID_PATTERN.test(fields.keyId)) {
    throw new AppError("ENCRYPTION_FAILED")
  }
  if (fields.publicKeySha256.byteLength !== 32) {
    throw new AppError("ENCRYPTION_FAILED")
  }
  const roleMatchesAlgorithm =
    (fields.role === "ml-kem-seed" && fields.algorithm === "ML-KEM-1024") ||
    (fields.role === "hqc-seed" && fields.algorithm === "HQC-256") ||
    (fields.role === "slh-dsa-seed" && fields.algorithm === "SLH-DSA-SHA2-256f")
  if (!roleMatchesAlgorithm) throw new AppError("ENCRYPTION_FAILED")
  const value: CanonicalCborValue = {
    version: 3,
    type: "qr-crypt-vault-aad",
    identityId: fields.identityId,
    role: fields.role,
    algorithm: fields.algorithm,
    keyId: fields.keyId,
    publicKeySha256: fields.publicKeySha256,
  }
  return encodeCanonicalCbor(value)
}

// ---------------------------------------------------------------------------
// PQ fingerprints:
//   individual key = SHA-256(UTF8(domain) || 0x00 || UTF8(algorithm) || 0x00 || publicKey)
//   identity = SHA-256(UTF8("QR-CRYPT-FP-ID-V3") || 0x00
//              || canonicalCbor(tuple from bundle excluding name))
// The display format reuses the existing formatFingerprint in features/presentation.
// ---------------------------------------------------------------------------

const PQ_FINGERPRINT_DOMAINS = {
  kem: "QR-CRYPT-FP-KEM-V3",
  signing: "QR-CRYPT-FP-SIG-V3",
  identity: "QR-CRYPT-FP-ID-V3",
} as const

export async function pqKeyFingerprint(
  kind: "kem" | "signing",
  algorithm: PqKemAlgorithm | PqSignatureAlgorithm,
  publicKey: Uint8Array,
): Promise<string> {
  return sha256Hex(
    concatBytes(
      utf8ToBytes(PQ_FINGERPRINT_DOMAINS[kind]),
      Uint8Array.of(0x00),
      utf8ToBytes(algorithm),
      Uint8Array.of(0x00),
      publicKey,
    ),
  )
}

// Fingerprint over the public tuple excluding name, which is variable and unauthenticated.
// Includes createdAt and identityId so another channel can compare this entire bundle.
export async function pqIdentityFingerprint(
  bundle: PublicIdentityBundleV3,
): Promise<string> {
  const tuple: CanonicalCborValue = {
    version: 3,
    type: bundle.type,
    identityId: bundle.identityId,
    kem: {
      algorithm: bundle.kem.algorithm,
      keyId: bundle.kem.keyId,
      publicKey: bundle.kem.publicKey,
    },
    signing: {
      algorithm: bundle.signing.algorithm,
      keyId: bundle.signing.keyId,
      publicKey: bundle.signing.publicKey,
    },
    createdAt: bundle.createdAt,
  }
  return sha256Hex(
    concatBytes(
      utf8ToBytes(PQ_FINGERPRINT_DOMAINS.identity),
      Uint8Array.of(0x00),
      encodeCanonicalCbor(tuple),
    ),
  )
}
