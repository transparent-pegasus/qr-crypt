import { afterEach, describe, expect, it } from "vitest"
import { AppError } from "@/crypto/errors"
import { decryptSecret } from "@/crypto/vault/decrypt-secret"
import { encryptSecret } from "@/crypto/vault/encrypt-secret"
import { dropVaultKeyCache, getOrCreateVaultKey } from "@/crypto/vault/vault-key"
import { closeDb, deleteEntireDatabase } from "@/storage/database"
import type { VaultAadFieldsV3 } from "@/crypto/pq/wire-bytes"

const ID_A = "AAECAwQFBgcICQoLDA0ODw"
const ID_B = "EAESExQVFhcYGRobHB0eHw"

const KEM_AAD: VaultAadFieldsV3 = {
  identityId: ID_A,
  role: "ml-kem-seed",
  algorithm: "ML-KEM-1024",
  keyId: ID_B,
  publicKeySha256: new Uint8Array(32).fill(0x11),
}

// One row per Vault role: its component algorithm, seed length, and the
// ciphertext length the stored record carries (seed + 16-byte GCM tag).
const ROLES = [
  { aad: KEM_AAD, seedBytes: 64, ciphertextBytes: 80 },
  {
    aad: {
      ...KEM_AAD,
      role: "hqc-seed",
      algorithm: "HQC-256",
      publicKeySha256: new Uint8Array(32).fill(0x12),
    },
    seedBytes: 32,
    ciphertextBytes: 48,
  },
  {
    aad: {
      ...KEM_AAD,
      role: "slh-dsa-seed",
      algorithm: "SLH-DSA-SHA2-256f",
      keyId: ID_A,
      publicKeySha256: new Uint8Array(32).fill(0x13),
    },
    seedBytes: 96,
    ciphertextBytes: 112,
  },
] as const satisfies ReadonlyArray<{
  aad: VaultAadFieldsV3
  seedBytes: number
  ciphertextBytes: number
}>

afterEach(async () => {
  dropVaultKeyCache()
  closeDb()
  await deleteEntireDatabase()
})

describe("vault key", () => {
  it("creates once under concurrent callers and is non-extractable", async () => {
    const keys = await Promise.all(
      Array.from({ length: 12 }, () => getOrCreateVaultKey()),
    )
    expect(keys.every((key) => key === keys[0])).toBe(true)
    expect(keys[0]?.extractable).toBe(false)
    expect(keys[0]?.algorithm).toMatchObject({ name: "AES-GCM", length: 256 })
    await expect(crypto.subtle.exportKey("raw", keys[0]!)).rejects.toBeDefined()
  })

  it("reuses the persisted key after dropping the memory cache", async () => {
    const original = await getOrCreateVaultKey()
    const seed = new Uint8Array(64).fill(0x21)
    const encrypted = await encryptSecret({
      vaultKey: original,
      plaintextSecret: seed,
      aad: KEM_AAD,
    })
    dropVaultKeyCache()
    closeDb()
    const reopened = await getOrCreateVaultKey()
    await expect(
      decryptSecret({ vaultKey: reopened, secret: encrypted, aad: KEM_AAD }),
    ).resolves.toEqual(seed)
  })
})

describe("vault secret AAD", () => {
  it.each(ROLES)(
    "round-trips a $seedBytes-byte $aad.role into $ciphertextBytes ciphertext bytes",
    async ({ aad, seedBytes, ciphertextBytes }) => {
      const vaultKey = await getOrCreateVaultKey()
      const seed = new Uint8Array(seedBytes).fill(0x31)
      const encrypted = await encryptSecret({ vaultKey, plaintextSecret: seed, aad })
      expect(encrypted.iv).toHaveLength(12)
      expect(encrypted.ciphertext).toHaveLength(ciphertextBytes)
      await expect(decryptSecret({ vaultKey, secret: encrypted, aad })).resolves.toEqual(
        seed,
      )
    },
  )

  it.each(ROLES)(
    "refuses every other role's seed length for $aad.role",
    async ({ aad, seedBytes }) => {
      const vaultKey = await getOrCreateVaultKey()
      for (const other of ROLES.filter((role) => role.seedBytes !== seedBytes)) {
        await expect(
          encryptSecret({
            vaultKey,
            plaintextSecret: new Uint8Array(other.seedBytes),
            aad,
          }),
        ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })
        const sealed = await encryptSecret({
          vaultKey,
          plaintextSecret: new Uint8Array(other.seedBytes),
          aad: other.aad,
        })
        await expect(
          decryptSecret({ vaultKey, secret: sealed, aad }),
        ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
      }
    },
  )

  it.each([
    [
      "the retired ML-DSA seed role",
      { ...KEM_AAD, role: "ml-dsa-seed", algorithm: "ML-DSA-87" },
    ],
    ["an HQC seed labelled ML-KEM-1024", { ...KEM_AAD, role: "hqc-seed" }],
    [
      "the composite KEM as a seed algorithm",
      { ...KEM_AAD, algorithm: "ML-KEM-1024+HQC-256" },
    ],
  ])("fails closed on %s", async (_label, aad) => {
    const vaultKey = await getOrCreateVaultKey()
    await expect(
      encryptSecret({
        vaultKey,
        plaintextSecret: new Uint8Array(64),
        aad: aad as unknown as VaultAadFieldsV3,
      }),
    ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })
    const sealed = await encryptSecret({
      vaultKey,
      plaintextSecret: new Uint8Array(64),
      aad: KEM_AAD,
    })
    await expect(
      decryptSecret({
        vaultKey,
        secret: sealed,
        aad: aad as unknown as VaultAadFieldsV3,
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
  })

  it("rejects a single-usage AES key at both vault boundaries (isVaultKey requires both)", async () => {
    const rawKey = new Uint8Array(32).fill(0x61)
    const fullUsage = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ])
    const encryptOnly = await crypto.subtle.importKey(
      "raw",
      rawKey,
      "AES-GCM",
      false,
      ["encrypt"],
    )
    const decryptOnly = await crypto.subtle.importKey(
      "raw",
      rawKey,
      "AES-GCM",
      false,
      ["decrypt"],
    )
    const plaintextSecret = new Uint8Array(64).fill(0x31)
    const encryptedSecret = await encryptSecret({
      vaultKey: fullUsage,
      plaintextSecret,
      aad: KEM_AAD,
    })

    await expect.soft(
      encryptSecret({
        vaultKey: encryptOnly,
        plaintextSecret,
        aad: KEM_AAD,
      }),
    ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })
    await expect.soft(
      decryptSecret({
        vaultKey: decryptOnly,
        secret: encryptedSecret,
        aad: KEM_AAD,
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
  })

  it.each([
    ["identity", { ...KEM_AAD, identityId: ID_B }],
    ["key", { ...KEM_AAD, keyId: ID_A }],
    ["public-key hash", { ...KEM_AAD, publicKeySha256: new Uint8Array(32).fill(0x12) }],
  ] as const)("fails closed when %s AAD is swapped", async (_label, swappedAad) => {
    const vaultKey = await getOrCreateVaultKey()
    const encrypted = await encryptSecret({
      vaultKey,
      plaintextSecret: new Uint8Array(64).fill(0x41),
      aad: KEM_AAD,
    })
    await expect(
      decryptSecret({ vaultKey, secret: encrypted, aad: swappedAad }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" } satisfies Partial<AppError>)
  })

  it("fails closed for ciphertext tampering", async () => {
    const vaultKey = await getOrCreateVaultKey()
    const encrypted = await encryptSecret({
      vaultKey,
      plaintextSecret: new Uint8Array(64).fill(0x51),
      aad: KEM_AAD,
    })
    const tampered = {
      iv: Uint8Array.from(encrypted.iv),
      ciphertext: Uint8Array.from(encrypted.ciphertext),
    }
    tampered.ciphertext[0] = tampered.ciphertext[0]! ^ 1
    await expect(
      decryptSecret({ vaultKey, secret: tampered, aad: KEM_AAD }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
  })
})
