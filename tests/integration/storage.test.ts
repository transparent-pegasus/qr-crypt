import { afterEach, describe, expect, it } from "vitest"
import { readBootDecision } from "@/app/boot/boot-controller"
import { openSymMessage, sealSymMessage } from "@/crypto/aes-gcm"
import {
  createSymmetricKeyRecord,
  rotateSymmetricKeyRecord,
} from "@/crypto/key-generation"
import { generateKeyId } from "@/crypto/random"
import { toBase64Url } from "@/lib/base64url"
import { bytesToHex, utf8ToBytes } from "@/lib/bytes"
import {
  COMPATIBLE_GENERATED_DISPLAY_PAIR,
  DEFAULT_GENERATED_DISPLAY_PAIR,
  type StoredKeyRecord,
} from "@/schemas/domain"
import { env } from "@/schemas/env-schema"
import {
  closeDb,
  DB_VERSION,
  deleteEntireDatabase,
  getDb,
  SENSITIVE_WRITE_LOCK,
  STORE_APP_METADATA,
  STORE_KEYS,
  STORE_PQ_IDENTITIES,
  STORE_PQ_PUBLIC_BUNDLES,
  STORE_PREFERENCES,
} from "@/storage/database"
import {
  clearAllKeys,
  deleteKeyRecord,
  getActiveKeyRecord,
  getKeyRecord,
  listKeyRecords,
  markKeyUsed,
  renameKeyRecord,
  saveKeyRecord,
  saveSymmetricRotation,
} from "@/storage/key-repository"
import {
  findBundleBySigningKeyId,
  getBundle,
  saveBundle,
} from "@/storage/pq-bundle-repository"
import {
  findIdentityByKemKeyId,
  getIdentity,
  saveIdentity,
} from "@/storage/pq-identity-repository"
import {
  defaultPreferences,
  getPreferences,
  updatePreferences,
} from "@/storage/preferences-repository"
import { LEGACY_RSA_ID, legacyRsaRecord } from "../fixtures/legacy-rsa-record"
import { fixedIdentity, publicRecord } from "../helpers/pq-fixtures"

const NOW = 1_700_000_000_000
const HISTORICAL_DISPLAY_ROWS = [
  {
    label: "200 bytes with 1000 milliseconds",
    value: { frameBytes: 200, frameIntervalMs: 1_000 },
  },
  {
    label: "250 bytes with 3000 milliseconds",
    value: { frameBytes: 250, frameIntervalMs: 3_000 },
  },
  {
    label: "a missing interval member",
    value: { frameBytes: 200 },
  },
  {
    label: "a missing density member",
    value: { frameIntervalMs: 1_000 },
  },
] as const
const RETIRED_STORED_PREFERENCES = [
  {
    label: "requireSignature",
    value: { requireSignature: true },
  },
  {
    label: "defaultPqProfile",
    value: { defaultPqProfile: "balanced" },
  },
  {
    label: "the unsigned UI algorithm",
    value: { defaultAlgorithm: "MLKEM1024_A256GCM" },
  },
] as const

afterEach(async () => {
  await deleteEntireDatabase()
})

const CURRENT_STORES = [
  STORE_APP_METADATA,
  STORE_KEYS,
  STORE_PQ_IDENTITIES,
  STORE_PQ_PUBLIC_BUNDLES,
  STORE_PREFERENCES,
].sort()

describe("database creation", () => {
  it("fresh-creates only the current stores and reopens without rebuilding", async () => {
    const database = await getDb()
    expect(database.version).toBe(DB_VERSION)
    expect(Array.from(database.objectStoreNames).sort()).toEqual(CURRENT_STORES)
    const keyTx = database.transaction(STORE_KEYS)
    expect(Array.from(keyTx.store.indexNames).sort()).toEqual([
      "by-fingerprint",
    ])
    const identities = database.transaction(STORE_PQ_IDENTITIES).store
    expect(Array.from(identities.indexNames).sort()).toEqual([
      "by-kemKeyId",
      "by-signingKeyId",
    ])
    expect(identities.index("by-kemKeyId").unique).toBe(true)
    expect(identities.index("by-signingKeyId").unique).toBe(true)
    const bundles = database.transaction(STORE_PQ_PUBLIC_BUNDLES).store
    expect(Array.from(bundles.indexNames).sort()).toEqual([
      "by-kemKeyId",
      "by-signingKeyId",
    ])
    expect(bundles.index("by-kemKeyId").unique).toBe(true)
    expect(bundles.index("by-signingKeyId").unique).toBe(true)

    const record = await createSymmetricKeyRecord("再オープン", NOW)
    await saveKeyRecord(record)
    closeDb()
    expect((await getDb()).version).toBe(DB_VERSION)
    expect((await getKeyRecord(record.id))?.fingerprint).toBe(record.fingerprint)
  })

  it("upgrades a pre-existing v2 DB by wiping stores and creating the current schema", async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("qr-crypt", 2)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains("legacyDummyStore")) {
          db.createObjectStore("legacyDummyStore", { keyPath: "id" })
        }
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
      request.onerror = () => reject(request.error ?? new Error("open v2 failed"))
      request.onblocked = () => reject(new Error("open v2 blocked"))
    })

    const database = await getDb()
    expect(database.version).toBe(DB_VERSION)
    expect(Array.from(database.objectStoreNames).sort()).toEqual(CURRENT_STORES)
    const bundles = database.transaction(STORE_PQ_PUBLIC_BUNDLES).store
    expect(Array.from(bundles.indexNames).sort()).toEqual([
      "by-kemKeyId",
      "by-signingKeyId",
    ])
    expect(bundles.index("by-kemKeyId").unique).toBe(true)
    expect(bundles.index("by-signingKeyId").unique).toBe(true)
  })

  it("resets a seeded v4 database to empty v5 stores, v2 PQ rows included", async () => {
    // v4 had these same five stores; one row each, sensitive and otherwise.
    const v4Rows = {
      [STORE_KEYS]: { id: "v4-symmetric-key", fingerprint: "a".repeat(64) },
      [STORE_PREFERENCES]: {
        key: "preferences",
        value: { defaultAlgorithm: "MLKEM1024_MLDSA87_A256GCM", wipeOnOnline: false },
      },
      [STORE_APP_METADATA]: {
        key: "deployment-verdict",
        value: { status: "pass", failedFields: [], checkedAt: NOW },
      },
      [STORE_PQ_IDENTITIES]: {
        id: "I".repeat(22),
        kem: { algorithm: "ML-KEM-1024", keyId: "K".repeat(22) },
        signing: { algorithm: "ML-DSA-87", keyId: "S".repeat(22) },
      },
      [STORE_PQ_PUBLIC_BUNDLES]: {
        recordId: "R".repeat(22),
        kem: { algorithm: "ML-KEM-1024", keyId: "Q".repeat(22) },
        signing: { algorithm: "ML-DSA-87", keyId: "T".repeat(22) },
      },
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("qr-crypt", 4)
      request.onupgradeneeded = () => {
        const db = request.result
        db.createObjectStore(STORE_KEYS, { keyPath: "id" })
        db.createObjectStore(STORE_PREFERENCES, { keyPath: "key" })
        db.createObjectStore(STORE_APP_METADATA, { keyPath: "key" })
        db.createObjectStore(STORE_PQ_IDENTITIES, { keyPath: "id" })
        db.createObjectStore(STORE_PQ_PUBLIC_BUNDLES, { keyPath: "recordId" })
        for (const [store, row] of Object.entries(v4Rows)) {
          request.transaction!.objectStore(store).add(row)
        }
      }
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
      request.onerror = () => reject(request.error ?? new Error("open v4 failed"))
      request.onblocked = () => reject(new Error("open v4 blocked"))
    })

    const database = await getDb()
    expect(database.version).toBe(5)
    expect(Array.from(database.objectStoreNames).sort()).toEqual(CURRENT_STORES)
    for (const store of [
      STORE_KEYS,
      STORE_PREFERENCES,
      STORE_APP_METADATA,
      STORE_PQ_IDENTITIES,
      STORE_PQ_PUBLIC_BUNDLES,
    ] as const) {
      expect(await database.count(store)).toBe(0)
    }
    // Nothing survives, so boot sees a clean origin with default preferences.
    const snapshot = await readBootDecision()
    expect(snapshot).toMatchObject({
      cleanOrigin: "confirmed-clean",
      sensitiveDataExists: false,
      preferencesReadFailed: false,
      wipeOnOnline: true,
    })
    expect(snapshot).not.toHaveProperty("deploymentVerdict")
  })
})

describe("v3 post-quantum rows", () => {
  it("round-trip at their v3 sizes and cannot reuse a stored KEM or signing key ID", async () => {
    const { identity } = await fixedIdentity()
    const bundle = publicRecord(identity, NOW)
    expect([
      identity.kem.publicKey.byteLength,
      identity.kem.encryptedMlKemSeed.ciphertext.byteLength,
      identity.kem.encryptedHqcSeed.ciphertext.byteLength,
      identity.signing.publicKey.byteLength,
      identity.signing.encryptedSeed.ciphertext.byteLength,
      bundle.kem.publicKey.byteLength,
      bundle.signing.publicKey.byteLength,
    ]).toEqual([8_805, 80, 48, 64, 112, 8_805, 64])

    await saveIdentity(identity)
    await saveBundle(bundle)
    expect(await getIdentity(identity.id)).toEqual(identity)
    expect(await findIdentityByKemKeyId(identity.kem.keyId)).toEqual(identity)
    expect(await getBundle(bundle.recordId)).toEqual(bundle)
    expect(await findBundleBySigningKeyId(bundle.signing.keyId)).toEqual(bundle)

    // A fresh primary key carrying one stored key ID must hit the unique index.
    const database = await getDb()
    for (const [kemKeyId, signingKeyId] of [
      [identity.kem.keyId, generateKeyId()],
      [generateKeyId(), identity.signing.keyId],
    ] as const) {
      await expect(
        database.add(STORE_PQ_IDENTITIES, {
          ...identity,
          id: generateKeyId(),
          kem: { ...identity.kem, keyId: kemKeyId },
          signing: { ...identity.signing, keyId: signingKeyId },
        }),
      ).rejects.toMatchObject({ name: "ConstraintError" })
      await expect(
        database.add(STORE_PQ_PUBLIC_BUNDLES, {
          ...bundle,
          recordId: generateKeyId(),
          kem: { ...bundle.kem, keyId: kemKeyId },
          signing: { ...bundle.signing, keyId: signingKeyId },
        }),
      ).rejects.toMatchObject({ name: "ConstraintError" })
    }
    expect(await database.count(STORE_PQ_IDENTITIES)).toBe(1)
    expect(await database.count(STORE_PQ_PUBLIC_BUNDLES)).toBe(1)
  })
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

describe("key repository", () => {
  it("admits only symmetric stored-key records at the type boundary", () => {
    type HasRetiredKind =
      Exclude<StoredKeyRecord["kind"], "symmetric"> extends never ? false : true
    const hasRetiredKind: HasRetiredKind = false

    expect(hasRetiredKind).toBe(false)
  })

  it("supports ordered listing, CRUD, atomic usage increments, and CryptoKey reuse after reopen", async () => {
    const first = await createSymmetricKeyRecord("鍵A", NOW)
    const second = await createSymmetricKeyRecord("鍵B", NOW + 1)
    await saveKeyRecord(first)
    await saveKeyRecord(second)
    expect((await listKeyRecords()).map((record) => record.id)).toEqual([
      second.id,
      first.id,
    ])
    expect(await getKeyRecord(first.id)).toMatchObject({
      id: first.id,
      fingerprint: first.fingerprint,
    })
    await renameKeyRecord(first.id, " 鍵A改 ")
    await Promise.all(Array.from({ length: 5 }, () => markKeyUsed(first.id, NOW + 2)))
    const used = await getKeyRecord(first.id)
    expect(used?.name).toBe("鍵A改")
    expect(used?.useCount).toBe(5)
    expect(used?.lastUsedAt).toBe(NOW + 2)

    const beforeClose = await sealSymMessage({
      record: first,
      plaintext: utf8ToBytes("再起動後"),
      now: NOW + 3,
    })
    closeDb()
    const restored = await getKeyRecord(first.id)
    expect(restored?.symmetricKey).toBeDefined()
    expect(
      await openSymMessage({
        record: restored!,
        envelope: beforeClose,
      }),
    ).toEqual(utf8ToBytes("再起動後"))

    await deleteKeyRecord(second.id)
    expect(await getKeyRecord(second.id)).toBeUndefined()
    await clearAllKeys()
    expect(await listKeyRecords()).toEqual([])
  })

  it("rejects duplicate fingerprints and isolates malformed persisted records", async () => {
    const valid = await createSymmetricKeyRecord("元鍵", NOW)
    await saveKeyRecord(valid)
    const duplicate: StoredKeyRecord = {
      ...valid,
      id: generateKeyId(),
      name: "複製",
    }
    await expect(saveKeyRecord(duplicate)).rejects.toMatchObject({
      code: "DUPLICATE_KEY",
    })

    await clearAllKeys()
    const raceA = { ...valid, id: generateKeyId(), name: "競合A" }
    const raceB = { ...valid, id: generateKeyId(), name: "競合B" }
    const settled = await Promise.allSettled([saveKeyRecord(raceA), saveKeyRecord(raceB)])
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(settled.find((result) => result.status === "rejected")).toMatchObject({
      status: "rejected",
      reason: { code: "DUPLICATE_KEY" },
    })

    const malformed = {
      ...valid,
      id: generateKeyId(),
      fingerprint: "f".repeat(64),
      algorithm: "AES-ECB",
    } as unknown as StoredKeyRecord
    await (await getDb()).add(STORE_KEYS, malformed)
    expect((await listKeyRecords()).map((record) => record.id)).not.toContain(
      malformed.id,
    )
    await expect(getKeyRecord(malformed.id)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    })
  })

  it("takes the sensitive-write lock before saving a key record", async () => {
    const record = await createSymmetricKeyRecord("locked save", NOW)
    await assertRunsAfterExclusiveLock(() => saveKeyRecord(record))
    expect(await getKeyRecord(record.id)).toMatchObject({ id: record.id })
  })

  it("silently omits a legacy RSA row from the key list without repairing it", async () => {
    const legacyRow = await legacyRsaRecord()
    const database = await getDb()
    await database.add(STORE_KEYS, legacyRow as never)

    const listed = await listKeyRecords()
    const persisted = await database.get(STORE_KEYS, LEGACY_RSA_ID)

    expect({
      listedNames: listed.map(({ name }) => name),
      storedRows: await database.count(STORE_KEYS),
      persistedKind: (persisted as { kind?: unknown } | undefined)?.kind,
      persistedAlgorithm: (persisted as { algorithm?: unknown } | undefined)?.algorithm,
    }).toEqual({
      listedNames: [],
      storedRows: 1,
      persistedKind: "rsa-key-pair",
      persistedAlgorithm: "RSA-OAEP-3072",
    })
  })
})

describe("symmetric key rotation persistence", () => {
  it("stores the successor and rotated predecessor together", async () => {
    const current = await createSymmetricKeyRecord("persisted lineage", NOW)
    await saveKeyRecord(current)
    const rotation = await rotateSymmetricKeyRecord(current, NOW + 1)

    await saveSymmetricRotation(rotation)

    expect(await getKeyRecord(rotation.previous.id)).toMatchObject({
      id: current.id,
      fingerprint: current.fingerprint,
      status: "rotated",
      rotatedAt: NOW + 1,
    })
    expect(await getKeyRecord(rotation.next.id)).toMatchObject({
      id: rotation.next.id,
      fingerprint: rotation.next.fingerprint,
      status: "active",
      rotatedFromId: current.id,
      createdAt: NOW + 1,
    })
    expect(await listKeyRecords()).toHaveLength(2)
    expect(await getActiveKeyRecord(rotation.previous.id)).toBeUndefined()
    expect(await getActiveKeyRecord(rotation.next.id)).toMatchObject({
      id: rotation.next.id,
      status: "active",
    })
  })

  it("keeps a concurrent rename and use count when rotating a symmetric key", async () => {
    const current = await createSymmetricKeyRecord("before rename", NOW)
    await saveKeyRecord(current)
    // The caller's snapshot is taken before key generation; another tab writes
    // while that generation is still running.
    const rotation = await rotateSymmetricKeyRecord(current, NOW + 1)
    await renameKeyRecord(current.id, "after rename")
    await markKeyUsed(current.id, NOW + 2)

    await saveSymmetricRotation(rotation)

    const previous = await getKeyRecord(current.id)
    expect(previous?.name).toBe("after rename")
    expect(previous?.useCount).toBe(1)
    expect(previous?.lastUsedAt).toBe(NOW + 2)
    expect(previous?.status).toBe("rotated")
    expect(previous?.rotatedAt).toBe(NOW + 1)

    const next = await getKeyRecord(rotation.next.id)
    expect(next?.name).toBe("after rename")
    expect(next?.status).toBe("active")
    expect(next?.useCount).toBe(0)
  })

  it("commits exactly one of two rotations derived from the same stale row", async () => {
    const current = await createSymmetricKeyRecord("competing rotations", NOW)
    await saveKeyRecord(current)
    const rotations = await Promise.all([
      rotateSymmetricKeyRecord(current, NOW + 1),
      rotateSymmetricKeyRecord(current, NOW + 1),
    ])

    const settled = await Promise.allSettled(
      rotations.map((rotation) => saveSymmetricRotation(rotation)),
    )

    expect(settled.filter(({ status }) => status === "fulfilled")).toHaveLength(1)
    expect(settled.find(({ status }) => status === "rejected")).toMatchObject({
      status: "rejected",
      reason: { code: "STORAGE_FAILED", message: "STORAGE_FAILED" },
    })
    const stored = await listKeyRecords()
    const active = stored.filter(({ status }) => status === "active")
    expect(stored).toHaveLength(2)
    expect(active).toHaveLength(1)
    expect(rotations.map(({ next }) => next.id)).toContain(active[0]?.id)
    expect(stored.filter(({ status }) => status === "rotated")).toMatchObject([
      { id: current.id, fingerprint: current.fingerprint },
    ])
  })

  it("rejects a stale predecessor already rotated in storage without partial writes", async () => {
    const current = await createSymmetricKeyRecord("stale predecessor", NOW)
    await saveKeyRecord(current)
    const committed = await rotateSymmetricKeyRecord(current, NOW + 1)
    const stale = await rotateSymmetricKeyRecord(current, NOW + 2)
    await saveSymmetricRotation(committed)
    const before = (await listKeyRecords()).map(
      ({ id, fingerprint, status, rotatedFromId, rotatedAt }) => ({
        id,
        fingerprint,
        status,
        rotatedFromId,
        rotatedAt,
      }),
    )

    await expect(saveSymmetricRotation(stale)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      message: "STORAGE_FAILED",
    })

    expect(
      (await listKeyRecords()).map(
        ({ id, fingerprint, status, rotatedFromId, rotatedAt }) => ({
          id,
          fingerprint,
          status,
          rotatedFromId,
          rotatedAt,
        }),
      ),
    ).toEqual(before)
    expect(await getKeyRecord(stale.next.id)).toBeUndefined()
  })

  it("rolls back the predecessor write when adding the successor fails", async () => {
    const current = await createSymmetricKeyRecord("atomic rollback", NOW)
    await saveKeyRecord(current)
    const rotation = await rotateSymmetricKeyRecord(current, NOW + 1)
    const fingerprintConflict: StoredKeyRecord = {
      ...rotation.next,
      id: generateKeyId(),
      name: "conflicting successor fingerprint",
      rotatedFromId: undefined,
    }
    await saveKeyRecord(fingerprintConflict)

    await expect(saveSymmetricRotation(rotation)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
      message: "STORAGE_FAILED",
    })

    expect(await getKeyRecord(current.id)).toMatchObject({
      status: "active",
      rotatedAt: undefined,
    })
    expect(await getKeyRecord(rotation.next.id)).toBeUndefined()
    expect(await getKeyRecord(fingerprintConflict.id)).toMatchObject({
      status: "active",
      fingerprint: rotation.next.fingerprint,
    })
  })

  it("takes the sensitive-write lock before saving a rotation", async () => {
    const current = await createSymmetricKeyRecord("locked rotation", NOW)
    await saveKeyRecord(current)
    const rotation = await rotateSymmetricKeyRecord(current, NOW + 1)

    await assertRunsAfterExclusiveLock(() => saveSymmetricRotation(rotation))

    expect(await getKeyRecord(rotation.next.id)).toMatchObject({ status: "active" })
  })
})

describe("preferences and plaintext non-persistence", () => {
  it("uses env defaults and validates persisted updates", async () => {
    expect(await getPreferences()).toMatchObject({
      defaultAlgorithm: env.defaultAlgorithm,
      autoClearPlaintextAfterEncrypt: true,
      backgroundClearEnabled: true,
      frameBytes: DEFAULT_GENERATED_DISPLAY_PAIR.frameBytes,
      frameIntervalMs: DEFAULT_GENERATED_DISPLAY_PAIR.frameIntervalMs,
    })
    expect(
      await updatePreferences({
        defaultAlgorithm: "MLKEM1024_HQC256_SLHDSA256F_A256GCM",
        autoClearPlaintextAfterEncrypt: false,
        backgroundClearEnabled: false,
      }),
    ).toMatchObject({
      defaultAlgorithm: "MLKEM1024_HQC256_SLHDSA256F_A256GCM",
      autoClearPlaintextAfterEncrypt: false,
      backgroundClearEnabled: false,
    })
    await expect(
      updatePreferences({
        backgroundClearEnabled: "invalid" as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: "STORAGE_FAILED" })
    await (
      await getDb()
    ).put(STORE_PREFERENCES, {
      key: "preferences",
      value: { backgroundClearSeconds: 12 },
    })
    const migrated = await getPreferences()
    expect(migrated).toMatchObject({
      defaultAlgorithm: env.defaultAlgorithm,
      autoClearPlaintextAfterEncrypt: true,
      backgroundClearEnabled: true,
    })
    expect(migrated).not.toHaveProperty("backgroundClearSeconds")
  })

  it("writes only one complete generated-display pair atomically", async () => {
    await expect(
      updatePreferences(COMPATIBLE_GENERATED_DISPLAY_PAIR),
    ).resolves.toMatchObject(COMPATIBLE_GENERATED_DISPLAY_PAIR)
    await expect(
      updatePreferences(DEFAULT_GENERATED_DISPLAY_PAIR),
    ).resolves.toMatchObject(DEFAULT_GENERATED_DISPLAY_PAIR)

    for (const patch of [
      { frameBytes: COMPATIBLE_GENERATED_DISPLAY_PAIR.frameBytes },
      { frameIntervalMs: COMPATIBLE_GENERATED_DISPLAY_PAIR.frameIntervalMs },
      {
        frameBytes: DEFAULT_GENERATED_DISPLAY_PAIR.frameBytes,
        frameIntervalMs: COMPATIBLE_GENERATED_DISPLAY_PAIR.frameIntervalMs,
      },
      {
        frameBytes: COMPATIBLE_GENERATED_DISPLAY_PAIR.frameBytes,
        frameIntervalMs: DEFAULT_GENERATED_DISPLAY_PAIR.frameIntervalMs,
      },
    ]) {
      await expect(updatePreferences(patch)).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      })
    }
  })

  it.each(RETIRED_STORED_PREFERENCES)(
    "ignores stored $label and merges every remaining value over current defaults",
    async ({ value }) => {
      const database = await getDb()
      await database.put(STORE_PREFERENCES, {
        key: "preferences",
        value: {
          ...value,
          wipeOnOnline: false,
        },
      })

      const preferences = await getPreferences()
      expect(preferences).toEqual({
        ...defaultPreferences(),
        wipeOnOnline: false,
      })
      expect(preferences).not.toHaveProperty("requireSignature")
      expect(preferences).not.toHaveProperty("defaultPqProfile")
    },
  )

  it.each(["RSA-HYBRID", "MLKEM1024_MLDSA87_A256GCM"] as const)(
    "reads a same-version %s row as A256GCM, keeps boot's wipeOnOnline=false, and refuses to write it",
    async (retired) => {
      const database = await getDb()
      await database.put(STORE_KEYS, { id: "confirmed-sensitive-row" } as never)
      const stored = {
        key: "preferences",
        value: { defaultAlgorithm: retired, wipeOnOnline: false },
      }
      await database.put(STORE_PREFERENCES, stored)

      await expect(getPreferences()).resolves.toMatchObject({
        defaultAlgorithm: "A256GCM",
        wipeOnOnline: false,
      })
      await expect(readBootDecision()).resolves.toMatchObject({
        preferencesReadFailed: false,
        sensitiveDataExists: true,
        wipeOnOnline: false,
      })
      await expect(
        updatePreferences({ defaultAlgorithm: retired as never }),
      ).rejects.toMatchObject({ code: "STORAGE_FAILED" })
      expect(await database.get(STORE_PREFERENCES, "preferences")).toEqual(stored)
    },
  )

  it("keeps a stored v3 PQ default boot-readable with wipeOnOnline=false", async () => {
    const database = await getDb()
    await database.put(STORE_KEYS, { id: "confirmed-sensitive-row" } as never)
    await updatePreferences({
      defaultAlgorithm: "MLKEM1024_HQC256_SLHDSA256F_A256GCM",
      wipeOnOnline: false,
    })

    await expect(getPreferences()).resolves.toMatchObject({
      defaultAlgorithm: "MLKEM1024_HQC256_SLHDSA256F_A256GCM",
      wipeOnOnline: false,
    })
    await expect(readBootDecision()).resolves.toMatchObject({
      preferencesReadFailed: false,
      sensitiveDataExists: true,
      wipeOnOnline: false,
    })
  })

  it.each(HISTORICAL_DISPLAY_ROWS)(
    "canonicalizes $label to the default pair without endangering sensitive data",
    async ({ value }) => {
      const database = await getDb()
      await database.put(STORE_KEYS, { id: "confirmed-sensitive-row" } as never)
      await database.put(STORE_PREFERENCES, {
        key: "preferences",
        value: {
          ...value,
          wipeOnOnline: false,
        },
      })

      await expect(readBootDecision()).resolves.toMatchObject({
        preferencesReadFailed: false,
        sensitiveDataExists: true,
        wipeOnOnline: false,
      })
      await expect(getPreferences()).resolves.toMatchObject({
        ...DEFAULT_GENERATED_DISPLAY_PAIR,
        wipeOnOnline: false,
      })
      await expect(
        updatePreferences({ backgroundClearEnabled: false }),
      ).resolves.toMatchObject({
        ...DEFAULT_GENERATED_DISPLAY_PAIR,
        backgroundClearEnabled: false,
        wipeOnOnline: false,
      })
      expect(await database.count(STORE_KEYS)).toBe(1)
    },
  )

  it.each([99, 1_001] as const)(
    "fails closed for stored frameBytes=%i outside the boot-readable range",
    async (frameBytes) => {
      const database = await getDb()
      await database.put(STORE_KEYS, { id: "confirmed-sensitive-row" } as never)
      await database.put(STORE_PREFERENCES, {
        key: "preferences",
        value: { frameBytes, wipeOnOnline: false },
      })

      await expect(getPreferences()).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      })
      await expect(readBootDecision()).resolves.toMatchObject({
        preferencesReadFailed: true,
        sensitiveDataExists: true,
        wipeOnOnline: true,
      })
    },
  )

  it.each([149, 3_001] as const)(
    "fails closed for stored frameIntervalMs=%i outside the boot-readable range",
    async (frameIntervalMs) => {
      const database = await getDb()
      await database.put(STORE_KEYS, { id: "confirmed-sensitive-row" } as never)
      await database.put(STORE_PREFERENCES, {
        key: "preferences",
        value: { frameIntervalMs, wipeOnOnline: false },
      })

      await expect(getPreferences()).rejects.toMatchObject({
        code: "STORAGE_FAILED",
      })
      await expect(readBootDecision()).resolves.toMatchObject({
        preferencesReadFailed: true,
        sensitiveDataExists: true,
        wipeOnOnline: true,
      })
    },
  )

  it.each([
    ["MLKEM768_A256GCM", { defaultAlgorithm: "MLKEM768_A256GCM" }],
    [
      "MLKEM768_MLDSA65_A256GCM",
      { defaultAlgorithm: "MLKEM768_MLDSA65_A256GCM" },
    ],
    ["MLKEM1024_A256GCM", { defaultAlgorithm: "MLKEM1024_A256GCM" }],
    ["requireSignature", { requireSignature: true }],
    ["defaultPqProfile=balanced", { defaultPqProfile: "balanced" }],
    ["defaultPqProfile=maximum", { defaultPqProfile: "maximum" }],
  ] as const)("rejects removed preference %s through updates", async (_label, patch) => {
    await expect(updatePreferences(patch as never)).rejects.toMatchObject({
      code: "STORAGE_FAILED",
    })
  })

  it("never persists plaintext and has no QR artifact store", async () => {
    const secret = "秘密テキストXYZ-検査用"
    const plaintext = utf8ToBytes(secret)
    const aesRecord = await createSymmetricKeyRecord("AES保管", NOW)
    await saveKeyRecord(aesRecord)
    await sealSymMessage({
      record: aesRecord,
      plaintext,
      now: NOW + 2,
    })

    const needles = [
      secret,
      btoa(String.fromCharCode(...plaintext)),
      toBase64Url(plaintext),
      bytesToHex(plaintext),
    ]
    const seen = new WeakSet<object>()
    const inspect = (value: unknown): void => {
      if (typeof value === "string") {
        for (const needle of needles) expect(value).not.toContain(needle)
        return
      }
      if (value instanceof Uint8Array) {
        const representations = [
          toBase64Url(value),
          bytesToHex(value),
          btoa(String.fromCharCode(...value)),
        ]
        for (const representation of representations) {
          for (const needle of needles) expect(representation).not.toContain(needle)
        }
        return
      }
      if (typeof value !== "object" || value === null || seen.has(value)) return
      seen.add(value)
      for (const nested of Object.values(value)) inspect(nested)
    }
    const database = await getDb()
    for (const store of [
      STORE_KEYS,
      STORE_PREFERENCES,
      STORE_APP_METADATA,
      STORE_PQ_IDENTITIES,
      STORE_PQ_PUBLIC_BUNDLES,
    ] as const) {
      for (const record of await database.getAll(store)) inspect(record)
    }
  })
})
