import { afterEach, describe, expect, it, vi } from "vitest"
import { decryptPqMessage } from "@/crypto/pq/decrypt-orchestrator"
import { decodeSignedMessageV3, encodeSignedMessageV3 } from "@/crypto/pq/canonical-cbor"
import type { PqCryptoClient, PqWorkerOperation } from "@/crypto/pq/worker-client"
import { dropVaultKeyCache, getOrCreateVaultKey } from "@/crypto/vault/vault-key"
import { closeDb, deleteEntireDatabase } from "@/storage/database"
import { toBase64Url } from "@/lib/base64url"
import type { PostQuantumIdentity, PqMessageEnvelopeV3 } from "@/schemas/domain"
import { readHqc5WasmBytes } from "../helpers/hqc-node"
import { createInProcessPqClient } from "../setup/pq-in-process-client"

const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
// Every encryption signs with SLH-DSA-SHA2-256f.
const TIMEOUT_MS = 30_000
const clients = new Set<PqCryptoClient>()

function keyId(fill: number): string {
  return toBase64Url(new Uint8Array(16).fill(fill))
}

function client(): PqCryptoClient {
  const value = createInProcessPqClient()
  clients.add(value)
  return value
}

async function identity(
  pq: PqCryptoClient,
  fill: number,
): Promise<{ identity: PostQuantumIdentity; vaultKey: CryptoKey }> {
  const vaultKey = await getOrCreateVaultKey()
  const identityId = keyId(fill)
  const kemKeyId = keyId(fill + 1)
  const signingKeyId = keyId(fill + 2)
  const generated = await pq.generateIdentityKeys({
    profile: "maximum",
    vaultKey,
    identityId,
    kemKeyId,
    signingKeyId,
  })
  return {
    vaultKey,
    identity: {
      id: identityId,
      name: `identity-${fill}`,
      profile: "maximum",
      kem: {
        algorithm: "ML-KEM-1024+HQC-256",
        keyId: kemKeyId,
        publicKey: generated.kem.publicKey,
        encryptedMlKemSeed: generated.kem.encryptedMlKemSeed,
        encryptedHqcSeed: generated.kem.encryptedHqcSeed,
        fingerprint: "test-kem",
      },
      signing: {
        algorithm: "SLH-DSA-SHA2-256f",
        keyId: signingKeyId,
        publicKey: generated.signing.publicKey,
        encryptedSeed: generated.signing.encryptedSeed,
        fingerprint: "test-slh-dsa",
      },
      identityFingerprint: "test-identity",
      status: "active",
      createdAt: 1_700_000_000_000,
    },
  }
}

function seal(
  pq: PqCryptoClient,
  generated: { identity: PostQuantumIdentity; vaultKey: CryptoKey },
  text: string,
  overrides: {
    storedPublicKey?: Uint8Array
    messageId?: Uint8Array
    createdAt?: number
  } = {},
): Promise<PqMessageEnvelopeV3> {
  return pq.encryptPqMessage({
    suite: SUITE,
    recipientKemKeyId: generated.identity.kem.keyId,
    recipientKemPublicKey: generated.identity.kem.publicKey,
    plaintext: new TextEncoder().encode(text),
    messageId: overrides.messageId ?? new Uint8Array(16).fill(0x12),
    createdAt: overrides.createdAt ?? 1_700_000_000_001,
    sign: {
      senderSigningKeyId: generated.identity.signing.keyId,
      algorithm: generated.identity.signing.algorithm,
      vaultKey: generated.vaultKey,
      identityId: generated.identity.id,
      encryptedSeed: generated.identity.signing.encryptedSeed,
      storedPublicKey: overrides.storedPublicKey ?? generated.identity.signing.publicKey,
    },
  })
}

function recipient(
  generated: { identity: PostQuantumIdentity; vaultKey: CryptoKey },
  storedKemPublicKey = generated.identity.kem.publicKey,
) {
  return {
    identityId: generated.identity.id,
    kemAlgorithm: generated.identity.kem.algorithm,
    kemKeyId: generated.identity.kem.keyId,
    encryptedMlKemSeed: generated.identity.kem.encryptedMlKemSeed,
    encryptedHqcSeed: generated.identity.kem.encryptedHqcSeed,
    storedKemPublicKey,
    vaultKey: generated.vaultKey,
  }
}

afterEach(async () => {
  for (const pq of clients) pq.dispose()
  clients.clear()
  dropVaultKeyCache()
  closeDb()
  await deleteEntireDatabase()
})

describe("in-process PQ Worker handler", () => {
  it("rejects balanced identity generation before cryptography", async () => {
    const pq = client()
    await expect(
      pq.generateIdentityKeys({
        profile: "balanced" as never,
        vaultKey: await getOrCreateVaultKey(),
        identityId: keyId(1),
        kemKeyId: keyId(2),
        signingKeyId: keyId(3),
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_ALGORITHM" })
  })

  it(
    "generates a composite KEM key and three independently sealed seeds",
    async () => {
      const pq = client()
      const generated = await identity(pq, 1)
      expect(generated.identity.kem.publicKey).toHaveLength(8_805)
      expect(generated.identity.signing.publicKey).toHaveLength(64)
      expect(generated.identity.kem.encryptedMlKemSeed.ciphertext).toHaveLength(80)
      expect(generated.identity.kem.encryptedHqcSeed.ciphertext).toHaveLength(48)
      expect(generated.identity.signing.encryptedSeed.ciphertext).toHaveLength(112)
      const ivs = [
        generated.identity.kem.encryptedMlKemSeed.iv,
        generated.identity.kem.encryptedHqcSeed.iv,
        generated.identity.signing.encryptedSeed.iv,
      ].map((iv) => iv.join())
      expect(new Set(ivs).size).toBe(3)
    },
    TIMEOUT_MS,
  )

  it.each([
    ["ML-KEM-1024", 0],
    ["HQC-256", 1_568 + 100],
  ])(
    "rejects a tampered stored %s public-key half before opening",
    async (_label, index) => {
      const pq = client()
      const generated = await identity(pq, 11)
      const envelope = await seal(pq, generated, "KEM key binding")
      const replacedPublicKey = Uint8Array.from(generated.identity.kem.publicKey)
      replacedPublicKey[index] = replacedPublicKey[index]! ^ 1
      await expect(
        pq.openPqEnvelope({
          envelope,
          recipient: recipient(generated, replacedPublicKey),
        }),
      ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
    },
    TIMEOUT_MS,
  )

  it(
    "rejects a tampered stored signing key before encryption",
    async () => {
      const pq = client()
      const generated = await identity(pq, 21)
      const replacedPublicKey = Uint8Array.from(generated.identity.signing.publicKey)
      replacedPublicKey[0] = replacedPublicKey[0]! ^ 1
      await expect(
        seal(pq, generated, "signing key binding", {
          storedPublicKey: replacedPublicKey,
        }),
      ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })
    },
    TIMEOUT_MS,
  )

  it(
    "runs sign-then-encrypt and releases plaintext only after verification",
    async () => {
      const pq = client()
      const generated = await identity(pq, 41)
      const plaintext = new TextEncoder().encode("signed worker round trip")
      const messageId = new Uint8Array(16).fill(0x42)
      const createdAt = 1_700_000_000_002
      const envelope = await seal(pq, generated, "signed worker round trip", {
        messageId,
        createdAt,
      })
      expect(envelope).toMatchObject({ version: 3, type: "pq-message-v3", suite: SUITE })
      expect(envelope.kemCiphertext).toHaveLength(15_989)
      const opened = await pq.openPqEnvelope({
        envelope,
        recipient: recipient(generated),
      })
      expect(opened.kind).toBe("signed")
      expect("plaintext" in opened).toBe(false)
      if (opened.kind !== "signed") throw new Error("expected signed result")
      expect(opened.signatureAlgorithm).toBe("SLH-DSA-SHA2-256f")
      const verified = await pq.verifySignedMessage({
        signedMessageBytes: opened.signedMessageBytes,
        senderPublicKey: generated.identity.signing.publicKey,
        algorithm: generated.identity.signing.algorithm,
        recipientKemPublicKey: generated.identity.kem.publicKey,
      })
      expect(verified).toEqual({
        valid: true,
        plaintext,
        messageId,
        createdAt,
      })

      const result = await decryptPqMessage({
        client: pq,
        envelope,
        recipient: generated.identity,
        vaultKey: generated.vaultKey,
        resolveSigningKey: async (id) =>
          id === generated.identity.signing.keyId
            ? {
                algorithm: generated.identity.signing.algorithm,
                publicKey: generated.identity.signing.publicKey,
                revoked: false,
              }
            : undefined,
      })
      expect(result).toEqual({
        kind: "signed-valid",
        plaintext,
        messageId,
        createdAt,
        senderSigningKeyId: generated.identity.signing.keyId,
      })
    },
    TIMEOUT_MS,
  )

  it(
    "returns no plaintext for a tampered signed message",
    async () => {
      const pq = client()
      const generated = await identity(pq, 71)
      const envelope = await seal(pq, generated, "never expose on invalid signature")
      const opened = await pq.openPqEnvelope({
        envelope,
        recipient: recipient(generated),
      })
      if (opened.kind !== "signed") throw new Error("expected signed result")
      const signed = decodeSignedMessageV3(opened.signedMessageBytes)
      signed.signature.value[0] = signed.signature.value[0]! ^ 1
      const tamperedBytes = encodeSignedMessageV3(signed)
      const result = await pq.verifySignedMessage({
        signedMessageBytes: tamperedBytes,
        senderPublicKey: generated.identity.signing.publicKey,
        algorithm: generated.identity.signing.algorithm,
        recipientKemPublicKey: generated.identity.kem.publicKey,
      })
      expect(result).toEqual({ valid: false })
      expect("plaintext" in result).toBe(false)
    },
    TIMEOUT_MS,
  )
})

// Review Focus #2 and #4. Each scenario imports a fresh Worker module, so its
// once-per-Worker provider latch starts empty, and feeds it an engine that cannot
// start. Every operation must then answer WORKER_UNAVAILABLE, verifySignedMessage
// included (its own catch must never see the failure), and the engine must never be
// retried.
describe("latched provider start-up failure", () => {
  // RC[0] || RC[1] of FIPS 202 Keccak-f[1600], little-endian as fips202.c stores them.
  const KECCAK_RC0_RC1 = new Uint8Array([
    0x01, 0, 0, 0, 0, 0, 0, 0, 0x82, 0x80, 0, 0, 0, 0, 0, 0,
  ])
  // (module (import "m" "f" (func))): a valid module that declares one import.
  const ONE_IMPORT = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x02, 0x07, 0x01, 0x01, 0x6d, 0x01, 0x66, 0x00, 0x00,
  ])

  async function keccakBitFlipped(): Promise<ArrayBuffer> {
    const wasm = Buffer.from(await readHqc5WasmBytes())
    const offset = wasm.indexOf(KECCAK_RC0_RC1)
    expect(offset).toBeGreaterThanOrEqual(0)
    expect(wasm.indexOf(KECCAK_RC0_RC1, offset + 1)).toBe(-1)
    wasm[offset + 8] = wasm[offset + 8]! ^ 1 // RC[1]: 0x8082 -> 0x8083
    return Uint8Array.from(wasm).buffer
  }

  async function requests(): Promise<
    Array<{ operation: PqWorkerOperation; payload: unknown }>
  > {
    const vaultKey = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    )
    const sealed = (seedBytes: number) => ({
      iv: new Uint8Array(12),
      ciphertext: new Uint8Array(seedBytes + 16),
    })
    return [
      {
        operation: "generateIdentityKeys",
        payload: {
          profile: "maximum",
          vaultKey,
          identityId: keyId(1),
          kemKeyId: keyId(2),
          signingKeyId: keyId(3),
        },
      },
      {
        operation: "encryptPqMessage",
        payload: {
          suite: SUITE,
          recipientKemKeyId: keyId(2),
          recipientKemPublicKey: new Uint8Array(8_805),
          plaintext: new Uint8Array([1]),
          messageId: new Uint8Array(16),
          createdAt: 1,
          sign: {
            senderSigningKeyId: keyId(3),
            algorithm: "SLH-DSA-SHA2-256f",
            vaultKey,
            identityId: keyId(1),
            encryptedSeed: sealed(96),
            storedPublicKey: new Uint8Array(64),
          },
        },
      },
      {
        operation: "openPqEnvelope",
        payload: {
          envelope: {
            version: 3,
            type: "pq-message-v3",
            suite: SUITE,
            recipientKemKeyId: keyId(2),
            kemCiphertext: new Uint8Array(15_989),
            iv: new Uint8Array(12),
            ciphertext: new Uint8Array(16),
          },
          recipient: {
            identityId: keyId(1),
            kemAlgorithm: "ML-KEM-1024+HQC-256",
            kemKeyId: keyId(2),
            encryptedMlKemSeed: sealed(64),
            encryptedHqcSeed: sealed(32),
            storedKemPublicKey: new Uint8Array(8_805),
            vaultKey,
          },
        },
      },
      {
        operation: "verifySignedMessage",
        payload: {
          signedMessageBytes: new Uint8Array([1]),
          senderPublicKey: new Uint8Array(64),
          algorithm: "SLH-DSA-SHA2-256f",
          recipientKemPublicKey: new Uint8Array(8_805),
        },
      },
    ]
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it.each([
    ["the asset fetch fails", "fetch"],
    ["hqc5.wasm declares an import", "import"],
    ["one Keccak round-constant bit flips", "keccak"],
    ["WebAssembly is blocked", "no-webassembly"],
  ] as const)(
    "answers WORKER_UNAVAILABLE to every operation when %s",
    async (_label, scenario) => {
      const load = vi.fn(async (): Promise<ArrayBuffer> => {
        if (scenario === "fetch") throw new Error("network")
        if (scenario === "import") return Uint8Array.from(ONE_IMPORT).buffer
        if (scenario === "keccak") return keccakBitFlipped()
        return Uint8Array.from(await readHqc5WasmBytes()).buffer
      })
      vi.resetModules()
      vi.doMock("@/crypto/pq/hqc5-wasm-bytes", () => ({ loadHqc5WasmBytes: load }))
      const { handlePqWorkerRequest } = await import("@/workers/pq-crypto.worker")
      // As in iOS Lockdown Mode: the Worker script runs, WebAssembly does not exist.
      if (scenario === "no-webassembly") vi.stubGlobal("WebAssembly", undefined)

      // Request validation still runs first: a retired algorithm never starts the engine.
      await expect(
        handlePqWorkerRequest({
          id: "retired",
          operation: "verifySignedMessage",
          payload: {
            signedMessageBytes: new Uint8Array([1]),
            senderPublicKey: new Uint8Array(2_592),
            algorithm: "ML-DSA-87",
          },
        }),
      ).resolves.toEqual({ id: "retired", ok: false, code: "UNSUPPORTED_ALGORITHM" })
      expect(load).not.toHaveBeenCalled()

      for (const [index, { operation, payload }] of (await requests()).entries()) {
        await expect(
          handlePqWorkerRequest({ id: `op-${index}`, operation, payload }),
        ).resolves.toEqual({ id: `op-${index}`, ok: false, code: "WORKER_UNAVAILABLE" })
      }
      expect(load).toHaveBeenCalledTimes(1)
    },
    TIMEOUT_MS,
  )
})
