// Profile-to-algorithm and size-constant table.
// Sources: @noble/post-quantum 0.7.1 source with the FIPS 203/205 parameter tables,
// and the official pqc-hqc/hqc v5.1.0 HQC-5 parameters.
// This table is part of the v3 contract; changing it requires a protocol revision.
// The isolated relay bundle imports this module: never import a provider or WASM here.
import {
  HQC_COMPONENT_ALGORITHM,
  ML_KEM_COMPONENT_ALGORITHM,
  type PqKemAlgorithm,
  type PqProfileId,
  type PqSignatureAlgorithm,
  type WireSuite,
} from "@/schemas/domain"
import { AppError } from "@/crypto/errors"
import { suiteComponents } from "@/crypto/pq/suites"
import {
  AES_GCM_TAG_BYTES,
  HQC_SEED_BYTES,
  MAX_PLAINTEXT_BYTES,
  ML_KEM_SEED_BYTES,
  SLH_DSA_SEED_BYTES,
} from "@/lib/limits"

export interface KemComponentSizeSpec {
  algorithm: typeof ML_KEM_COMPONENT_ALGORITHM | typeof HQC_COMPONENT_ALGORITHM
  publicKeyBytes: number
  secretKeyBytes: number // Runtime key only; the Vault stores the seed.
  ciphertextBytes: number
  sharedSecretBytes: number
  seedBytes: number
}

export const ML_KEM_1024_SIZES = {
  algorithm: ML_KEM_COMPONENT_ALGORITHM,
  publicKeyBytes: 1568,
  secretKeyBytes: 3168,
  ciphertextBytes: 1568,
  sharedSecretBytes: 32,
  seedBytes: ML_KEM_SEED_BYTES,
} as const satisfies KemComponentSizeSpec

export const HQC_256_SIZES = {
  algorithm: HQC_COMPONENT_ALGORITHM,
  publicKeyBytes: 7237,
  secretKeyBytes: 32, // HQC-5 v5.1.0 dk is seed_kem itself.
  ciphertextBytes: 14421,
  sharedSecretBytes: 32,
  seedBytes: HQC_SEED_BYTES,
} as const satisfies KemComponentSizeSpec

// The composite KEM has no secret key or seed of its own: each component keeps
// an independent seed, and no combined secret is ever formed or stored.
export interface KemSizeSpec {
  algorithm: PqKemAlgorithm
  publicKeyBytes: number
  ciphertextBytes: number
  sharedSecretBytes: number // HKDF input keying material: mlKemSs || hqcSs.
}

export interface SignatureSizeSpec {
  algorithm: PqSignatureAlgorithm
  publicKeyBytes: number
  secretKeyBytes: number
  signatureBytes: number
  seedBytes: number
}

export interface PqProfileSpec {
  id: PqProfileId
  kem: KemSizeSpec
  signature: SignatureSizeSpec
  symmetric: "AES-256-GCM"
  kdf: "HKDF-SHA-512"
}

export const KEM_SIZES: Record<PqKemAlgorithm, KemSizeSpec> = {
  "ML-KEM-1024+HQC-256": {
    algorithm: "ML-KEM-1024+HQC-256",
    publicKeyBytes: ML_KEM_1024_SIZES.publicKeyBytes + HQC_256_SIZES.publicKeyBytes,
    ciphertextBytes: ML_KEM_1024_SIZES.ciphertextBytes + HQC_256_SIZES.ciphertextBytes,
    sharedSecretBytes:
      ML_KEM_1024_SIZES.sharedSecretBytes + HQC_256_SIZES.sharedSecretBytes,
  },
}

export const SIGNATURE_SIZES: Record<PqSignatureAlgorithm, SignatureSizeSpec> = {
  "SLH-DSA-SHA2-256f": {
    algorithm: "SLH-DSA-SHA2-256f",
    publicKeyBytes: 64,
    secretKeyBytes: 128,
    signatureBytes: 49856,
    seedBytes: SLH_DSA_SEED_BYTES,
  },
}

export const PQ_PROFILES: Record<PqProfileId, PqProfileSpec> = {
  maximum: {
    id: "maximum",
    kem: KEM_SIZES["ML-KEM-1024+HQC-256"],
    signature: SIGNATURE_SIZES["SLH-DSA-SHA2-256f"],
    symmetric: "AES-256-GCM",
    kdf: "HKDF-SHA-512",
  },
}

// Normative composite layout: bytes [0, 1568) are ML-KEM-1024, the rest HQC-256.
// The halves are owned copies, so a caller may transfer or zeroize either one.
function splitComposite(
  bytes: Uint8Array,
  mlKemBytes: number,
  hqcBytes: number,
): [Uint8Array, Uint8Array] {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== mlKemBytes + hqcBytes) {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
  return [bytes.slice(0, mlKemBytes), bytes.slice(mlKemBytes)]
}

export function splitCompositeKemPublicKey(publicKey: Uint8Array): {
  mlKemPublicKey: Uint8Array
  hqcPublicKey: Uint8Array
} {
  const [mlKemPublicKey, hqcPublicKey] = splitComposite(
    publicKey,
    ML_KEM_1024_SIZES.publicKeyBytes,
    HQC_256_SIZES.publicKeyBytes,
  )
  return { mlKemPublicKey, hqcPublicKey }
}

export function splitCompositeKemCiphertext(ciphertext: Uint8Array): {
  mlKemCiphertext: Uint8Array
  hqcCiphertext: Uint8Array
} {
  const [mlKemCiphertext, hqcCiphertext] = splitComposite(
    ciphertext,
    ML_KEM_1024_SIZES.ciphertextBytes,
    HQC_256_SIZES.ciphertextBytes,
  )
  return { mlKemCiphertext, hqcCiphertext }
}

// One owner for the derived inner-ciphertext ceilings. limits.ts owns raw
// constants; these read the size tables above, so they live beside them
// (limits cannot import this module without a cycle).
// Measured canonical-CBOR envelope overhead allowances; the golden fixtures in
// tests/pq/maximum-artifact-size.golden.test.ts pin the real totals.
const SIGNED_MESSAGE_CBOR_OVERHEAD_BYTES = 1024

export function maxSignedMessageBytes(algorithm: PqSignatureAlgorithm): number {
  return (
    MAX_PLAINTEXT_BYTES +
    SIGNATURE_SIZES[algorithm].signatureBytes +
    SIGNED_MESSAGE_CBOR_OVERHEAD_BYTES
  )
}

export function maxEnvelopeCiphertextBytes(suite: WireSuite): number {
  const { signature } = suiteComponents(suite)
  return maxSignedMessageBytes(signature) + AES_GCM_TAG_BYTES
}
