import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { encodeSignedMessageV3 } from "@/crypto/pq/canonical-cbor"
import { signBody } from "@/crypto/pq/pq-signature"
import { resolveProviders, type PqProviders } from "@/crypto/pq/provider"
import { createNobleSlhDsa256f } from "@/crypto/pq/provider-noble"
import type {
  EncryptPqMessageRequest,
  OpenPqEnvelopeRequest,
  VerifySignedMessageRequest,
} from "@/crypto/pq/worker-client"
import { zeroize } from "@/crypto/pq/zeroize"
import { sha256 } from "@/lib/bytes"
import type {
  PostQuantumIdentity,
  PqMessageEnvelopeV3,
  SignedMessageBodyV3,
} from "@/schemas/domain"
import {
  handlePqWorkerRequest,
  wipeNonTransferred,
} from "@/workers/pq-crypto.worker"
import {
  FIXED_SEEDS,
  fixedIdentity,
  fixtureHqc256,
  vaultEncryptFixed,
} from "../helpers/pq-fixtures"

// The worker's providers, unfrozen and shared, so a test can spy on one call.
const shared = vi.hoisted(() => ({ providers: undefined as unknown }))
vi.mock("@/crypto/pq/provider", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/crypto/pq/provider")>()
  return {
    ...original,
    resolveProviders: (hqc256: Parameters<typeof original.resolveProviders>[0]) => {
      if (shared.providers === undefined) {
        const actual = original.resolveProviders(hqc256)
        shared.providers = {
          mlKem1024: { ...actual.mlKem1024 },
          hqc256: { ...actual.hqc256 },
          slhDsa256f: { ...actual.slhDsa256f },
        }
      }
      return shared.providers
    },
  }
})

const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const MESSAGE_ID = new Uint8Array(16).fill(0x55)
const CREATED_AT = 1_700_000_000_123
const TIMEOUT_MS = 30_000

let providers: PqProviders
let identity: PostQuantumIdentity
let vaultKey: CryptoKey

beforeAll(async () => {
  providers = resolveProviders(await fixtureHqc256())
  ;({ identity, vaultKey } = await fixedIdentity())
}, TIMEOUT_MS)

afterEach(() => vi.restoreAllMocks())

const wiped = (bytes: Uint8Array | undefined) =>
  bytes !== undefined && bytes.byteLength > 0 && bytes.every((byte) => byte === 0)

function encryptRequest(): EncryptPqMessageRequest {
  return {
    suite: SUITE,
    recipientKemKeyId: identity.kem.keyId,
    recipientKemPublicKey: Uint8Array.from(identity.kem.publicKey),
    plaintext: new TextEncoder().encode("fixed composition plaintext"),
    messageId: Uint8Array.from(MESSAGE_ID),
    createdAt: CREATED_AT,
    sign: {
      senderSigningKeyId: identity.signing.keyId,
      algorithm: "SLH-DSA-SHA2-256f",
      vaultKey,
      identityId: identity.id,
      encryptedSeed: identity.signing.encryptedSeed,
      storedPublicKey: Uint8Array.from(identity.signing.publicKey),
    },
  }
}

function openRequest(
  envelope: PqMessageEnvelopeV3,
  recipient: Partial<OpenPqEnvelopeRequest["recipient"]> = {},
): OpenPqEnvelopeRequest {
  return {
    envelope,
    recipient: {
      identityId: identity.id,
      kemAlgorithm: identity.kem.algorithm,
      kemKeyId: identity.kem.keyId,
      encryptedMlKemSeed: identity.kem.encryptedMlKemSeed,
      encryptedHqcSeed: identity.kem.encryptedHqcSeed,
      storedKemPublicKey: identity.kem.publicKey,
      vaultKey,
      ...recipient,
    },
  }
}

async function sealedEnvelope(): Promise<PqMessageEnvelopeV3> {
  const response = await handlePqWorkerRequest({
    id: "seal",
    operation: "encryptPqMessage",
    payload: encryptRequest(),
  })
  if (!response.ok) throw new Error(`seal failed: ${response.code}`)
  return response.value as PqMessageEnvelopeV3
}

async function verifySignedMessageRequest(): Promise<VerifySignedMessageRequest> {
  const slhDsa = createNobleSlhDsa256f()
  const signingKeys = slhDsa.keygen(FIXED_SEEDS.slhDsa)
  const body: SignedMessageBodyV3 = {
    version: 3,
    messageId: Uint8Array.from(MESSAGE_ID),
    createdAt: CREATED_AT,
    recipientKemKeyId: identity.kem.keyId,
    plaintext: new TextEncoder().encode("fixed composition plaintext"),
    senderSigningKeyId: identity.signing.keyId,
  }
  const signature = await signBody({
    provider: slhDsa,
    body,
    secretKey: signingKeys.secretKey,
    recipientKemPublicKey: identity.kem.publicKey,
  })
  try {
    return {
      signedMessageBytes: encodeSignedMessageV3({ body, signature }),
      senderPublicKey: Uint8Array.from(signingKeys.publicKey),
      algorithm: "SLH-DSA-SHA2-256f",
      recipientKemPublicKey: Uint8Array.from(identity.kem.publicKey),
    }
  } finally {
    zeroize(signingKeys.secretKey, body.plaintext, signature.value)
  }
}

// Records what each KEM keygen received and returned, calling through.
function captureKemKeygen() {
  const seen: Record<
    "mlKem" | "hqc",
    { seed?: Uint8Array | undefined; secretKey?: Uint8Array }
  > = {
    mlKem: {},
    hqc: {},
  }
  for (const [name, provider] of [
    ["mlKem", providers.mlKem1024],
    ["hqc", providers.hqc256],
  ] as const) {
    const keygen = provider.keygen.bind(provider)
    vi.spyOn(provider, "keygen").mockImplementation((seed) => {
      const keys = keygen(seed)
      seen[name] = { seed, secretKey: keys.secretKey }
      return keys
    })
  }
  return seen
}

// Records every shared secret a decapsulation hands out, calling through.
function captureDecapsulations() {
  const sharedSecrets: Record<"mlKem" | "hqc", Uint8Array[]> = { mlKem: [], hqc: [] }
  for (const [name, provider] of [
    ["mlKem", providers.mlKem1024],
    ["hqc", providers.hqc256],
  ] as const) {
    const decapsulate = provider.decapsulate.bind(provider)
    vi.spyOn(provider, "decapsulate").mockImplementation((ciphertext, secretKey) => {
      const secret = decapsulate(ciphertext, secretKey)
      sharedSecrets[name].push(secret)
      return secret
    })
  }
  return sharedSecrets
}

describe("PQ worker hygiene", () => {
  it(
    "zeroes both KEM secrets and all three seeds when SLH-DSA key generation throws",
    async () => {
      const seen = captureKemKeygen()
      let slhDsaSeed: Uint8Array | undefined
      vi.spyOn(providers.slhDsa256f, "keygen").mockImplementationOnce((seed) => {
        slhDsaSeed = seed
        throw new Error("SLH-DSA key generation failed")
      })
      vi.spyOn(console, "error").mockImplementation(() => undefined)

      const response = await handlePqWorkerRequest({
        id: "keygen-failure",
        operation: "generateIdentityKeys",
        payload: {
          profile: "maximum",
          vaultKey,
          identityId: identity.id,
          kemKeyId: identity.kem.keyId,
          signingKeyId: identity.signing.keyId,
        },
      })

      expect(response).toEqual({
        id: "keygen-failure",
        ok: false,
        code: "ENCRYPTION_FAILED",
      })
      expect(seen.mlKem.seed).toHaveLength(64)
      expect(seen.hqc.seed).toHaveLength(32)
      expect(slhDsaSeed).toHaveLength(96)
      expect(seen.mlKem.secretKey).toHaveLength(3_168)
      expect(seen.hqc.secretKey).toHaveLength(32)
      expect({
        mlKemSeed: wiped(seen.mlKem.seed),
        hqcSeed: wiped(seen.hqc.seed),
        slhDsaSeed: wiped(slhDsaSeed),
        mlKemSecret: wiped(seen.mlKem.secretKey),
        hqcSecret: wiped(seen.hqc.secretKey),
      }).toEqual({
        mlKemSeed: true,
        hqcSeed: true,
        slhDsaSeed: true,
        mlKemSecret: true,
        hqcSecret: true,
      })
    },
    TIMEOUT_MS,
  )

  it(
    "zeroes the plaintext, signing seed and key, and both encapsulated secrets after a successful encryption",
    async () => {
      const request = encryptRequest()
      const plaintext = request.plaintext
      let signingSeed: Uint8Array | undefined
      let signingSecretKey: Uint8Array | undefined
      const slhDsaKeygen = providers.slhDsa256f.keygen.bind(providers.slhDsa256f)
      vi.spyOn(providers.slhDsa256f, "keygen").mockImplementation((seed) => {
        const keys = slhDsaKeygen(seed)
        signingSeed = seed
        signingSecretKey = keys.secretKey
        return keys
      })
      const encapsulated: Uint8Array[] = []
      const mlKemEncapsulate = providers.mlKem1024.encapsulate.bind(providers.mlKem1024)
      vi.spyOn(providers.mlKem1024, "encapsulate").mockImplementation((publicKey) => {
        const result = mlKemEncapsulate(publicKey)
        encapsulated.push(result.sharedSecret)
        return result
      })
      const hqcEncapsulate = providers.hqc256.encapsulate.bind(providers.hqc256)
      vi.spyOn(providers.hqc256, "encapsulate").mockImplementation(
        (publicKey, randomness) => {
          const result = hqcEncapsulate(publicKey, randomness)
          encapsulated.push(result.sharedSecret)
          return result
        },
      )

      const response = await handlePqWorkerRequest({
        id: "h1",
        operation: "encryptPqMessage",
        payload: request,
      })

      expect(response.ok).toBe(true)
      expect(signingSeed).toHaveLength(96)
      expect(signingSecretKey).toHaveLength(128)
      expect(encapsulated.map((secret) => secret.byteLength)).toEqual([32, 32])
      expect({
        plaintext: wiped(plaintext),
        signingSeed: wiped(signingSeed),
        signingSecretKey: wiped(signingSecretKey),
        sharedSecrets: encapsulated.every(wiped),
      }).toEqual({
        plaintext: true,
        signingSeed: true,
        signingSecretKey: true,
        sharedSecrets: true,
      })
    },
    TIMEOUT_MS,
  )

  it(
    "zeroes the encrypt request plaintext when the operation fails",
    async () => {
      const request = encryptRequest()
      request.sign.storedPublicKey[0] = request.sign.storedPublicKey[0]! ^ 0xff
      const plaintext = request.plaintext
      const response = await handlePqWorkerRequest({
        id: "h2",
        operation: "encryptPqMessage",
        payload: request,
      })
      expect(response.ok).toBe(false)
      expect(wiped(plaintext)).toBe(true)
    },
    TIMEOUT_MS,
  )

  it(
    "zeroes the verifySignedMessage request bytes after the call",
    async () => {
      const request = await verifySignedMessageRequest()
      const bytes = request.signedMessageBytes
      const response = await handlePqWorkerRequest({
        id: "h3",
        operation: "verifySignedMessage",
        payload: request,
      })
      expect(response).toMatchObject({ ok: true, value: { valid: true } })
      expect(wiped(bytes)).toBe(true)
    },
    TIMEOUT_MS,
  )

  it.each([
    ["an intact envelope", undefined, true],
    ["a flipped ML-KEM-1024 ciphertext bit", 0, false],
    ["a flipped HQC-256 ciphertext bit", 1_568, false],
  ] as const)(
    "decapsulates both halves of %s and wipes both seeds, KEM secrets, and shared secrets",
    async (_label, index, ok) => {
      const envelope = await sealedEnvelope()
      if (index !== undefined) {
        envelope.kemCiphertext[index] = envelope.kemCiphertext[index]! ^ 1
      }
      const seen = captureKemKeygen()
      const sharedSecrets = captureDecapsulations()

      const response = await handlePqWorkerRequest({
        id: "open",
        operation: "openPqEnvelope",
        payload: openRequest(envelope),
      })

      expect(response.ok).toBe(ok)
      if (!response.ok) expect(response.code).toBe("DECRYPTION_FAILED")
      expect(sharedSecrets.mlKem).toHaveLength(1)
      expect(sharedSecrets.hqc).toHaveLength(1)
      expect({
        mlKemSeed: wiped(seen.mlKem.seed),
        hqcSeed: wiped(seen.hqc.seed),
        mlKemSecret: wiped(seen.mlKem.secretKey),
        hqcSecret: wiped(seen.hqc.secretKey),
        sharedSecrets: [...sharedSecrets.mlKem, ...sharedSecrets.hqc].every(wiped),
      }).toEqual({
        mlKemSeed: true,
        hqcSeed: true,
        mlKemSecret: true,
        hqcSecret: true,
        sharedSecrets: true,
      })
    },
    TIMEOUT_MS,
  )

  // The substituted half re-seals its seed under the substituted key's digest, so
  // the Vault AAD still opens: only the keygen comparison can catch it.
  it.each([
    ["ML-KEM-1024", 0, FIXED_SEEDS.mlKem, 0x61],
    ["HQC-256", 1_568, FIXED_SEEDS.hqc, 0x62],
  ] as const)(
    "rejects a stored %s half that does not regenerate before any decapsulation",
    async (algorithm, index, seed, ivByte) => {
      const envelope = await sealedEnvelope()
      const storedKemPublicKey = Uint8Array.from(identity.kem.publicKey)
      storedKemPublicKey[index + 7] = storedKemPublicKey[index + 7]! ^ 1
      const half =
        index === 0
          ? storedKemPublicKey.subarray(0, 1_568)
          : storedKemPublicKey.subarray(1_568)
      const resealed = await vaultEncryptFixed({
        vaultKey,
        seed,
        ivByte,
        aad: {
          identityId: identity.id,
          role: index === 0 ? "ml-kem-seed" : "hqc-seed",
          algorithm,
          keyId: identity.kem.keyId,
          publicKeySha256: await sha256(half),
        },
      })
      const seen = captureKemKeygen()
      const sharedSecrets = captureDecapsulations()

      const response = await handlePqWorkerRequest({
        id: "substituted",
        operation: "openPqEnvelope",
        payload: openRequest(envelope, {
          storedKemPublicKey,
          ...(index === 0
            ? { encryptedMlKemSeed: resealed }
            : { encryptedHqcSeed: resealed }),
        }),
      })

      expect(response).toEqual({
        id: "substituted",
        ok: false,
        code: "DECRYPTION_FAILED",
      })
      expect(providers.mlKem1024.keygen).toHaveBeenCalledTimes(1)
      expect(providers.hqc256.keygen).toHaveBeenCalledTimes(1)
      expect(sharedSecrets).toEqual({ mlKem: [], hqc: [] })
      expect(
        [seen.mlKem.seed, seen.hqc.seed, seen.mlKem.secretKey, seen.hqc.secretKey].every(
          wiped,
        ),
      ).toBe(true)
    },
    TIMEOUT_MS,
  )

  // The same for the signing seed: the Vault AAD opens, so only the keygen comparison
  // can stop a signature under a substituted public key.
  it(
    "rejects a stored SLH-DSA public key that does not regenerate before signing",
    async () => {
      const request = encryptRequest()
      request.sign.storedPublicKey[7] = request.sign.storedPublicKey[7]! ^ 1
      request.sign.encryptedSeed = await vaultEncryptFixed({
        vaultKey,
        seed: FIXED_SEEDS.slhDsa,
        ivByte: 0x63,
        aad: {
          identityId: identity.id,
          role: "slh-dsa-seed",
          algorithm: "SLH-DSA-SHA2-256f",
          keyId: identity.signing.keyId,
          publicKeySha256: await sha256(request.sign.storedPublicKey),
        },
      })
      let signingSeed: Uint8Array | undefined
      let signingSecretKey: Uint8Array | undefined
      const keygen = providers.slhDsa256f.keygen.bind(providers.slhDsa256f)
      vi.spyOn(providers.slhDsa256f, "keygen").mockImplementation((seed) => {
        const keys = keygen(seed)
        signingSeed = seed
        signingSecretKey = keys.secretKey
        return keys
      })
      const sign = vi.spyOn(providers.slhDsa256f, "sign")

      const response = await handlePqWorkerRequest({
        id: "substituted-signing",
        operation: "encryptPqMessage",
        payload: request,
      })

      expect(response).toEqual({
        id: "substituted-signing",
        ok: false,
        code: "ENCRYPTION_FAILED",
      })
      expect(providers.slhDsa256f.keygen).toHaveBeenCalledTimes(1)
      expect(sign).not.toHaveBeenCalled()
      expect([signingSeed, signingSecretKey].every(wiped)).toBe(true)
    },
    TIMEOUT_MS,
  )

  it.each([
    ["ML-KEM-1024", "encryptedHqcSeed"],
    ["HQC-256", "encryptedMlKemSeed"],
  ] as const)(
    "wipes the opened %s seed when the sibling Vault decryption fails",
    async (_label, failingField) => {
      const envelope = await sealedEnvelope()
      const failing = identity.kem[failingField]
      const tampered = {
        iv: Uint8Array.from(failing.iv),
        ciphertext: Uint8Array.from(failing.ciphertext),
      }
      tampered.ciphertext[0] = tampered.ciphertext[0]! ^ 1
      const opened: ArrayBuffer[] = []
      const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
      vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
        const plaintext = await decrypt(...args)
        opened.push(plaintext)
        return plaintext
      })
      const seen = captureKemKeygen()

      const response = await handlePqWorkerRequest({
        id: "sibling",
        operation: "openPqEnvelope",
        payload: openRequest(
          envelope,
          failingField === "encryptedHqcSeed"
            ? { encryptedHqcSeed: tampered }
            : { encryptedMlKemSeed: tampered },
        ),
      })

      expect(response).toEqual({ id: "sibling", ok: false, code: "DECRYPTION_FAILED" })
      expect(seen).toEqual({ mlKem: {}, hqc: {} })
      expect(opened).toHaveLength(1)
      expect(wiped(new Uint8Array(opened[0]!))).toBe(true)
    },
    TIMEOUT_MS,
  )

  it("wipeNonTransferred zeroes response arrays whose buffers were not transferred", () => {
    const kept = new Uint8Array([1, 2, 3])
    const moved = new Uint8Array([4, 5, 6])
    const response = { id: "h4", ok: true as const, value: { a: kept, b: moved } }
    wipeNonTransferred(response, [moved.buffer])
    expect(kept.every((b) => b === 0)).toBe(true)
    expect(moved.every((b) => b === 0)).toBe(false)
  })
})
