import { describe, expect, it, vi } from "vitest"
import { decryptPqMessage } from "@/crypto/pq/decrypt-orchestrator"
import type { PqCryptoClient } from "@/crypto/pq/worker-client"
import type { PostQuantumIdentity, PqMessageEnvelopeV3 } from "@/schemas/domain"
import { fixedIdentity } from "../helpers/pq-fixtures"
import { createInProcessPqClient } from "../setup/pq-in-process-client"

const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"
const SENDER_ID = "EAESExQVFhcYGRobHB0eHw"
const MESSAGE_ID = new Uint8Array([
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c,
  0x0d, 0x0e, 0x0f,
])
const CREATED_AT = 1_700_000_000_123

const envelope: PqMessageEnvelopeV3 = {
  version: 3,
  type: "pq-message-v3",
  suite: SUITE,
  recipientKemKeyId: KEY_ID,
  kemCiphertext: new Uint8Array(15_989),
  iv: new Uint8Array(12),
  ciphertext: new Uint8Array(16),
}

const recipient: PostQuantumIdentity = {
  id: KEY_ID,
  name: "recipient",
  profile: "maximum",
  kem: {
    algorithm: "ML-KEM-1024+HQC-256",
    keyId: KEY_ID,
    publicKey: new Uint8Array(8_805),
    encryptedMlKemSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(80) },
    encryptedHqcSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(48) },
    fingerprint: "kem",
  },
  signing: {
    algorithm: "SLH-DSA-SHA2-256f",
    keyId: SENDER_ID,
    publicKey: new Uint8Array(64),
    encryptedSeed: { iv: new Uint8Array(12), ciphertext: new Uint8Array(112) },
    fingerprint: "slh-dsa",
  },
  identityFingerprint: "identity",
  status: "active",
  createdAt: 1,
}

const SENDER_KEY = {
  algorithm: "SLH-DSA-SHA2-256f",
  publicKey: new Uint8Array(64),
  revoked: false,
} as const

function fakeClient(overrides: Partial<PqCryptoClient>): PqCryptoClient {
  const unavailable = async (): Promise<never> => {
    throw new Error("unexpected call")
  }
  return {
    generateIdentityKeys: unavailable,
    encryptPqMessage: unavailable,
    openPqEnvelope: unavailable,
    verifySignedMessage: unavailable,
    dispose: vi.fn(),
    ...overrides,
  }
}

function signedOpen(signedMessageBytes = new Uint8Array([1])) {
  return vi.fn().mockResolvedValue({
    kind: "signed",
    signedMessageBytes,
    senderSigningKeyId: SENDER_ID,
    signatureAlgorithm: "SLH-DSA-SHA2-256f",
  })
}

describe("decryptPqMessage", () => {
  it("opens with both encrypted KEM seeds and the whole stored composite key", async () => {
    const openPqEnvelope = signedOpen()
    await decryptPqMessage({
      client: fakeClient({ openPqEnvelope }),
      envelope,
      recipient,
      vaultKey: {} as CryptoKey,
      resolveSigningKey: vi.fn().mockResolvedValue(undefined),
    })
    expect(openPqEnvelope).toHaveBeenCalledWith({
      envelope,
      recipient: {
        identityId: KEY_ID,
        kemAlgorithm: "ML-KEM-1024+HQC-256",
        kemKeyId: KEY_ID,
        encryptedMlKemSeed: recipient.kem.encryptedMlKemSeed,
        encryptedHqcSeed: recipient.kem.encryptedHqcSeed,
        storedKemPublicKey: recipient.kem.publicKey,
        vaultKey: {},
      },
    })
  })

  it.each([
    ["a component-sized ML-KEM-1024 key", new Uint8Array(1_568)],
    ["an HQC-256 key one byte short", new Uint8Array(8_804)],
  ])("rejects %s before opening", async (_label, publicKey) => {
    const openPqEnvelope = vi.fn()
    await expect(
      decryptPqMessage({
        client: fakeClient({ openPqEnvelope }),
        envelope,
        recipient: { ...recipient, kem: { ...recipient.kem, publicKey } },
        vaultKey: {} as CryptoKey,
        resolveSigningKey: vi.fn(),
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
    expect(openPqEnvelope).not.toHaveBeenCalled()
  })

  it("returns unknown signer without constructing plaintext or invoking verify", async () => {
    const signedMessageBytes = new Uint8Array([1, 2, 3])
    const verifySignedMessage = vi.fn()
    const result = await decryptPqMessage({
      client: fakeClient({
        openPqEnvelope: signedOpen(signedMessageBytes),
        verifySignedMessage,
      }),
      envelope,
      recipient,
      vaultKey: {} as CryptoKey,
      resolveSigningKey: vi.fn().mockResolvedValue(undefined),
    })
    expect(result).toEqual({
      kind: "signed-key-unknown",
      senderSigningKeyId: SENDER_ID,
    })
    expect("plaintext" in result).toBe(false)
    expect(verifySignedMessage).not.toHaveBeenCalled()
    expect(signedMessageBytes).toEqual(new Uint8Array(3))
  })

  it("treats revoked senders as unknown without plaintext", async () => {
    const result = await decryptPqMessage({
      client: fakeClient({ openPqEnvelope: signedOpen() }),
      envelope,
      recipient,
      vaultKey: {} as CryptoKey,
      resolveSigningKey: vi.fn().mockResolvedValue({ ...SENDER_KEY, revoked: true }),
    })
    expect(result.kind).toBe("signed-key-unknown")
    expect("plaintext" in result).toBe(false)
  })

  it.each([
    ["a retired ML-DSA-87 signer", { ...SENDER_KEY, algorithm: "ML-DSA-87" }],
    ["a v2-sized signing key", { ...SENDER_KEY, publicKey: new Uint8Array(2_592) }],
  ])("refuses %s before verification", async (_label, signer) => {
    const verifySignedMessage = vi.fn()
    await expect(
      decryptPqMessage({
        client: fakeClient({ openPqEnvelope: signedOpen(), verifySignedMessage }),
        envelope,
        recipient,
        vaultKey: {} as CryptoKey,
        resolveSigningKey: vi.fn().mockResolvedValue(signer),
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
    expect(verifySignedMessage).not.toHaveBeenCalled()
  })

  it("throws SIGNATURE_INVALID without plaintext on verify failure", async () => {
    await expect(
      decryptPqMessage({
        client: fakeClient({
          openPqEnvelope: signedOpen(),
          verifySignedMessage: vi.fn().mockResolvedValue({ valid: false }),
        }),
        envelope,
        recipient,
        vaultKey: {} as CryptoKey,
        resolveSigningKey: vi.fn().mockResolvedValue(SENDER_KEY),
      }),
    ).rejects.toMatchObject({ code: "SIGNATURE_INVALID" })
  })

  it("returns plaintext only after valid verification", async () => {
    const plaintext = new TextEncoder().encode("verified")
    const verifySignedMessage = vi.fn().mockResolvedValue({
      valid: true,
      plaintext,
      messageId: MESSAGE_ID,
      createdAt: CREATED_AT,
    })
    await expect(
      decryptPqMessage({
        client: fakeClient({ openPqEnvelope: signedOpen(), verifySignedMessage }),
        envelope,
        recipient,
        vaultKey: {} as CryptoKey,
        resolveSigningKey: vi.fn().mockResolvedValue(SENDER_KEY),
      }),
    ).resolves.toEqual({
      kind: "signed-valid",
      plaintext,
      messageId: MESSAGE_ID,
      createdAt: CREATED_AT,
      senderSigningKeyId: SENDER_ID,
    })
    // The signature context binds the recipient's own stored composite KEM key.
    expect(verifySignedMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        senderPublicKey: SENDER_KEY.publicKey,
        recipientKemPublicKey: recipient.kem.publicKey,
      }),
    )
  })

  it.each([
    ["the ML-KEM-1024 ciphertext half", 0],
    ["the HQC-256 ciphertext half", 1_568],
  ])(
    "fails closed on a one-bit flip in only %s without reaching signer lookup",
    async (_label, index) => {
      const client = createInProcessPqClient()
      try {
        const { identity, vaultKey } = await fixedIdentity()
        const sealed = await client.encryptPqMessage({
          suite: SUITE,
          recipientKemKeyId: identity.kem.keyId,
          recipientKemPublicKey: identity.kem.publicKey,
          plaintext: new TextEncoder().encode("one half tampered"),
          messageId: MESSAGE_ID,
          createdAt: CREATED_AT,
          sign: {
            senderSigningKeyId: identity.signing.keyId,
            algorithm: identity.signing.algorithm,
            vaultKey,
            identityId: identity.id,
            encryptedSeed: identity.signing.encryptedSeed,
            storedPublicKey: identity.signing.publicKey,
          },
        })
        const tampered = Uint8Array.from(sealed.kemCiphertext)
        tampered[index] = tampered[index]! ^ 1
        const resolveSigningKey = vi.fn()
        await expect(
          decryptPqMessage({
            client,
            envelope: { ...sealed, kemCiphertext: tampered },
            recipient: identity,
            vaultKey,
            resolveSigningKey,
          }),
        ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
        expect(resolveSigningKey).not.toHaveBeenCalled()
      } finally {
        client.dispose()
      }
    },
    30_000,
  )
})
