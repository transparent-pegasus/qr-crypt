// PQ cryptographic Worker RPC host.
// Hold the synchronous providers (provider-noble, provider-hqc with hqc5.wasm) only
// inside this Worker. Never return secret material (seeds, expanded secret keys, shared
// secrets, or derived key bytes) through postMessage; zeroize it in each operation's
// finally block. Decryption may return unverified plaintext-bearing inner CBOR for
// signer lookup; the caller must withhold it from UI until signature verification
// succeeds.
import { AppError, type ErrorCode } from "@/crypto/errors"
import { decodeSignedMessageV3, encodeSignedMessageV3 } from "@/crypto/pq/canonical-cbor"
import { loadHqc5WasmBytes } from "@/crypto/pq/hqc5-wasm-bytes"
import { encryptHybridKemV3, openHybridKemV3 } from "@/crypto/pq/hybrid-kem"
import {
  generateHqcSeed,
  generateMlKemSeed,
  generateSlhDsaSeed,
} from "@/crypto/pq/key-seeds"
import { signBody, verifySignedBody } from "@/crypto/pq/pq-signature"
import { resolveProviders, type PqProviders } from "@/crypto/pq/provider"
import { createHqc256FromBytes } from "@/crypto/pq/provider-hqc"
import { splitCompositeKemPublicKey } from "@/crypto/pq/profiles"
import { suiteComponents } from "@/crypto/pq/suites"
import {
  type PqWorkerOperation,
  type PqWorkerRpcRequest,
  type PqWorkerRpcResponse,
  validatePqWorkerRequest,
} from "@/crypto/pq/worker-client"
import type {
  EncryptPqMessageRequest,
  GenerateIdentityKeysRequest,
  GeneratedIdentityKeys,
  OpenedPqEnvelope,
  OpenPqEnvelopeRequest,
  VerifySignedMessageRequest,
  VerifySignedMessageResult,
} from "@/crypto/pq/worker-client"
import { zeroize } from "@/crypto/pq/zeroize"
import { decryptSecret } from "@/crypto/vault/decrypt-secret"
import { encryptSecret } from "@/crypto/vault/encrypt-secret"
import { bytesEqual, concatBytes, sha256 } from "@/lib/bytes"
import type {
  EncryptedSecret,
  PqMessageEnvelopeV3,
  SignedMessageBodyV3,
} from "@/schemas/domain"

let providersPromise: Promise<PqProviders> | undefined

// Once per Worker, on first use: hqc5.wasm must load and pass its startup KAT before
// any operation runs. Any failure is latched for the Worker's lifetime as
// WORKER_UNAVAILABLE; there is no retry and no main-thread fallback.
function ensureProviders(): Promise<PqProviders> {
  providersPromise ??= loadHqc5WasmBytes()
    .then(createHqc256FromBytes)
    .then(resolveProviders)
    .catch(() => {
      throw new AppError("WORKER_UNAVAILABLE")
    })
  return providersPromise
}

type IdentityKeyStage = "seed" | "keygen" | "public-key-digest" | "seed-encryption"

// Every failure inside an operation collapses to one public code (sanitizedCode),
// which is the right boundary but leaves a failing run unable to say which stage
// broke: a CSPRNG fault, keygen, SHA-256 and AES-GCM all arrive as
// ENCRYPTION_FAILED, and the two innermost of those are already sanitized before
// this frame sees them. Emit the stage under the test build only, and only
// allowlisted values: the stage label plus the error's class name or AppError
// code. Never the message, stack, cause, request payload or any byte array —
// docs/security/security-review.md forbids those on every surface, console included, and
// MODE is "test" only under vitest, so neither a production build nor a
// `vite dev` session with real key material can reach this.
function reportStage(stage: IdentityKeyStage, error: unknown): void {
  if (import.meta.env.MODE !== "test") return
  const kind =
    error instanceof AppError
      ? `AppError:${error.code}`
      : error instanceof Error
        ? error.name
        : typeof error
  console.error("[pq-worker-stage]", "generateIdentityKeys", stage, kind)
}

async function generateIdentityKeys(
  request: GenerateIdentityKeysRequest,
  { mlKem1024, hqc256, slhDsa256f }: PqProviders,
): Promise<GeneratedIdentityKeys> {
  let mlKemSeed: Uint8Array | undefined
  let hqcSeed: Uint8Array | undefined
  let slhDsaSeed: Uint8Array | undefined
  let mlKemSecretKey: Uint8Array | undefined
  let hqcSecretKey: Uint8Array | undefined
  let slhDsaSecretKey: Uint8Array | undefined
  let stage: IdentityKeyStage = "seed"
  try {
    // Three independent CSPRNG calls: no component shares a seed with another.
    mlKemSeed = generateMlKemSeed()
    hqcSeed = generateHqcSeed()
    slhDsaSeed = generateSlhDsaSeed()
    stage = "keygen"
    const mlKemKeys = mlKem1024.keygen(mlKemSeed)
    mlKemSecretKey = mlKemKeys.secretKey
    const hqcKeys = hqc256.keygen(hqcSeed)
    hqcSecretKey = hqcKeys.secretKey
    const slhDsaKeys = slhDsa256f.keygen(slhDsaSeed)
    slhDsaSecretKey = slhDsaKeys.secretKey
    stage = "public-key-digest"
    const [mlKemPublicKeySha256, hqcPublicKeySha256, slhDsaPublicKeySha256] =
      await Promise.all([
        sha256(mlKemKeys.publicKey),
        sha256(hqcKeys.publicKey),
        sha256(slhDsaKeys.publicKey),
      ])
    stage = "seed-encryption"
    // allSettled, not all: `all` rejects on the first failure while a sibling
    // encryption is still inside crypto.subtle, so the handler would return and
    // the finally would zeroize with an operation still in flight, and a second
    // rejection would surface as an unhandled rejection.
    const encrypted = await Promise.allSettled([
      encryptSecret({
        vaultKey: request.vaultKey,
        plaintextSecret: mlKemSeed,
        aad: {
          identityId: request.identityId,
          role: "ml-kem-seed",
          algorithm: mlKem1024.algorithm,
          keyId: request.kemKeyId,
          publicKeySha256: mlKemPublicKeySha256,
        },
      }),
      encryptSecret({
        vaultKey: request.vaultKey,
        plaintextSecret: hqcSeed,
        aad: {
          identityId: request.identityId,
          role: "hqc-seed",
          algorithm: hqc256.algorithm,
          keyId: request.kemKeyId,
          publicKeySha256: hqcPublicKeySha256,
        },
      }),
      encryptSecret({
        vaultKey: request.vaultKey,
        plaintextSecret: slhDsaSeed,
        aad: {
          identityId: request.identityId,
          role: "slh-dsa-seed",
          algorithm: slhDsa256f.algorithm,
          keyId: request.signingKeyId,
          publicKeySha256: slhDsaPublicKeySha256,
        },
      }),
    ])
    const rejected = encrypted.find((result) => result.status === "rejected")
    if (rejected !== undefined) throw rejected.reason
    const [encryptedMlKemSeed, encryptedHqcSeed, encryptedSlhDsaSeed] = encrypted.map(
      (result) => (result as PromiseFulfilledResult<EncryptedSecret>).value,
    ) as [EncryptedSecret, EncryptedSecret, EncryptedSecret]
    return {
      kem: {
        publicKey: concatBytes(mlKemKeys.publicKey, hqcKeys.publicKey),
        encryptedMlKemSeed,
        encryptedHqcSeed,
      },
      signing: {
        publicKey: Uint8Array.from(slhDsaKeys.publicKey),
        encryptedSeed: encryptedSlhDsaSeed,
      },
    }
  } catch (error) {
    reportStage(stage, error)
    throw error
  } finally {
    zeroize(mlKemSeed, hqcSeed, slhDsaSeed, mlKemSecretKey, hqcSecretKey, slhDsaSecretKey)
  }
}

async function encryptPqMessage(
  request: EncryptPqMessageRequest,
  providers: PqProviders,
): Promise<PqMessageEnvelopeV3> {
  const components = suiteComponents(request.suite)
  const plaintext = Uint8Array.from(request.plaintext)
  let signingSeed: Uint8Array | undefined
  let signingSecretKey: Uint8Array | undefined
  let signatureValue: Uint8Array | undefined
  let innerBytes: Uint8Array | undefined
  try {
    const sign = request.sign
    if (sign.algorithm !== components.signature) {
      throw new AppError("ENCRYPTION_FAILED")
    }
    const provider = providers.slhDsa256f
    signingSeed = await decryptSecret({
      vaultKey: sign.vaultKey,
      secret: sign.encryptedSeed,
      aad: {
        identityId: sign.identityId,
        role: "slh-dsa-seed",
        algorithm: sign.algorithm,
        keyId: sign.senderSigningKeyId,
        publicKeySha256: await sha256(sign.storedPublicKey),
      },
    })
    const generated = provider.keygen(signingSeed)
    signingSecretKey = generated.secretKey
    if (!bytesEqual(generated.publicKey, sign.storedPublicKey)) {
      throw new AppError("ENCRYPTION_FAILED")
    }
    const body: SignedMessageBodyV3 = {
      version: 3,
      messageId: Uint8Array.from(request.messageId),
      createdAt: request.createdAt,
      recipientKemKeyId: request.recipientKemKeyId,
      plaintext,
      senderSigningKeyId: sign.senderSigningKeyId,
    }
    const signature = await signBody({
      provider,
      body,
      secretKey: signingSecretKey,
      recipientKemPublicKey: request.recipientKemPublicKey,
    })
    signatureValue = signature.value
    innerBytes = encodeSignedMessageV3({ body, signature })
    // An IV collision alone does not repeat a PQ message key: every encapsulation
    // supplies fresh ML-KEM-1024 and HQC-256 shared secrets.
    return await encryptHybridKemV3({
      suite: request.suite,
      recipientKemKeyId: request.recipientKemKeyId,
      recipientKemPublicKey: request.recipientKemPublicKey,
      innerPlaintext: innerBytes,
      providers,
    })
  } finally {
    zeroize(plaintext, signingSeed, signingSecretKey, signatureValue, innerBytes)
  }
}

async function openPqEnvelope(
  request: OpenPqEnvelopeRequest,
  providers: PqProviders,
): Promise<OpenedPqEnvelope> {
  const { envelope, recipient } = request
  const components = suiteComponents(envelope.suite)
  const { mlKem1024, hqc256 } = providers
  let mlKemSeed: Uint8Array | undefined
  let hqcSeed: Uint8Array | undefined
  let mlKemSecretKey: Uint8Array | undefined
  let hqcSecretKey: Uint8Array | undefined
  let decrypted: Uint8Array | undefined
  let parsedPlaintext: Uint8Array | undefined
  let parsedSignature: Uint8Array | undefined
  try {
    if (
      recipient.kemAlgorithm !== components.kem ||
      recipient.kemKeyId !== envelope.recipientKemKeyId
    ) {
      throw new AppError("DECRYPTION_FAILED")
    }
    const { mlKemPublicKey, hqcPublicKey } = splitCompositeKemPublicKey(
      recipient.storedKemPublicKey,
    )
    const [mlKemPublicKeySha256, hqcPublicKeySha256] = await Promise.all([
      sha256(mlKemPublicKey),
      sha256(hqcPublicKey),
    ])
    // allSettled, as in generateIdentityKeys; and every seed that did open is kept
    // before failing, so the finally wipes it.
    const [mlKemOpened, hqcOpened] = await Promise.allSettled([
      decryptSecret({
        vaultKey: recipient.vaultKey,
        secret: recipient.encryptedMlKemSeed,
        aad: {
          identityId: recipient.identityId,
          role: "ml-kem-seed",
          algorithm: mlKem1024.algorithm,
          keyId: recipient.kemKeyId,
          publicKeySha256: mlKemPublicKeySha256,
        },
      }),
      decryptSecret({
        vaultKey: recipient.vaultKey,
        secret: recipient.encryptedHqcSeed,
        aad: {
          identityId: recipient.identityId,
          role: "hqc-seed",
          algorithm: hqc256.algorithm,
          keyId: recipient.kemKeyId,
          publicKeySha256: hqcPublicKeySha256,
        },
      }),
    ])
    if (mlKemOpened.status === "fulfilled") mlKemSeed = mlKemOpened.value
    if (hqcOpened.status === "fulfilled") hqcSeed = hqcOpened.value
    if (mlKemSeed === undefined || hqcSeed === undefined) {
      throw new AppError("DECRYPTION_FAILED")
    }
    const mlKemKeys = mlKem1024.keygen(mlKemSeed)
    mlKemSecretKey = mlKemKeys.secretKey
    const hqcKeys = hqc256.keygen(hqcSeed)
    hqcSecretKey = hqcKeys.secretKey
    // Both halves of the stored composite key must regenerate before either
    // decapsulation runs; a substituted record fails closed here.
    const mlKemMatches = bytesEqual(mlKemKeys.publicKey, mlKemPublicKey)
    const hqcMatches = bytesEqual(hqcKeys.publicKey, hqcPublicKey)
    if (!mlKemMatches || !hqcMatches) throw new AppError("DECRYPTION_FAILED")
    decrypted = await openHybridKemV3({
      envelope,
      mlKemSecretKey,
      hqcSecretKey,
      recipientKemPublicKey: recipient.storedKemPublicKey,
      providers,
    })

    const signed = decodeSignedMessageV3(decrypted)
    parsedPlaintext = signed.body.plaintext
    parsedSignature = signed.signature.value
    if (
      signed.body.recipientKemKeyId !== envelope.recipientKemKeyId ||
      signed.signature.algorithm !== components.signature
    ) {
      throw new AppError("DECRYPTION_FAILED")
    }
    return {
      kind: "signed",
      signedMessageBytes: Uint8Array.from(decrypted),
      senderSigningKeyId: signed.body.senderSigningKeyId,
      signatureAlgorithm: signed.signature.algorithm,
    }
  } finally {
    zeroize(
      mlKemSeed,
      hqcSeed,
      mlKemSecretKey,
      hqcSecretKey,
      decrypted,
      parsedPlaintext,
      parsedSignature,
    )
  }
}

async function verifySignedMessage(
  request: VerifySignedMessageRequest,
  { slhDsa256f }: PqProviders,
): Promise<VerifySignedMessageResult> {
  const encoded = Uint8Array.from(request.signedMessageBytes)
  let plaintext: Uint8Array | undefined
  let signatureBytes: Uint8Array | undefined
  try {
    const signed = decodeSignedMessageV3(encoded)
    plaintext = signed.body.plaintext
    signatureBytes = signed.signature.value
    if (signed.signature.algorithm !== request.algorithm) return { valid: false }
    const valid = await verifySignedBody({
      provider: slhDsa256f,
      body: signed.body,
      signature: signed.signature,
      senderPublicKey: request.senderPublicKey,
      recipientKemPublicKey: request.recipientKemPublicKey,
    })
    return valid
      ? {
          valid: true,
          plaintext: Uint8Array.from(signed.body.plaintext),
          messageId: Uint8Array.from(signed.body.messageId),
          createdAt: signed.body.createdAt,
        }
      : { valid: false }
  } catch {
    return { valid: false }
  } finally {
    zeroize(encoded, plaintext, signatureBytes)
  }
}

function fallbackCode(operation: PqWorkerOperation): ErrorCode {
  switch (operation) {
    case "generateIdentityKeys":
    case "encryptPqMessage":
      return "ENCRYPTION_FAILED"
    case "openPqEnvelope":
      return "DECRYPTION_FAILED"
    case "verifySignedMessage":
      return "SIGNATURE_INVALID"
  }
}

function sanitizedCode(error: unknown, operation: PqWorkerOperation): ErrorCode {
  // Collapse failures into public errors for each RPC operation without exposing
  // internal CBOR/WebCrypto/noble/WASM stages to the caller. Only a signature mismatch
  // becomes a public verification error code. An engine that cannot run stays
  // distinguishable as WORKER_UNAVAILABLE.
  if (
    error instanceof AppError &&
    (error.code === "UNSUPPORTED_ALGORITHM" || error.code === "WORKER_UNAVAILABLE")
  ) {
    return error.code
  }
  return fallbackCode(operation)
}

function isOperation(value: unknown): value is PqWorkerOperation {
  return (
    value === "generateIdentityKeys" ||
    value === "encryptPqMessage" ||
    value === "openPqEnvelope" ||
    value === "verifySignedMessage"
  )
}

export async function handlePqWorkerRequest(
  request: PqWorkerRpcRequest,
): Promise<PqWorkerRpcResponse> {
  const id =
    typeof request?.id === "string" && request.id.length <= 128 ? request.id : "invalid"
  if (!isOperation(request?.operation)) {
    return { id, ok: false, code: "WORKER_UNAVAILABLE" }
  }
  const operation = request.operation
  try {
    validatePqWorkerRequest(operation, request.payload)
    // Before the switch, never inside an operation: verifySignedMessage's own catch
    // must not turn an engine that cannot start into { valid: false }.
    const providers = await ensureProviders()
    let value: unknown
    switch (operation) {
      case "generateIdentityKeys":
        value = await generateIdentityKeys(
          request.payload as GenerateIdentityKeysRequest,
          providers,
        )
        break
      case "encryptPqMessage":
        value = await encryptPqMessage(
          request.payload as EncryptPqMessageRequest,
          providers,
        )
        break
      case "openPqEnvelope":
        value = await openPqEnvelope(request.payload as OpenPqEnvelopeRequest, providers)
        break
      case "verifySignedMessage":
        value = await verifySignedMessage(
          request.payload as VerifySignedMessageRequest,
          providers,
        )
        break
    }
    return { id, ok: true, value }
  } catch (error) {
    return { id, ok: false, code: sanitizedCode(error, operation) }
  } finally {
    const payload =
      typeof request.payload === "object" && request.payload !== null
        ? (request.payload as Record<string, unknown>)
        : undefined
    const sensitiveRequest =
      operation === "encryptPqMessage"
        ? payload?.["plaintext"]
        : operation === "verifySignedMessage"
          ? payload?.["signedMessageBytes"]
          : undefined
    if (sensitiveRequest instanceof Uint8Array) zeroize(sensitiveRequest)
  }
}

function exactOwnedBuffer(view: Uint8Array): ArrayBuffer | undefined {
  if (
    view.buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer
  }
  return undefined
}

// Do not transfer secret results (plaintext / signedMessageBytes). Transfer only
// exact-length owned ArrayBuffers containing public artifacts.
function publicTransferables(
  operation: PqWorkerOperation,
  response: PqWorkerRpcResponse,
): ArrayBuffer[] {
  if (!response.ok || typeof response.value !== "object" || response.value === null) {
    return []
  }
  const value = response.value as Record<string, unknown>
  const views: Uint8Array[] = []
  if (operation === "generateIdentityKeys") {
    const kem = value["kem"] as Record<string, unknown> | undefined
    const signing = value["signing"] as Record<string, unknown> | undefined
    if (kem?.["publicKey"] instanceof Uint8Array) views.push(kem["publicKey"])
    if (signing?.["publicKey"] instanceof Uint8Array) views.push(signing["publicKey"])
  } else if (operation === "encryptPqMessage") {
    for (const key of ["kemCiphertext", "iv", "ciphertext"] as const) {
      if (value[key] instanceof Uint8Array) views.push(value[key])
    }
  }
  const buffers = new Set<ArrayBuffer>()
  for (const view of views) {
    const buffer = exactOwnedBuffer(view)
    if (buffer !== undefined) buffers.add(buffer)
  }
  return [...buffers]
}

export function wipeNonTransferred(
  response: PqWorkerRpcResponse,
  transferred: readonly ArrayBuffer[],
): void {
  if (!response.ok) return
  const transferredBuffers = new Set(transferred)
  const wipeValue = (value: unknown): void => {
    if (value instanceof Uint8Array) {
      if (
        !(value.buffer instanceof ArrayBuffer) ||
        !transferredBuffers.has(value.buffer)
      ) {
        zeroize(value)
      }
      return
    }
    if (typeof value !== "object" || value === null) return
    for (const field of Object.values(value)) wipeValue(field)
  }
  wipeValue(response.value)
}

interface WorkerScopeLike {
  document?: unknown
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<PqWorkerRpcRequest>) => void,
  ): void
  postMessage(message: PqWorkerRpcResponse, transfer: Transferable[]): void
}

const possibleWorkerScope = globalThis as unknown as Partial<WorkerScopeLike>
if (
  possibleWorkerScope.document === undefined &&
  typeof possibleWorkerScope.addEventListener === "function" &&
  typeof possibleWorkerScope.postMessage === "function"
) {
  const workerScope = possibleWorkerScope as WorkerScopeLike
  workerScope.addEventListener("message", (event) => {
    void handlePqWorkerRequest(event.data).then((response) => {
      const operation = isOperation(event.data?.operation)
        ? event.data.operation
        : "verifySignedMessage"
      const transferred = publicTransferables(operation, response)
      workerScope.postMessage(response, transferred)
      wipeNonTransferred(response, transferred)
    })
  })
}
