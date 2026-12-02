import { afterEach, describe, expect, it, vi } from "vitest"
import { decryptPqMessage } from "@/crypto/pq/decrypt-orchestrator"
import { buildPublicBundle, createIdentity, rotateIdentity } from "@/crypto/pq/identity"
import { encryptPq } from "@/crypto/pq/ml-kem-envelope"
import type { PqCryptoClient } from "@/crypto/pq/worker-client"
import { pqIdentityFingerprint } from "@/crypto/pq/wire-bytes"
import {
  encodePqEnvelopeV3,
  encodePublicIdentityBundleV3,
} from "@/crypto/pq/canonical-cbor"
import { generateKeyId } from "@/crypto/random"
import { dropVaultKeyCache, getOrCreateVaultKey } from "@/crypto/vault/vault-key"
import { utf8ToBytes } from "@/lib/bytes"
import { decodePayload } from "@/qr/decode-artifact"
import { buildV2Payload } from "@/qr/wire-codec"
import type { PostQuantumIdentity, PqPublicBundleRecord } from "@/schemas/domain"
import {
  closeDb,
  deleteEntireDatabase,
  getDb,
  SENSITIVE_WRITE_LOCK,
  STORE_PQ_IDENTITIES,
} from "@/storage/database"
import {
  confirmBundleFingerprint,
  findBundleBySigningKeyId,
  getBundle,
  listBundles,
  revokeBundle,
  saveBundle,
} from "@/storage/pq-bundle-repository"
import {
  deleteSupersededIdentities,
  findIdentityByKemKeyId,
  getIdentity,
  markIdentityUsed,
  renameIdentity,
  revokeIdentity,
  saveIdentity,
  saveRotation,
} from "@/storage/pq-identity-repository"
import { publicRecord } from "../helpers/pq-fixtures"
import { createInProcessPqClient } from "../setup/pq-in-process-client"

const NOW = 1_700_200_000_000
const clients: PqCryptoClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose()
  dropVaultKeyCache()
  closeDb()
  await deleteEntireDatabase()
})

// Proves only that the writer queues behind an exclusive holder in this realm.
// The cross-tab property the design claims would need a two-context browser run.
const EXCLUSION_TOLERANCE_MS = 50

async function assertRunsAfterExclusiveLock(
  operation: () => Promise<unknown>,
): Promise<void> {
  const order: string[] = []
  let running: Promise<unknown> = Promise.resolve()
  await navigator.locks.request(SENSITIVE_WRITE_LOCK, { mode: "exclusive" }, async () => {
    running = operation().then(() => order.push("writer-finished"))
    // An unlocked writer finishes inside this hold: the tolerance is orders of
    // magnitude more than an in-memory IndexedDB write needs.
    await new Promise((resolve) => setTimeout(resolve, EXCLUSION_TOLERANCE_MS))
    order.push("lock-released")
  })
  await running
  expect(order).toEqual(["lock-released", "writer-finished"])
}

describe("sensitive-write lock", () => {
  it("is held while an identity is saved", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const identity = await createIdentity({
      client,
      vaultKey: await getOrCreateVaultKey(),
      name: "locked identity",
      profile: "maximum",
      now: NOW,
    })

    await assertRunsAfterExclusiveLock(() => saveIdentity(identity))

    expect(await getIdentity(identity.id)).toMatchObject({ id: identity.id })
  }, 30_000)

  it("is held while the vault key is created", async () => {
    dropVaultKeyCache()

    await assertRunsAfterExclusiveLock(() => getOrCreateVaultKey())
  }, 30_000)

  it("is held while an identity rotation is saved", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const identity = await createIdentity({
      client,
      vaultKey,
      name: "locked rotation",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(identity)
    const rotation = await rotateIdentity({ client, vaultKey, current: identity, now: NOW + 1 })

    await assertRunsAfterExclusiveLock(() => saveRotation(rotation))

    expect(await getIdentity(rotation.next.id)).toMatchObject({ status: "active" })
  }, 30_000)
})

describe("PQ envelope and storage integration", () => {
  it("generates, imports, encrypts, decrypts, rotates old KEM keys, and blocks revoked selections", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const randomCallSizes: number[] = []
    const originalGetRandomValues = globalThis.crypto.getRandomValues.bind(
      globalThis.crypto,
    )
    const randomSpy = vi.spyOn(globalThis.crypto, "getRandomValues")
    randomSpy.mockImplementation(((array: Uint8Array<ArrayBuffer>) => {
      randomCallSizes.push(array.byteLength)
      return originalGetRandomValues(array)
    }) as typeof globalThis.crypto.getRandomValues)
    let recipient: PostQuantumIdentity
    try {
      recipient = await createIdentity({
        client,
        vaultKey,
        name: "受信者",
        profile: "maximum",
        now: NOW,
      })
    } finally {
      randomSpy.mockRestore()
    }
    // One independent CSPRNG draw per component seed: ML-KEM 64, HQC 32, SLH-DSA 96.
    expect(randomCallSizes.filter((size) => size === 64)).toHaveLength(1)
    expect(randomCallSizes.filter((size) => size === 32)).toHaveLength(1)
    expect(randomCallSizes.filter((size) => size === 96)).toHaveLength(1)
    const sender = await createIdentity({
      client,
      vaultKey,
      name: "送信者",
      profile: "maximum",
      now: NOW + 1,
    })
    expect(
      new Set([
        recipient.id,
        recipient.kem.keyId,
        recipient.signing.keyId,
        sender.id,
        sender.kem.keyId,
        sender.signing.keyId,
      ]).size,
    ).toBe(6)
    await saveIdentity(recipient)
    await saveIdentity(sender)

    const recipientRecord = publicRecord(recipient, NOW + 2)
    const senderRecord = publicRecord(sender, NOW + 2)
    await saveBundle(recipientRecord)
    await saveBundle(senderRecord)
    await expect(
      saveBundle({
        ...senderRecord,
        recordId: generateKeyId(),
        trust: "fingerprint-confirmed",
        trustConfirmedAt: NOW + 3,
      }),
    ).rejects.toMatchObject({ code: "STORAGE_FAILED" })
    await confirmBundleFingerprint(recipientRecord.recordId, NOW + 3)
    await confirmBundleFingerprint(senderRecord.recordId, NOW + 3)
    expect(await getBundle(senderRecord.recordId)).toMatchObject({
      trust: "fingerprint-confirmed",
      trustConfirmedAt: NOW + 3,
    })

    const selectedRecipient = (await listBundles()).find(
      (record) => record.recordId === recipientRecord.recordId,
    )
    expect(selectedRecipient?.recordId).toBe(recipientRecord.recordId)
    const plaintext = utf8ToBytes("PQ integration message")
    const envelope = await encryptPq({
      client,
      recipient: selectedRecipient!,
      plaintext: Uint8Array.from(plaintext),
      sign: { identity: sender, vaultKey },
      now: NOW + 4,
    })
    const decodedBareMessage = decodePayload(
      buildV2Payload("pq-message-v3", encodePqEnvelopeV3(envelope)),
    )
    expect(decodedBareMessage.kind).toBe("pq-message-v3")
    const decodedBundle = decodePayload(
      buildV2Payload(
        "pq-public-identity-v3",
        encodePublicIdentityBundleV3(buildPublicBundle(recipient)),
      ),
    )
    expect(decodedBundle.kind).toBe("pq-public-identity-v3")

    const decrypted = await decryptPqMessage({
      client,
      envelope,
      recipient,
      vaultKey,
      resolveSigningKey: async (keyId) => {
        const record = await findBundleBySigningKeyId(keyId)
        return record === undefined
          ? undefined
          : {
              algorithm: record.signing.algorithm,
              publicKey: record.signing.publicKey,
              revoked: record.revokedAt !== undefined,
            }
      },
    })
    expect(decrypted).toMatchObject({
      kind: "signed-valid",
      senderSigningKeyId: sender.signing.keyId,
    })
    if (decrypted.kind !== "signed-valid") throw new Error("signed result expected")
    expect(decrypted.plaintext).toEqual(plaintext)

    const rawIdentities = await (await getDb()).getAll(STORE_PQ_IDENTITIES)
    expect(rawIdentities).toHaveLength(2)
    for (const identity of rawIdentities) {
      expect(identity.kem.publicKey).toHaveLength(8_805)
      expect(identity.kem.encryptedMlKemSeed.iv).toHaveLength(12)
      expect(identity.kem.encryptedMlKemSeed.ciphertext).toHaveLength(80)
      expect(identity.kem.encryptedHqcSeed.iv).toHaveLength(12)
      expect(identity.kem.encryptedHqcSeed.ciphertext).toHaveLength(48)
      expect(identity.kem).not.toHaveProperty("encryptedSeed")
      expect(identity.signing.publicKey).toHaveLength(64)
      expect(identity.signing.encryptedSeed.iv).toHaveLength(12)
      expect(identity.signing.encryptedSeed.ciphertext).toHaveLength(112)
      const forbidden = new Set([
        "seed",
        "secretKey",
        "privateKey",
        "sharedSecret",
        "expandedSecretKey",
      ])
      const inspectKeys = (value: unknown): void => {
        if (value instanceof Uint8Array || typeof value !== "object" || value === null) {
          return
        }
        for (const [key, nested] of Object.entries(value)) {
          expect(forbidden.has(key)).toBe(false)
          inspectKeys(nested)
        }
      }
      inspectKeys(identity)
    }

    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: recipient,
      now: NOW + 5,
    })
    await saveRotation(rotation)
    const oldRecipient = await findIdentityByKemKeyId(recipient.kem.keyId)
    expect(oldRecipient).toMatchObject({ id: recipient.id, status: "rotated" })
    expect(await getIdentity(rotation.next.id)).toMatchObject({
      id: rotation.next.id,
      status: "active",
    })
    const oldKeyResult = await decryptPqMessage({
      client,
      envelope,
      recipient: oldRecipient!,
      vaultKey,
      resolveSigningKey: async () => ({
        algorithm: sender.signing.algorithm,
        publicKey: sender.signing.publicKey,
        revoked: false,
      }),
    })
    expect(oldKeyResult.kind).toBe("signed-valid")

    await revokeIdentity(sender.id, NOW + 6)
    const revokedSender = await getIdentity(sender.id)
    expect(revokedSender?.status).toBe("revoked")
    expect(await findIdentityByKemKeyId(sender.kem.keyId)).toMatchObject({
      id: sender.id,
      status: "revoked",
    })
    await expect(
      encryptPq({
        client,
        recipient: selectedRecipient!,
        plaintext,
        sign: { identity: revokedSender!, vaultKey },
        now: NOW + 7,
      }),
    ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })

    await revokeBundle(recipientRecord.recordId, NOW + 8)
    expect((await listBundles()).map((record) => record.recordId)).not.toContain(
      recipientRecord.recordId,
    )
    const revokedRecipient = await getBundle(recipientRecord.recordId)
    expect(revokedRecipient?.revokedAt).toBe(NOW + 8)
    await expect(
      encryptPq({
        client,
        recipient: revokedRecipient!,
        plaintext,
        sign: { identity: sender, vaultKey },
        now: NOW + 9,
      }),
    ).rejects.toMatchObject({ code: "KEY_NOT_FOUND" })
  }, 30_000)
})

describe("deleteSupersededIdentities", () => {
  it("closes the storage-resolved decrypt route but not an identity already held in memory", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const first = await createIdentity({
      client,
      vaultKey,
      name: "first generation",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(first)
    const recipient: PqPublicBundleRecord = {
      ...publicRecord(first, NOW + 1),
      trust: "fingerprint-confirmed",
      trustConfirmedAt: NOW + 1,
    }
    const plaintext = utf8ToBytes("discard boundary")
    const envelope = await encryptPq({
      client,
      recipient,
      plaintext: Uint8Array.from(plaintext),
      sign: { identity: first, vaultKey },
      now: NOW + 2,
    })
    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: first,
      now: NOW + 3,
    })
    await saveRotation(rotation)

    const oldRecipient = await findIdentityByKemKeyId(first.kem.keyId)
    expect(oldRecipient).toMatchObject({ id: first.id, status: "rotated" })
    const before = await decryptPqMessage({
      client,
      envelope,
      recipient: oldRecipient!,
      vaultKey,
      resolveSigningKey: async () => ({
        algorithm: first.signing.algorithm,
        publicKey: first.signing.publicKey,
        revoked: false,
      }),
    })
    expect(before).toMatchObject({ kind: "signed-valid", plaintext })

    await deleteSupersededIdentities([first.id])
    expect(await findIdentityByKemKeyId(first.kem.keyId)).toBeUndefined()

    // Documents the boundary: discarding closes the storage-resolved route, not a
    // PostQuantumIdentity object another context already holds in memory.
    const afterWithCachedObject = await decryptPqMessage({
      client,
      envelope,
      recipient: oldRecipient!,
      vaultKey,
      resolveSigningKey: async () => ({
        algorithm: first.signing.algorithm,
        publicKey: first.signing.publicKey,
        revoked: false,
      }),
    })
    expect(afterWithCachedObject).toMatchObject({
      kind: "signed-valid",
      plaintext,
    })
  }, 30_000)

  it("deletes rotated and revoked generations after deduplicating the request", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const first = await createIdentity({
      client,
      vaultKey,
      name: "first generation",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(first)
    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: first,
      now: NOW + 1,
    })
    await saveRotation(rotation)
    await revokeIdentity(rotation.next.id, NOW + 2)

    await deleteSupersededIdentities([
      rotation.previous.id,
      rotation.next.id,
      rotation.previous.id,
    ])

    expect(await getIdentity(rotation.previous.id)).toBeUndefined()
    expect(await getIdentity(rotation.next.id)).toBeUndefined()
  }, 30_000)

  it("refuses the whole request when any id is still active and deletes nothing", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const first = await createIdentity({
      client,
      vaultKey,
      name: "first generation",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(first)
    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: first,
      now: NOW + 1,
    })
    await saveRotation(rotation)

    await expect(
      deleteSupersededIdentities([rotation.previous.id, rotation.next.id]),
    ).rejects.toMatchObject({ code: "STORAGE_FAILED" })
    expect(await getIdentity(rotation.previous.id)).toBeDefined()
    expect(await getIdentity(rotation.next.id)).toBeDefined()
  }, 30_000)

  it("ignores ids that are not present", async () => {
    await expect(
      deleteSupersededIdentities(["A".repeat(22)]),
    ).resolves.toBeUndefined()
  })
})

describe("identity rotation persistence", () => {
  it("keeps a concurrent rename and lastUsedAt when rotating an identity", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const identity = await createIdentity({
      client,
      vaultKey,
      name: "before rename",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(identity)
    // The caller's snapshot predates the Worker keygen; another tab writes while
    // that generation is still running.
    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: identity,
      now: NOW + 1,
    })
    await renameIdentity(identity.id, "after rename")
    await markIdentityUsed(identity.id, NOW + 2)

    await saveRotation(rotation)

    const previous = await getIdentity(identity.id)
    expect(previous?.name).toBe("after rename")
    expect(previous?.lastUsedAt).toBe(NOW + 2)
    expect(previous?.status).toBe("rotated")
    expect(previous?.rotatedAt).toBe(NOW + 1)

    // pqIdentityFingerprint projects the bundle onto a name-free tuple, so
    // carrying the current name into the new head changes nothing it authenticates.
    const next = await getIdentity(rotation.next.id)
    expect(next?.name).toBe("after rename")
    expect(next?.status).toBe("active")
    expect(next?.identityFingerprint).toBe(rotation.next.identityFingerprint)
    expect(await pqIdentityFingerprint(buildPublicBundle(next!))).toBe(
      rotation.next.identityFingerprint,
    )
  }, 30_000)
})

describe("renameIdentity", () => {
  it("renames a stored identity and trims the name", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const identity = await createIdentity({
      client,
      vaultKey,
      name: "改名前",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(identity)

    await renameIdentity(identity.id, "  改名した鍵  ")

    expect((await getIdentity(identity.id))?.name).toBe("改名した鍵")
  }, 30_000)

  it("rejects a rename for an identity that is not stored", async () => {
    await expect(renameIdentity("missing-identity", "any")).rejects.toMatchObject({
      code: "KEY_NOT_FOUND",
    })
  })

  it("rejects a blank rename", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const identity = await createIdentity({
      client,
      vaultKey,
      name: "改名前",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(identity)

    await expect(renameIdentity(identity.id, "   ")).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    })
  }, 30_000)

  it("refuses to rename a superseded generation and leaves both names intact", async () => {
    const client = createInProcessPqClient()
    clients.push(client)
    const vaultKey = await getOrCreateVaultKey()
    const identity = await createIdentity({
      client,
      vaultKey,
      name: "first generation",
      profile: "maximum",
      now: NOW,
    })
    await saveIdentity(identity)
    const rotation = await rotateIdentity({
      client,
      vaultKey,
      current: identity,
      now: NOW + 1,
    })
    await saveRotation(rotation)
    const { next, previous } = rotation

    await expect(renameIdentity(previous.id, "旧世代改名")).rejects.toMatchObject({
      code: "KEY_NOT_FOUND",
    })

    expect((await getIdentity(previous.id))?.name).toBe(previous.name)
    expect((await getIdentity(next.id))?.name).toBe(next.name)
  }, 30_000)
})
