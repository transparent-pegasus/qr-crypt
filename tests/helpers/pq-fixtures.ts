import { buildPublicBundle } from "@/crypto/pq/identity"
import { createNobleKem1024, createNobleSlhDsa256f } from "@/crypto/pq/provider-noble"
import type { HqcKemProvider } from "@/crypto/pq/provider-hqc"
import {
  buildVaultAadV3,
  pqIdentityFingerprint,
  pqKeyFingerprint,
  type VaultAadFieldsV3,
} from "@/crypto/pq/wire-bytes"
import { zeroize } from "@/crypto/pq/zeroize"
import { generateKeyId } from "@/crypto/random"
import { toBase64Url } from "@/lib/base64url"
import { concatBytes, sha256, toOwnedArrayBuffer } from "@/lib/bytes"
import type {
  EncryptedSecret,
  PostQuantumIdentity,
  PqPublicBundleRecord,
  PublicIdentityBundleV3,
} from "@/schemas/domain"
import { createNodeHqc256 } from "./hqc-node"

export function publicRecord(
  identity: PostQuantumIdentity,
  importedAt: number,
): PqPublicBundleRecord {
  const bundle = buildPublicBundle(identity)
  return {
    recordId: generateKeyId(),
    identityId: bundle.identityId,
    name: identity.name,
    kem: {
      ...bundle.kem,
      fingerprint: identity.kem.fingerprint,
    },
    signing: {
      ...bundle.signing,
      fingerprint: identity.signing.fingerprint,
    },
    identityFingerprint: identity.identityFingerprint,
    trust: "unverified",
    bundleCreatedAt: bundle.createdAt,
    importedAt,
  }
}

// A deterministic v3 identity: fixed ids, seeds, Vault key, and Vault IVs, so every
// byte of the record, and of any envelope built under fixed randomness, reproduces.
export const FIXED_IDENTITY_ID = toBase64Url(new Uint8Array(16).fill(0x11))
export const FIXED_KEM_KEY_ID = toBase64Url(new Uint8Array(16).fill(0x22))
export const FIXED_SIGNING_KEY_ID = toBase64Url(new Uint8Array(16).fill(0x33))
export const FIXED_CREATED_AT = 1_700_000_000_000
// Read-only: one independent seed per component, as the Worker draws them.
export const FIXED_SEEDS = {
  mlKem: new Uint8Array(64).map((_, index) => index),
  hqc: new Uint8Array(32).map((_, index) => 0x40 + index),
  slhDsa: new Uint8Array(96).map((_, index) => 0x80 + index),
} as const

let fixtureHqc: Promise<HqcKemProvider> | undefined

export function fixtureHqc256(): Promise<HqcKemProvider> {
  fixtureHqc ??= createNodeHqc256()
  return fixtureHqc
}

export function fixedVaultKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new Uint8Array(32).fill(0x99),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  )
}

// encryptSecret's exact AES-GCM sealing under buildVaultAadV3, with a fixed IV.
export async function vaultEncryptFixed(args: {
  vaultKey: CryptoKey
  seed: Uint8Array
  ivByte: number
  aad: VaultAadFieldsV3
}): Promise<EncryptedSecret> {
  const iv = new Uint8Array(12).fill(args.ivByte)
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toOwnedArrayBuffer(iv),
        additionalData: toOwnedArrayBuffer(buildVaultAadV3(args.aad)),
        tagLength: 128,
      },
      args.vaultKey,
      toOwnedArrayBuffer(args.seed),
    ),
  )
  return { iv, ciphertext }
}

export async function fixedIdentity(): Promise<{
  identity: PostQuantumIdentity
  vaultKey: CryptoKey
}> {
  const mlKem = createNobleKem1024().keygen(FIXED_SEEDS.mlKem)
  const hqc = (await fixtureHqc256()).keygen(FIXED_SEEDS.hqc)
  const slhDsa = createNobleSlhDsa256f().keygen(FIXED_SEEDS.slhDsa)
  zeroize(mlKem.secretKey, hqc.secretKey, slhDsa.secretKey)
  const vaultKey = await fixedVaultKey()
  const [encryptedMlKemSeed, encryptedHqcSeed, encryptedSeed] = await Promise.all([
    vaultEncryptFixed({
      vaultKey,
      seed: FIXED_SEEDS.mlKem,
      ivByte: 0x61,
      aad: {
        identityId: FIXED_IDENTITY_ID,
        role: "ml-kem-seed",
        algorithm: "ML-KEM-1024",
        keyId: FIXED_KEM_KEY_ID,
        publicKeySha256: await sha256(mlKem.publicKey),
      },
    }),
    vaultEncryptFixed({
      vaultKey,
      seed: FIXED_SEEDS.hqc,
      ivByte: 0x62,
      aad: {
        identityId: FIXED_IDENTITY_ID,
        role: "hqc-seed",
        algorithm: "HQC-256",
        keyId: FIXED_KEM_KEY_ID,
        publicKeySha256: await sha256(hqc.publicKey),
      },
    }),
    vaultEncryptFixed({
      vaultKey,
      seed: FIXED_SEEDS.slhDsa,
      ivByte: 0x63,
      aad: {
        identityId: FIXED_IDENTITY_ID,
        role: "slh-dsa-seed",
        algorithm: "SLH-DSA-SHA2-256f",
        keyId: FIXED_SIGNING_KEY_ID,
        publicKeySha256: await sha256(slhDsa.publicKey),
      },
    }),
  ])
  const bundle: PublicIdentityBundleV3 = {
    version: 3,
    type: "pq-public-identity-v3",
    identityId: FIXED_IDENTITY_ID,
    kem: {
      algorithm: "ML-KEM-1024+HQC-256",
      keyId: FIXED_KEM_KEY_ID,
      publicKey: concatBytes(mlKem.publicKey, hqc.publicKey),
    },
    signing: {
      algorithm: "SLH-DSA-SHA2-256f",
      keyId: FIXED_SIGNING_KEY_ID,
      publicKey: slhDsa.publicKey,
    },
    createdAt: FIXED_CREATED_AT,
  }
  const [kemFingerprint, signingFingerprint, identityFingerprint] = await Promise.all([
    pqKeyFingerprint("kem", bundle.kem.algorithm, bundle.kem.publicKey),
    pqKeyFingerprint("signing", bundle.signing.algorithm, bundle.signing.publicKey),
    pqIdentityFingerprint(bundle),
  ])
  return {
    vaultKey,
    identity: {
      id: FIXED_IDENTITY_ID,
      name: "fixed identity",
      profile: "maximum",
      kem: {
        ...bundle.kem,
        encryptedMlKemSeed,
        encryptedHqcSeed,
        fingerprint: kemFingerprint,
      },
      signing: { ...bundle.signing, encryptedSeed, fingerprint: signingFingerprint },
      identityFingerprint,
      status: "active",
      createdAt: FIXED_CREATED_AT,
    },
  }
}
