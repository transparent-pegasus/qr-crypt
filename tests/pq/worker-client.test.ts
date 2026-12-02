import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createPqCryptoClient,
  type EncryptPqMessageRequest,
  type GenerateIdentityKeysRequest,
  type OpenPqEnvelopeRequest,
  type PqCryptoClient,
  type VerifySignedMessageRequest,
} from "@/crypto/pq/worker-client"

type Listener = (event: MessageEvent<unknown>) => void

const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"
const MESSAGE_ID = new Uint8Array(16).fill(0x41)
const CREATED_AT = 1_700_000_000_123
const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const VAULT_KEY = {
  type: "secret",
  extractable: false,
  algorithm: { name: "AES-GCM", length: 256 },
  usages: ["encrypt", "decrypt"],
} as CryptoKey

function encryptedSecret(seedBytes: number) {
  return { iv: new Uint8Array(12), ciphertext: new Uint8Array(seedBytes + 16) }
}

class FakeWorker {
  static instances: FakeWorker[] = []
  readonly messages: unknown[] = []
  readonly transferArguments: unknown[] = []
  readonly listeners = new Map<string, Listener[]>()
  terminated = false

  constructor() {
    FakeWorker.instances.push(this)
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? []
    listeners.push(listener)
    this.listeners.set(type, listeners)
  }

  postMessage(message: unknown, transfer?: unknown): void {
    this.messages.push(message)
    this.transferArguments.push(transfer)
  }

  terminate(): void {
    this.terminated = true
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data } as MessageEvent<unknown>)
    }
  }
}

function browserGlobals(worker: typeof FakeWorker | undefined): void {
  vi.stubGlobal("window", {})
  vi.stubGlobal("Worker", worker)
}

function openRequest(): OpenPqEnvelopeRequest {
  return {
    envelope: {
      version: 3,
      type: "pq-message-v3",
      suite: SUITE,
      recipientKemKeyId: KEY_ID,
      kemCiphertext: new Uint8Array(15_989),
      iv: new Uint8Array(12),
      ciphertext: new Uint8Array(16),
    },
    recipient: {
      identityId: KEY_ID,
      kemAlgorithm: "ML-KEM-1024+HQC-256",
      kemKeyId: KEY_ID,
      encryptedMlKemSeed: encryptedSecret(64),
      encryptedHqcSeed: encryptedSecret(32),
      storedKemPublicKey: new Uint8Array(8_805),
      vaultKey: VAULT_KEY,
    },
  }
}

function generateRequest(): GenerateIdentityKeysRequest {
  return {
    profile: "maximum",
    vaultKey: VAULT_KEY,
    identityId: KEY_ID,
    kemKeyId: KEY_ID,
    signingKeyId: KEY_ID,
  }
}

function encryptRequest(): EncryptPqMessageRequest {
  return {
    suite: SUITE,
    recipientKemKeyId: KEY_ID,
    recipientKemPublicKey: new Uint8Array(8_805),
    plaintext: new Uint8Array([1]),
    messageId: MESSAGE_ID,
    createdAt: CREATED_AT,
    sign: {
      senderSigningKeyId: KEY_ID,
      algorithm: "SLH-DSA-SHA2-256f",
      vaultKey: VAULT_KEY,
      identityId: KEY_ID,
      encryptedSeed: encryptedSecret(96),
      storedPublicKey: new Uint8Array(64),
    },
  }
}

function verifySignedMessageRequest(): VerifySignedMessageRequest {
  return {
    signedMessageBytes: new Uint8Array([1]),
    senderPublicKey: new Uint8Array(64),
    algorithm: "SLH-DSA-SHA2-256f",
    recipientKemPublicKey: new Uint8Array(8_805),
  }
}

async function expectResponseRejected(
  invoke: (client: PqCryptoClient) => Promise<unknown>,
  value: unknown,
): Promise<void> {
  browserGlobals(FakeWorker)
  const client = createPqCryptoClient()
  const worker = FakeWorker.instances[0]!
  const pending = invoke(client)
  const rpc = worker.messages[0] as { id: string }
  worker.emit("message", { id: rpc.id, ok: true, value })
  await expect(pending).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" })
  expect(worker.terminated).toBe(true)
}

afterEach(() => {
  FakeWorker.instances = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("browser PQ Worker RPC client", () => {
  it("fails closed when Worker is unavailable", () => {
    browserGlobals(undefined)
    expect(() => createPqCryptoClient()).toThrowError(
      expect.objectContaining({ code: "WORKER_UNAVAILABLE" }),
    )
  })

  it.each([
    ["a 1-byte sender key", { senderPublicKey: new Uint8Array(1) }],
    ["an ML-KEM-sized recipient key", { recipientKemPublicKey: new Uint8Array(1_568) }],
    ["a missing recipient key", { recipientKemPublicKey: undefined }],
  ])("rejects %s before postMessage", async (_label, override) => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    await expect(
      client.verifySignedMessage({
        ...verifySignedMessageRequest(),
        ...override,
      } as VerifySignedMessageRequest),
    ).rejects.toMatchObject({ code: "SIGNATURE_INVALID" })
    expect(worker.messages).toHaveLength(0)
    client.dispose()
  })

  it("correlates responses and never transfers caller input buffers", async () => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const firstRequest = verifySignedMessageRequest()
    const secondRequest = verifySignedMessageRequest()
    const first = client.verifySignedMessage(firstRequest)
    const second = client.verifySignedMessage(secondRequest)
    expect(worker.messages).toHaveLength(2)
    const firstRpc = worker.messages[0] as { id: string }
    const secondRpc = worker.messages[1] as { id: string }
    expect(firstRpc.id).not.toBe(secondRpc.id)
    expect(worker.transferArguments).toEqual([undefined, undefined])
    expect(firstRequest.signedMessageBytes.byteLength).toBe(1)

    worker.emit("message", { id: secondRpc.id, ok: true, value: { valid: false } })
    worker.emit("message", {
      id: firstRpc.id,
      ok: true,
      value: {
        valid: true,
        plaintext: new Uint8Array([1]),
        messageId: MESSAGE_ID,
        createdAt: CREATED_AT,
      },
    })
    await expect(first).resolves.toEqual({
      valid: true,
      plaintext: new Uint8Array([1]),
      messageId: MESSAGE_ID,
      createdAt: CREATED_AT,
    })
    await expect(second).resolves.toEqual({ valid: false })
    client.dispose()
  })

  it("terminates on timeout and ignores a late response", async () => {
    vi.useFakeTimers()
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient({ timeoutMs: 10 })
    const worker = FakeWorker.instances[0]!
    const pending = client.verifySignedMessage(verifySignedMessageRequest())
    const rejection = expect(pending).rejects.toMatchObject({
      code: "WORKER_UNAVAILABLE",
    })
    const rpc = worker.messages[0] as { id: string }
    await vi.advanceTimersByTimeAsync(11)
    await rejection
    expect(worker.terminated).toBe(true)
    expect(() =>
      worker.emit("message", { id: rpc.id, ok: true, value: { valid: true } }),
    ).not.toThrow()
  })

  it("sanitizes malformed responses and terminates the worker", async () => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const pending = client.verifySignedMessage(verifySignedMessageRequest())
    const rpc = worker.messages[0] as { id: string }
    worker.emit("message", {
      id: rpc.id,
      ok: false,
      code: "raw stack and secret material",
    })
    await expect(pending).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" })
    expect(worker.terminated).toBe(true)
  })

  it("rejects a retired unsigned open response missing messageId", async () => {
    await expectResponseRejected(
      (client) => client.openPqEnvelope(openRequest()),
      {
        kind: "unsigned",
        plaintext: new Uint8Array([1]),
        createdAt: CREATED_AT,
      },
    )
  })

  it("rejects a valid verification response with a non-16-byte messageId", async () => {
    await expectResponseRejected(
      (client) => client.verifySignedMessage(verifySignedMessageRequest()),
      {
        valid: true,
        plaintext: new Uint8Array([1]),
        messageId: new Uint8Array(15),
        createdAt: CREATED_AT,
      },
    )
  })

  it("rejects a retired unsigned open response with a non-integer createdAt", async () => {
    await expectResponseRejected(
      (client) => client.openPqEnvelope(openRequest()),
      {
        kind: "unsigned",
        plaintext: new Uint8Array([1]),
        messageId: MESSAGE_ID,
        createdAt: CREATED_AT + 0.5,
      },
    )
  })

  it("rejects an invalid verification response carrying receipt fields", async () => {
    await expectResponseRejected(
      (client) => client.verifySignedMessage(verifySignedMessageRequest()),
      {
        valid: false,
        messageId: MESSAGE_ID,
        createdAt: CREATED_AT,
      },
    )
  })

  it("rejects a signed open response carrying receipt fields", async () => {
    await expectResponseRejected((client) => client.openPqEnvelope(openRequest()), {
      kind: "signed",
      signedMessageBytes: new Uint8Array([1]),
      senderSigningKeyId: KEY_ID,
      signatureAlgorithm: "SLH-DSA-SHA2-256f",
      messageId: MESSAGE_ID,
      createdAt: CREATED_AT,
    })
  })

  it.each([
    [
      "a v2 single-seed recipient",
      {
        encryptedMlKemSeed: undefined,
        encryptedHqcSeed: undefined,
        encryptedKemSeed: encryptedSecret(64),
      },
    ],
    [
      "an HQC seed sealed at the ML-KEM length",
      { encryptedHqcSeed: encryptedSecret(64) },
    ],
    [
      "an ML-KEM seed sealed at the HQC length",
      { encryptedMlKemSeed: encryptedSecret(32) },
    ],
    [
      "a component-sized ML-KEM-1024 stored key",
      { storedKemPublicKey: new Uint8Array(1_568) },
    ],
    [
      "a stored composite key one byte short",
      { storedKemPublicKey: new Uint8Array(8_804) },
    ],
    ["the lone ML-KEM-1024 component algorithm", { kemAlgorithm: "ML-KEM-1024" }],
  ])("refuses to post an open with %s", async (_label, change) => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const request = openRequest()
    await expect(
      client.openPqEnvelope({
        ...request,
        recipient: { ...request.recipient, ...change } as never,
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" })
    expect(worker.messages).toHaveLength(0)
    client.dispose()
  })

  it("refuses to post an encryption signed with a v2-sized ML-DSA seed", async () => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const request = encryptRequest()
    await expect(
      client.encryptPqMessage({
        ...request,
        sign: { ...request.sign, encryptedSeed: encryptedSecret(32) },
      }),
    ).rejects.toMatchObject({ code: "ENCRYPTION_FAILED" })
    expect(worker.messages).toHaveLength(0)
    client.dispose()
  })

  it.each([
    [
      "a v2 single KEM seed",
      { publicKey: new Uint8Array(8_805), encryptedSeed: encryptedSecret(64) },
    ],
    [
      "no HQC seed",
      { publicKey: new Uint8Array(8_805), encryptedMlKemSeed: encryptedSecret(64) },
    ],
    [
      "a component-sized KEM key",
      {
        publicKey: new Uint8Array(1_568),
        encryptedMlKemSeed: encryptedSecret(64),
        encryptedHqcSeed: encryptedSecret(32),
      },
    ],
  ])("rejects a generated identity with %s", async (_label, kem) => {
    await expectResponseRejected(
      (client) => client.generateIdentityKeys(generateRequest()),
      {
        kem,
        signing: { publicKey: new Uint8Array(64), encryptedSeed: encryptedSecret(96) },
      },
    )
  })

  it("accepts a generated identity carrying exactly three sealed seeds", async () => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const pending = client.generateIdentityKeys(generateRequest())
    const rpc = worker.messages[0] as { id: string }
    const value = {
      kem: {
        publicKey: new Uint8Array(8_805),
        encryptedMlKemSeed: encryptedSecret(64),
        encryptedHqcSeed: encryptedSecret(32),
      },
      signing: { publicKey: new Uint8Array(64), encryptedSeed: encryptedSecret(96) },
    }
    worker.emit("message", { id: rpc.id, ok: true, value })
    await expect(pending).resolves.toEqual(value)
    client.dispose()
  })

  // Review Focus #4: a Worker whose hqc5.wasm cannot load answers every operation
  // with WORKER_UNAVAILABLE; the client must surface that code, never a verdict.
  it.each([
    [
      "generateIdentityKeys",
      (client: PqCryptoClient) => client.generateIdentityKeys(generateRequest()),
    ],
    [
      "encryptPqMessage",
      (client: PqCryptoClient) => client.encryptPqMessage(encryptRequest()),
    ],
    ["openPqEnvelope", (client: PqCryptoClient) => client.openPqEnvelope(openRequest())],
    [
      "verifySignedMessage",
      (client: PqCryptoClient) =>
        client.verifySignedMessage(verifySignedMessageRequest()),
    ],
  ] as const)("surfaces a Worker WORKER_UNAVAILABLE from %s", async (_label, invoke) => {
    browserGlobals(FakeWorker)
    const client = createPqCryptoClient()
    const worker = FakeWorker.instances[0]!
    const pending = invoke(client)
    const rpc = worker.messages[0] as { id: string }
    worker.emit("message", { id: rpc.id, ok: false, code: "WORKER_UNAVAILABLE" })
    await expect(pending).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" })
    client.dispose()
  })
})
