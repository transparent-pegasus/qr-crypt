import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeCanonicalCbor,
  decodeSignedMessageV3,
  encodeCanonicalCbor,
  encodePqAadV3,
  encodePqEnvelopeV3,
  encodeSignedMessageV3,
  type CanonicalCborValue,
} from "@/crypto/pq/canonical-cbor"
import { decryptPqMessage } from "@/crypto/pq/decrypt-orchestrator"
import { encryptHybridKemV3, openHybridKemV3 } from "@/crypto/pq/hybrid-kem"
import { resolveProviders, type PqProviders } from "@/crypto/pq/provider"
import { createNobleKem1024 } from "@/crypto/pq/provider-noble"
import { hkdfInfoV3, hkdfSaltV3, kemTranscriptHashV3 } from "@/crypto/pq/wire-bytes"
import { zeroize } from "@/crypto/pq/zeroize"
import { toBase64Url } from "@/lib/base64url"
import {
  bytesEqual,
  bytesToHex,
  concatBytes,
  sha256,
  sha256Hex,
  toOwnedArrayBuffer,
} from "@/lib/bytes"
import type { PostQuantumIdentity, PqMessageEnvelopeV3 } from "@/schemas/domain"
import { FIXED_SEEDS, fixedIdentity, fixtureHqc256 } from "../helpers/pq-fixtures"
import { createInProcessPqClient } from "../setup/pq-in-process-client"

const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const OTHER_KEY_ID = toBase64Url(new Uint8Array(16).fill(0x44))
const MESSAGE_ID = new Uint8Array(16).fill(0x55)
const CREATED_AT = 1_700_000_000_123
const ML_KEM_CIPHERTEXT_BYTES = 1_568
// Seconds of SLH-DSA-SHA2-256f signing per fixture; keep headroom for full-suite load.
const TIMEOUT_MS = 30_000

interface Fixture {
  client: ReturnType<typeof createInProcessPqClient>
  identity: PostQuantumIdentity
  vaultKey: CryptoKey
  envelope: PqMessageEnvelopeV3
  plaintext: Uint8Array
}

async function compositionFixture(): Promise<Fixture> {
  const { identity, vaultKey } = await fixedIdentity()
  const randomOutputs = [
    new Uint8Array(32).fill(0xa1), // SLH-DSA opt_rand
    new Uint8Array(32).fill(0xa2), // ML-KEM-1024 encapsulation message m
    new Uint8Array(48).fill(0xa3), // HQC-256 encapsulation m || salt
    new Uint8Array(12).fill(0xa4), // AES-GCM IV
  ]
  let randomIndex = 0
  const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    const output = randomOutputs[randomIndex++]
    if (output === undefined || output.byteLength !== array.byteLength) {
      throw new Error(`unexpected random request ${array.byteLength}`)
    }
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(output)
    return array
  })

  const client = createInProcessPqClient()
  const plaintext = new TextEncoder().encode("fixed composition plaintext")
  try {
    const envelope = await client.encryptPqMessage({
      suite: SUITE,
      recipientKemKeyId: identity.kem.keyId,
      recipientKemPublicKey: identity.kem.publicKey,
      plaintext: Uint8Array.from(plaintext),
      messageId: MESSAGE_ID,
      createdAt: CREATED_AT,
      sign: {
        senderSigningKeyId: identity.signing.keyId,
        algorithm: "SLH-DSA-SHA2-256f",
        vaultKey,
        identityId: identity.id,
        encryptedSeed: identity.signing.encryptedSeed,
        storedPublicKey: identity.signing.publicKey,
      },
    })
    expect(randomIndex).toBe(4)
    return { client, identity, vaultKey, envelope, plaintext }
  } finally {
    random.mockRestore()
  }
}

function cloneEnvelope(envelope: PqMessageEnvelopeV3): PqMessageEnvelopeV3 {
  return {
    ...envelope,
    kemCiphertext: Uint8Array.from(envelope.kemCiphertext),
    iv: Uint8Array.from(envelope.iv),
    ciphertext: Uint8Array.from(envelope.ciphertext),
  }
}

function openRequest(fixture: Fixture, envelope = fixture.envelope) {
  return {
    envelope,
    recipient: {
      identityId: fixture.identity.id,
      kemAlgorithm: fixture.identity.kem.algorithm,
      kemKeyId: fixture.identity.kem.keyId,
      encryptedMlKemSeed: fixture.identity.kem.encryptedMlKemSeed,
      encryptedHqcSeed: fixture.identity.kem.encryptedHqcSeed,
      storedKemPublicKey: fixture.identity.kem.publicKey,
      vaultKey: fixture.vaultKey,
    },
  }
}

async function realProviders(): Promise<PqProviders> {
  return resolveProviders(await fixtureHqc256())
}

async function recipientSecretKeys(): Promise<{ mlKem: Uint8Array; hqc: Uint8Array }> {
  return {
    mlKem: createNobleKem1024().keygen(FIXED_SEEDS.mlKem).secretKey,
    hqc: (await fixtureHqc256()).keygen(FIXED_SEEDS.hqc).secretKey,
  }
}

// Wraps the real providers to count decapsulations and keep every shared secret
// they hand out, so a test can prove both ran and that each one was wiped.
function observed(real: PqProviders) {
  const decapsulations = { mlKem: 0, hqc: 0 }
  const sharedSecrets: Uint8Array[] = []
  const keep = (secret: Uint8Array) => {
    sharedSecrets.push(secret)
    return secret
  }
  const providers: PqProviders = {
    mlKem1024: {
      ...real.mlKem1024,
      encapsulate: (publicKey) => {
        const result = real.mlKem1024.encapsulate(publicKey)
        keep(result.sharedSecret)
        return result
      },
      decapsulate: (ciphertext, secretKey) => {
        decapsulations.mlKem += 1
        return keep(real.mlKem1024.decapsulate(ciphertext, secretKey))
      },
    },
    hqc256: {
      ...real.hqc256,
      encapsulate: (publicKey, randomness) => {
        const result = real.hqc256.encapsulate(publicKey, randomness)
        keep(result.sharedSecret)
        return result
      },
      decapsulate: (ciphertext, secretKey) => {
        decapsulations.hqc += 1
        return keep(real.hqc256.decapsulate(ciphertext, secretKey))
      },
    },
    slhDsa256f: real.slhDsa256f,
  }
  return { providers, decapsulations, sharedSecrets }
}

// Re-derives the message key from the normative v3 description alone (component
// providers, transcript, HKDF info, PqAadV3), independently of hybrid-kem.ts.
async function messageKey(
  envelope: PqMessageEnvelopeV3,
  hash: "SHA-512" | "SHA-256" = "SHA-512",
): Promise<{ key: CryptoKey; aad: Uint8Array }> {
  const mlKem = createNobleKem1024().keygen(FIXED_SEEDS.mlKem)
  const hqc = (await fixtureHqc256()).keygen(FIXED_SEEDS.hqc)
  const mlKemCiphertext = envelope.kemCiphertext.slice(0, ML_KEM_CIPHERTEXT_BYTES)
  const hqcCiphertext = envelope.kemCiphertext.slice(ML_KEM_CIPHERTEXT_BYTES)
  const ikm = concatBytes(
    createNobleKem1024().decapsulate(mlKemCiphertext, mlKem.secretKey),
    (await fixtureHqc256()).decapsulate(hqcCiphertext, hqc.secretKey),
  )
  const transcript = await kemTranscriptHashV3(
    SUITE,
    mlKem.publicKey,
    hqc.publicKey,
    mlKemCiphertext,
    hqcCiphertext,
  )
  const material = await crypto.subtle.importKey(
    "raw",
    toOwnedArrayBuffer(ikm),
    "HKDF",
    false,
    ["deriveKey"],
  )
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash,
      salt: toOwnedArrayBuffer(hkdfSaltV3()),
      info: toOwnedArrayBuffer(
        hkdfInfoV3(SUITE, envelope.recipientKemKeyId, envelope.iv, transcript),
      ),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )
  const aad = encodePqAadV3({
    version: 3,
    type: "pq-message-v3",
    suite: SUITE,
    recipientKemKeyId: envelope.recipientKemKeyId,
    kemCiphertextSha256: await sha256(envelope.kemCiphertext),
  })
  zeroize(mlKem.secretKey, hqc.secretKey, ikm)
  return { key, aad }
}

async function innerBytes(envelope: PqMessageEnvelopeV3): Promise<Uint8Array> {
  const { key, aad } = await messageKey(envelope)
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toOwnedArrayBuffer(envelope.iv),
        additionalData: toOwnedArrayBuffer(aad),
        tagLength: 128,
      },
      key,
      toOwnedArrayBuffer(envelope.ciphertext),
    ),
  )
}

async function withInnerBytes(
  fixture: Fixture,
  bytes: Uint8Array,
): Promise<PqMessageEnvelopeV3> {
  const { key, aad } = await messageKey(fixture.envelope)
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toOwnedArrayBuffer(fixture.envelope.iv),
        additionalData: toOwnedArrayBuffer(aad),
        tagLength: 128,
      },
      key,
      toOwnedArrayBuffer(bytes),
    ),
  )
  return { ...cloneEnvelope(fixture.envelope), ciphertext }
}

function flipped(envelope: PqMessageEnvelopeV3, index: number): PqMessageEnvelopeV3 {
  const tampered = cloneEnvelope(envelope)
  tampered.kemCiphertext[index] = tampered.kemCiphertext[index]! ^ 1
  return tampered
}

const SINGLE_HALF_TAMPERS = [
  ["the ML-KEM-1024 half", 0],
  ["the HQC-256 half", ML_KEM_CIPHERTEXT_BYTES],
  ["the last HQC-256 byte", 15_988],
] as const

afterEach(() => {
  vi.restoreAllMocks()
})

describe("signed composition golden", () => {
  it(
    "freezes the complete envelope and every deterministic seam",
    async () => {
      const fixture = await compositionFixture()
      try {
        // Expected values come from an independent oracle: the component providers,
        // RFC 5869 HKDF-SHA-512 over hmac, OpenSSL AES-256-GCM, and a separate
        // canonical-CBOR encoder; none of them runs hybrid-kem.ts.
        expect(bytesToHex(fixture.envelope.iv)).toBe("a4".repeat(12))
        expect(fixture.envelope.kemCiphertext).toHaveLength(15_989)
        expect(await sha256Hex(fixture.envelope.kemCiphertext)).toBe(
          "80daa61372c515a75b2d9d729978ecd3b740e1a3f28978ccf8fa1a10838ebdf5",
        )
        const encoded = encodePqEnvelopeV3(fixture.envelope)
        expect(encoded).toHaveLength(66_275)
        expect(await sha256Hex(encoded)).toBe(
          "97eb057f9dd583848b3fa19d7136a0d3a0c74a777b318ec97536da6ffdb9265c",
        )
        const inner = await fixture.client.openPqEnvelope(openRequest(fixture))
        if (inner.kind !== "signed") throw new Error("expected signed inner")
        const signed = decodeSignedMessageV3(inner.signedMessageBytes)
        expect(signed.body.messageId).toEqual(MESSAGE_ID)
        expect(signed.body.createdAt).toBe(CREATED_AT)
        expect(signed.body.plaintext).toEqual(fixture.plaintext)
        expect(signed.signature.algorithm).toBe("SLH-DSA-SHA2-256f")
        expect(await sha256Hex(signed.signature.value)).toBe(
          "801d3eab0690de22858f4650b72f71c65621079b3c427c875c9f6752d8f49b45",
        )
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it(
    "keys AES-256-GCM with HKDF-SHA-512 over both shared secrets and the KEM transcript",
    async () => {
      const fixture = await compositionFixture()
      try {
        const opened = await fixture.client.openPqEnvelope(openRequest(fixture))
        expect(await innerBytes(fixture.envelope)).toEqual(opened.signedMessageBytes)
        // The v2 KDF hash must not open a v3 envelope.
        const { key, aad } = await messageKey(fixture.envelope, "SHA-256")
        await expect(
          crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: toOwnedArrayBuffer(fixture.envelope.iv),
              additionalData: toOwnedArrayBuffer(aad),
              tagLength: 128,
            },
            key,
            toOwnedArrayBuffer(fixture.envelope.ciphertext),
          ),
        ).rejects.toBeDefined()
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it(
    "rejects all outer cryptographic field mutations",
    async () => {
      const fixture = await compositionFixture()
      try {
        const mutations: Array<{
          mutate: (envelope: PqMessageEnvelopeV3) => void
          code: "DECRYPTION_FAILED" | "UNSUPPORTED_ALGORITHM"
        }> = [
          ...SINGLE_HALF_TAMPERS.map(([, index]) => ({
            mutate: (envelope: PqMessageEnvelopeV3) => {
              envelope.kemCiphertext[index] = envelope.kemCiphertext[index]! ^ 1
            },
            code: "DECRYPTION_FAILED" as const,
          })),
          {
            mutate: (envelope) => {
              envelope.iv[0] = envelope.iv[0]! ^ 1
            },
            code: "DECRYPTION_FAILED",
          },
          {
            mutate: (envelope) => {
              const last = envelope.ciphertext.byteLength - 1
              envelope.ciphertext[last] = envelope.ciphertext[last]! ^ 1
            },
            code: "DECRYPTION_FAILED",
          },
          {
            mutate: (envelope) => {
              envelope.suite = "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM" as never
            },
            code: "UNSUPPORTED_ALGORITHM",
          },
          {
            mutate: (envelope) => {
              envelope.recipientKemKeyId = OTHER_KEY_ID
            },
            code: "DECRYPTION_FAILED",
          },
        ]
        for (const { mutate, code } of mutations) {
          const tampered = cloneEnvelope(fixture.envelope)
          mutate(tampered)
          await expect(
            fixture.client.openPqEnvelope(openRequest(fixture, tampered)),
          ).rejects.toMatchObject({ code })
        }
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it.each(SINGLE_HALF_TAMPERS)(
    "runs both decapsulations and wipes both secrets when only %s is flipped",
    async (_label, index) => {
      const fixture = await compositionFixture()
      try {
        const { providers, decapsulations, sharedSecrets } = observed(
          await realProviders(),
        )
        const keys = await recipientSecretKeys()
        await expect(
          openHybridKemV3({
            envelope: flipped(fixture.envelope, index),
            mlKemSecretKey: keys.mlKem,
            hqcSecretKey: keys.hqc,
            recipientKemPublicKey: fixture.identity.kem.publicKey,
            providers,
          }),
        ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
        expect(decapsulations).toEqual({ mlKem: 1, hqc: 1 })
        // Implicit rejection: the tampered half still yields a 32-byte secret.
        expect(sharedSecrets.map((secret) => secret.byteLength)).toEqual([32, 32])
        expect(sharedSecrets.every((secret) => secret.every((byte) => byte === 0))).toBe(
          true,
        )
        zeroize(keys.mlKem, keys.hqc)
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it.each([
    ["ML-KEM-1024", "mlKem1024", 0],
    ["HQC-256", "hqc256", ML_KEM_CIPHERTEXT_BYTES],
  ] as const)(
    "shows %s implicit rejection returns a value but GCM still fails",
    async (_label, component, index) => {
      const fixture = await compositionFixture()
      try {
        const real = await realProviders()
        const keys = await recipientSecretKeys()
        const secretKey = component === "mlKem1024" ? keys.mlKem : keys.hqc
        const half = (envelope: PqMessageEnvelopeV3) =>
          component === "mlKem1024"
            ? envelope.kemCiphertext.slice(0, ML_KEM_CIPHERTEXT_BYTES)
            : envelope.kemCiphertext.slice(ML_KEM_CIPHERTEXT_BYTES)
        const tampered = flipped(fixture.envelope, index)
        const valid = real[component].decapsulate(half(fixture.envelope), secretKey)
        const rejected = real[component].decapsulate(half(tampered), secretKey)
        expect(rejected).toHaveLength(32)
        expect(bytesEqual(rejected, valid)).toBe(false)
        await expect(
          fixture.client.openPqEnvelope(openRequest(fixture, tampered)),
        ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
        zeroize(keys.mlKem, keys.hqc, valid, rejected)
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it(
    "round-trips the hybrid combiner directly and wipes every shared secret",
    async () => {
      const { identity } = await fixedIdentity()
      const { providers, decapsulations, sharedSecrets } = observed(await realProviders())
      const innerPlaintext = new TextEncoder().encode("hybrid combiner round trip")
      const envelope = await encryptHybridKemV3({
        suite: SUITE,
        recipientKemKeyId: identity.kem.keyId,
        recipientKemPublicKey: identity.kem.publicKey,
        innerPlaintext,
        providers,
        iv: new Uint8Array(12).fill(0x07),
      })
      expect(envelope).toMatchObject({
        version: 3,
        type: "pq-message-v3",
        suite: SUITE,
        recipientKemKeyId: identity.kem.keyId,
        iv: new Uint8Array(12).fill(0x07),
      })
      expect(sharedSecrets).toHaveLength(2)
      expect(await innerBytes(envelope)).toEqual(innerPlaintext)

      const keys = await recipientSecretKeys()
      await expect(
        openHybridKemV3({
          envelope,
          mlKemSecretKey: keys.mlKem,
          hqcSecretKey: keys.hqc,
          recipientKemPublicKey: identity.kem.publicKey,
          providers,
        }),
      ).resolves.toEqual(innerPlaintext)
      expect(decapsulations).toEqual({ mlKem: 1, hqc: 1 })
      expect(sharedSecrets).toHaveLength(4)
      expect(sharedSecrets.every((secret) => secret.every((byte) => byte === 0))).toBe(
        true,
      )
      zeroize(keys.mlKem, keys.hqc)
    },
    TIMEOUT_MS,
  )

  it(
    "rejects an authenticated but invalid inner schema",
    async () => {
      const fixture = await compositionFixture()
      try {
        const inner = await innerBytes(fixture.envelope)
        const decoded = decodeCanonicalCbor(inner) as Record<string, unknown>
        const invalidBytes = encodeCanonicalCbor({
          ...decoded,
          unexpected: 1,
        } as unknown as CanonicalCborValue)
        const envelope = await withInnerBytes(fixture, invalidBytes)
        await expect(
          fixture.client.openPqEnvelope(openRequest(fixture, envelope)),
        ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
        zeroize(inner, invalidBytes)
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )

  it(
    "maps an authenticated signature mutation to SIGNATURE_INVALID",
    async () => {
      const fixture = await compositionFixture()
      try {
        const inner = await innerBytes(fixture.envelope)
        const signed = decodeSignedMessageV3(inner)
        signed.signature.value[0] = signed.signature.value[0]! ^ 1
        const tamperedInner = encodeSignedMessageV3(signed)
        const envelope = await withInnerBytes(fixture, tamperedInner)
        await expect(
          decryptPqMessage({
            client: fixture.client,
            envelope,
            recipient: fixture.identity,
            vaultKey: fixture.vaultKey,
            resolveSigningKey: async () => ({
              algorithm: "SLH-DSA-SHA2-256f",
              publicKey: fixture.identity.signing.publicKey,
              revoked: false,
            }),
          }),
        ).rejects.toMatchObject({ code: "SIGNATURE_INVALID" })
        zeroize(inner, signed.body.plaintext, signed.signature.value, tamperedInner)
      } finally {
        fixture.client.dispose()
      }
    },
    TIMEOUT_MS,
  )
})
