import { describe, expect, it, vi } from "vitest"
import {
  decodePqEnvelopeV3,
  decodePublicIdentityBundleV3,
  decodeQrFrameV2,
  encodeCanonicalCbor,
  encodeQrFrameV2,
  type CanonicalCborValue,
} from "@/crypto/pq/canonical-cbor"
import { decryptPqMessage } from "@/crypto/pq/decrypt-orchestrator"
import { createIdentity, rotateIdentity } from "@/crypto/pq/identity"
import { encryptPq } from "@/crypto/pq/ml-kem-envelope"
import {
  KEM_SIZES,
  maxEnvelopeCiphertextBytes,
  maxSignedMessageBytes,
  PQ_PROFILES,
  SIGNATURE_SIZES,
} from "@/crypto/pq/profiles"
import {
  assertActiveSuite,
  resolveSuite,
  suiteComponents,
} from "@/crypto/pq/suites"
import {
  validatePqEnvelopeV3,
  validatePublicIdentityBundleV3,
  validateQrFrameV2,
} from "@/crypto/pq/validation"
import type { PqCryptoClient, PqWorkerOperation } from "@/crypto/pq/worker-client"
import { toBase64Url } from "@/lib/base64url"
import { decodePayload } from "@/qr/decode-artifact"
import { buildV2Payload } from "@/qr/wire-codec"
import {
  PQ_KEM_ALGORITHMS,
  PQ_PROFILE_IDS,
  PQ_SIGNATURE_ALGORITHMS,
  WIRE_SUITES,
  type PostQuantumIdentity,
  type PqMessageEnvelopeV3,
  type PqPublicBundleRecord,
  type PqSignatureAlgorithm,
  type QrFrameV2,
  type WireSuite,
} from "@/schemas/domain"
import { validatePostQuantumIdentity } from "@/schemas/key-schema"
import { handlePqWorkerRequest } from "@/workers/pq-crypto.worker"

const SIGNED_SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const REMOVED_WIRE_SUITES = [
  {
    suite: "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM",
    kemCiphertextBytes: 1_568,
  },
  {
    suite: "ML-KEM-1024+HKDF-SHA256+A256GCM",
    kemCiphertextBytes: 1_568,
  },
  {
    suite: "ML-KEM-768+HKDF-SHA256+A256GCM",
    kemCiphertextBytes: 1_088,
  },
  {
    suite: "ML-KEM-768+ML-DSA-65+HKDF-SHA256+A256GCM",
    kemCiphertextBytes: 1_088,
  },
] as const

// Retired identity generations: v2 maximum (ML-KEM-1024 + ML-DSA-87, one KEM seed)
// and the older balanced 768/65 pair.
const RETIRED_GENERATIONS = [
  {
    label: "v2 ML-KEM-1024/ML-DSA-87",
    profile: "maximum",
    kem: { algorithm: "ML-KEM-1024", publicKeyBytes: 1_568, ciphertextBytes: 1_568 },
    signing: { algorithm: "ML-DSA-87", publicKeyBytes: 2_592, signatureBytes: 4_627 },
    suite: "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM",
  },
  {
    label: "balanced ML-KEM-768/ML-DSA-65",
    profile: "balanced",
    kem: { algorithm: "ML-KEM-768", publicKeyBytes: 1_184, ciphertextBytes: 1_088 },
    signing: { algorithm: "ML-DSA-65", publicKeyBytes: 1_952, signatureBytes: 3_309 },
    suite: "ML-KEM-768+ML-DSA-65+HKDF-SHA256+A256GCM",
  },
] as const

type RetiredGeneration = (typeof RETIRED_GENERATIONS)[number]

function keyId(fill: number): string {
  return toBase64Url(new Uint8Array(16).fill(fill))
}

async function vaultKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ])
}

function retiredIdentity(generation: RetiredGeneration): PostQuantumIdentity {
  return {
    id: keyId(1),
    name: `retired ${generation.label}`,
    profile: generation.profile,
    kem: {
      algorithm: generation.kem.algorithm,
      keyId: keyId(2),
      publicKey: new Uint8Array(generation.kem.publicKeyBytes),
      encryptedSeed: {
        iv: new Uint8Array(12),
        ciphertext: new Uint8Array(80),
      },
      fingerprint: "1".repeat(64),
    },
    signing: {
      algorithm: generation.signing.algorithm,
      keyId: keyId(3),
      publicKey: new Uint8Array(generation.signing.publicKeyBytes),
      encryptedSeed: {
        iv: new Uint8Array(12),
        ciphertext: new Uint8Array(48),
      },
      fingerprint: "2".repeat(64),
    },
    identityFingerprint: "3".repeat(64),
    status: "active",
    createdAt: 1_700_000_000_000,
  } as unknown as PostQuantumIdentity
}

function activeIdentity(): PostQuantumIdentity {
  return {
    id: keyId(5),
    name: "active maximum",
    profile: "maximum",
    kem: {
      algorithm: "ML-KEM-1024+HQC-256",
      keyId: keyId(6),
      publicKey: new Uint8Array(8_805),
      encryptedMlKemSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(80) },
      encryptedHqcSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(48) },
      fingerprint: "4".repeat(64),
    },
    signing: {
      algorithm: "SLH-DSA-SHA2-256f",
      keyId: keyId(7),
      publicKey: new Uint8Array(64),
      encryptedSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(112) },
      fingerprint: "5".repeat(64),
    },
    identityFingerprint: "6".repeat(64),
    status: "active",
    createdAt: 1_700_000_000_000,
  }
}

function retiredBundle(generation: RetiredGeneration): PqPublicBundleRecord {
  const identity = retiredIdentity(generation)
  return {
    recordId: keyId(4),
    identityId: identity.id,
    name: identity.name,
    kem: {
      algorithm: identity.kem.algorithm,
      keyId: identity.kem.keyId,
      publicKey: identity.kem.publicKey,
      fingerprint: identity.kem.fingerprint,
    },
    signing: {
      algorithm: identity.signing.algorithm,
      keyId: identity.signing.keyId,
      publicKey: identity.signing.publicKey,
      fingerprint: identity.signing.fingerprint,
    },
    identityFingerprint: identity.identityFingerprint,
    trust: "fingerprint-confirmed",
    trustConfirmedAt: identity.createdAt + 2,
    bundleCreatedAt: identity.createdAt,
    importedAt: identity.createdAt + 1,
  }
}

function retiredEnvelope(generation: RetiredGeneration): PqMessageEnvelopeV3 {
  return {
    version: 2,
    type: "pq-message",
    suite: generation.suite,
    recipientKemKeyId: keyId(2),
    kemCiphertext: new Uint8Array(generation.kem.ciphertextBytes),
    iv: new Uint8Array(12),
    ciphertext: new Uint8Array(16),
  } as unknown as PqMessageEnvelopeV3
}

function removedSuiteEnvelope({
  suite,
  kemCiphertextBytes,
}: (typeof REMOVED_WIRE_SUITES)[number]) {
  return {
    version: 2,
    type: "pq-message",
    suite,
    recipientKemKeyId: keyId(2),
    kemCiphertext: new Uint8Array(kemCiphertextBytes),
    iv: new Uint8Array(12),
    ciphertext: new Uint8Array(16),
  }
}

function removedPublicBundle(generation: RetiredGeneration) {
  return {
    version: 2,
    type: "pq-public-identity",
    identityId: keyId(1),
    kem: {
      algorithm: generation.kem.algorithm,
      keyId: keyId(2),
      publicKey: new Uint8Array(generation.kem.publicKeyBytes),
    },
    signing: {
      algorithm: generation.signing.algorithm,
      keyId: keyId(3),
      publicKey: new Uint8Array(generation.signing.publicKeyBytes),
    },
    createdAt: 1_700_000_000_000,
  }
}

function clientDouble(): {
  client: PqCryptoClient
  generateIdentityKeys: ReturnType<typeof vi.fn>
  encryptPqMessage: ReturnType<typeof vi.fn>
  openPqEnvelope: ReturnType<typeof vi.fn>
} {
  const generateIdentityKeys = vi.fn()
  const encryptPqMessage = vi.fn()
  const openPqEnvelope = vi.fn()
  return {
    generateIdentityKeys,
    encryptPqMessage,
    openPqEnvelope,
    client: {
      generateIdentityKeys,
      encryptPqMessage,
      openPqEnvelope,
      verifySignedMessage: vi.fn(),
      dispose: vi.fn(),
    } as unknown as PqCryptoClient,
  }
}

describe("maximum active-policy boundaries", () => {
  it("rejects balanced identity creation before key generation", async () => {
    const pq = clientDouble()
    await expect(
      createIdentity({
        client: pq.client,
        vaultKey: await vaultKey(),
        name: "legacy",
        profile: "balanced" as never,
        now: 1_700_000_000_001,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_ALGORITHM" })
    expect(pq.generateIdentityKeys).not.toHaveBeenCalled()
  })

  it.each(RETIRED_GENERATIONS)(
    "rejects rotation of a stored $label identity before key generation",
    async (generation) => {
      const pq = clientDouble()
      await expect(
        rotateIdentity({
          client: pq.client,
          vaultKey: await vaultKey(),
          current: retiredIdentity(generation),
          now: 1_700_000_000_001,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_ALGORITHM" })
      expect(pq.generateIdentityKeys).not.toHaveBeenCalled()
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects every $label operation when the Worker RPC handler is called directly",
    async (generation) => {
      const identity = retiredIdentity(generation)
      const key = await vaultKey()
      const signedMessageBytes = encodeCanonicalCbor({
        body: {
          version: 2,
          messageId: new Uint8Array(16),
          createdAt: identity.createdAt,
          recipientKemKeyId: identity.kem.keyId,
          plaintext: new Uint8Array(),
          senderSigningKeyId: identity.signing.keyId,
        },
        signature: {
          algorithm: generation.signing.algorithm,
          value: new Uint8Array(generation.signing.signatureBytes),
        },
      })
      const cases: Array<{
        operation: PqWorkerOperation
        payload: unknown
      }> = [
        {
          operation: "generateIdentityKeys",
          payload: {
            profile: "balanced",
            vaultKey: key,
            identityId: identity.id,
            kemKeyId: identity.kem.keyId,
            signingKeyId: identity.signing.keyId,
          },
        },
        {
          operation: "encryptPqMessage",
          payload: {
            suite: generation.suite,
            recipientKemKeyId: identity.kem.keyId,
            recipientKemPublicKey: identity.kem.publicKey,
            plaintext: new Uint8Array(),
            messageId: new Uint8Array(16),
            createdAt: identity.createdAt,
          },
        },
        {
          operation: "openPqEnvelope",
          payload: {
            envelope: retiredEnvelope(generation),
            recipient: {
              identityId: identity.id,
              kemAlgorithm: identity.kem.algorithm,
              kemKeyId: identity.kem.keyId,
              encryptedKemSeed: {
                iv: new Uint8Array(12),
                ciphertext: new Uint8Array(80),
              },
              storedKemPublicKey: identity.kem.publicKey,
              vaultKey: key,
            },
          },
        },
        {
          operation: "verifySignedMessage",
          payload: {
            signedMessageBytes,
            senderPublicKey: identity.signing.publicKey,
            algorithm: identity.signing.algorithm,
          },
        },
      ]

      for (const [index, testCase] of cases.entries()) {
        await expect(
          handlePqWorkerRequest({
            id: `retired-${index}`,
            operation: testCase.operation,
            payload: testCase.payload,
          }),
        ).resolves.toEqual({
          id: `retired-${index}`,
          ok: false,
          code: "UNSUPPORTED_ALGORITHM",
        })
      }
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects encryptPq to a $label recipient before invoking the Worker client",
    async (generation) => {
      const pq = clientDouble()
      await expect(
        encryptPq({
          client: pq.client,
          recipient: retiredBundle(generation),
          plaintext: new Uint8Array(),
          sign: { identity: activeIdentity(), vaultKey: await vaultKey() },
          now: 1_700_000_000_001,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_ALGORITHM" })
      expect(pq.encryptPqMessage).not.toHaveBeenCalled()
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects a $label decrypt envelope before cryptography or key lookup",
    async (generation) => {
      const pq = clientDouble()
      const resolveSigningKey = vi.fn()
      await expect(
        decryptPqMessage({
          client: pq.client,
          envelope: retiredEnvelope(generation),
          recipient: retiredIdentity(generation),
          vaultKey: await vaultKey(),
          resolveSigningKey,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_ALGORITHM" })
      expect(pq.openPqEnvelope).not.toHaveBeenCalled()
      expect(resolveSigningKey).not.toHaveBeenCalled()
    },
  )
})

describe("single active post-quantum vocabulary", () => {
  it("exports exactly the one signed suite and maximum algorithms", () => {
    expect(WIRE_SUITES).toEqual([SIGNED_SUITE])
    expect(PQ_KEM_ALGORITHMS).toEqual(["ML-KEM-1024+HQC-256"])
    expect(PQ_SIGNATURE_ALGORITHMS).toEqual(["SLH-DSA-SHA2-256f"])
    expect(PQ_PROFILE_IDS).toEqual(["maximum"])
  })

  it("keeps only maximum rows in the profile size tables", () => {
    expect(Object.keys(KEM_SIZES)).toEqual(["ML-KEM-1024+HQC-256"])
    expect(Object.keys(SIGNATURE_SIZES)).toEqual(["SLH-DSA-SHA2-256f"])
    expect(Object.keys(PQ_PROFILES)).toEqual(["maximum"])
  })

  it.each([
    ["a missing KEM", undefined, "SLH-DSA-SHA2-256f"],
    ["a missing signature", "ML-KEM-1024+HQC-256", undefined],
    ["the lone ML-KEM-1024 component", "ML-KEM-1024", "SLH-DSA-SHA2-256f"],
    ["the retired v2 ML-KEM-1024/ML-DSA-87 pair", "ML-KEM-1024", "ML-DSA-87"],
    ["ML-DSA-87 beside the v3 KEM", "ML-KEM-1024+HQC-256", "ML-DSA-87"],
    ["the retired 768/65 pair", "ML-KEM-768", "ML-DSA-65"],
  ] as const)("rejects %s in resolveSuite", (_label, kem, signature) => {
    expect(() => resolveSuite(kem as never, signature as never)).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_ALGORITHM" }),
    )
  })

  it("resolves and decomposes only the signed maximum suite", () => {
    expect(resolveSuite("ML-KEM-1024+HQC-256", "SLH-DSA-SHA2-256f")).toBe(SIGNED_SUITE)
    expect(suiteComponents(SIGNED_SUITE)).toEqual({
      kem: "ML-KEM-1024+HQC-256",
      signature: "SLH-DSA-SHA2-256f",
    })
    expect(WIRE_SUITES.map((suite) => suiteComponents(suite).signature)).toEqual([
      "SLH-DSA-SHA2-256f",
    ])
  })

  it.each(REMOVED_WIRE_SUITES)(
    "rejects removed suite $suite at the active-policy boundary",
    ({ suite }) => {
      expect(() => assertActiveSuite(suite as never)).toThrowError(
        expect.objectContaining({ code: "UNSUPPORTED_ALGORITHM" }),
      )
    },
  )

  it.each(REMOVED_WIRE_SUITES)(
    "rejects removed suite $suite at the canonical decoder boundary",
    (removedSuite) => {
      const encoded = encodeCanonicalCbor(
        removedSuiteEnvelope(removedSuite) as never,
      )
      expect(() => decodePqEnvelopeV3(encoded)).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
    },
  )

  it.each(REMOVED_WIRE_SUITES)(
    "rejects removed suite $suite through the OCM3 payload parser",
    (removedSuite) => {
      const bytes = encodeCanonicalCbor(removedSuiteEnvelope(removedSuite))
      expect(() => decodePayload(buildV2Payload("pq-message-v3", bytes))).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
    },
  )

  it.each(REMOVED_WIRE_SUITES)(
    "rejects removed suite $suite at the strict validator boundary",
    (removedSuite) => {
      expect(() => validatePqEnvelopeV3(removedSuiteEnvelope(removedSuite))).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects $label keys at the public-bundle decoder boundary",
    (generation) => {
      const encoded = encodeCanonicalCbor(removedPublicBundle(generation) as never)
      expect(() => decodePublicIdentityBundleV3(encoded)).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects $label keys at the public-bundle validator boundary",
    (generation) => {
      expect(() =>
        validatePublicIdentityBundleV3(removedPublicBundle(generation)),
      ).toThrowError(expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }))
    },
  )

  it.each(RETIRED_GENERATIONS)(
    "rejects a stored $label identity at the stored-identity validator boundary",
    (generation) => {
      expect(() => validatePostQuantumIdentity(retiredIdentity(generation))).toThrow()
    },
  )
})

// 60,000 B plaintext + 49,856 B signature + the 1,024 B CBOR allowance (+16 B tag).
const EXPECTED_ENVELOPE_CEILING = {
  [SIGNED_SUITE]: 110_896,
} as const
const EXPECTED_SIGNED_MESSAGE_CEILING = {
  "SLH-DSA-SHA2-256f": 110_880,
} as const

describe("derived ciphertext ceilings", () => {
  it.each(Object.entries(EXPECTED_ENVELOPE_CEILING))(
    "pins the envelope ciphertext ceiling for %s",
    (suite, expected) => {
      expect(maxEnvelopeCiphertextBytes(suite as WireSuite)).toBe(expected)
    },
  )

  it.each(Object.entries(EXPECTED_SIGNED_MESSAGE_CEILING))(
    "pins the signed-message ceiling for %s",
    (algorithm, expected) => {
      expect(maxSignedMessageBytes(algorithm as PqSignatureAlgorithm)).toBe(expected)
    },
  )
})

describe("single-frame symmetric rule (T21)", () => {
  function symFrame(
    artifactType: "sym-message" | "symmetric-key",
    frameCount: number,
  ): QrFrameV2 {
    return {
      version: 2,
      type: "qr-frame",
      transferId: new Uint8Array(16).fill(0x55),
      artifactType,
      frameIndex: 0,
      frameCount,
      totalByteLength: frameCount === 1 ? 4 : 8,
      chunk: new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]),
    }
  }

  it.each(["sym-message", "symmetric-key"] as const)(
    "rejects a multi-frame %s at decode, validation, and encode",
    (artifactType) => {
      const bytes = encodeCanonicalCbor(
        symFrame(artifactType, 2) as unknown as CanonicalCborValue,
      )
      expect(() => decodeQrFrameV2(bytes)).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
      expect(() => validateQrFrameV2(symFrame(artifactType, 2))).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
      expect(() => encodeQrFrameV2(symFrame(artifactType, 2))).toThrowError(
        expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
      )
    },
  )

  it.each(["sym-message", "symmetric-key"] as const)(
    "still round-trips a single-frame %s",
    (artifactType) => {
      const frame = symFrame(artifactType, 1)
      expect(decodeQrFrameV2(encodeQrFrameV2(frame))).toEqual(frame)
    },
  )
})
