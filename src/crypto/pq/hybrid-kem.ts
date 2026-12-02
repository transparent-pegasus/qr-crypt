// v3 hybrid KEM message layer. Worker-only: pq-crypto.worker.ts and Node tests import
// it; the browser main thread and the relay never do (main-thread-isolation.test.ts).
//
//   ML-KEM-1024 and HQC-256 encapsulation (composite key and ciphertext, ML-KEM first)
//   → kemTranscriptHashV3(suite, both public keys, both ciphertexts)
//   → HKDF-SHA-512(ikm = mlKemSs || hqcSs, salt = hkdfSaltV3(), info = hkdfInfoV3(...))
//   → AES-256-GCM under PqAadV3.
// Designed so that recovering the message key requires breaking both KEMs; no security
// proof is claimed for this exact composition (qr-protocol-v3.md §5). The symmetric
// mode (crypto/aes-gcm.ts) keeps its own HKDF-SHA-256 and never passes through here.
import type { PqProviders } from "@/crypto/pq/provider"
import type { PqMessageEnvelopeV3, WireSuite } from "@/schemas/domain"
import { toAppError } from "@/crypto/errors"
import { encodePqAadV3 } from "@/crypto/pq/canonical-cbor"
import {
  splitCompositeKemCiphertext,
  splitCompositeKemPublicKey,
} from "@/crypto/pq/profiles"
import { assertActiveSuite } from "@/crypto/pq/suites"
import { hkdfInfoV3, hkdfSaltV3, kemTranscriptHashV3 } from "@/crypto/pq/wire-bytes"
import { zeroize } from "@/crypto/pq/zeroize"
import { randomBytes } from "@/crypto/random"
import { concatBytes, sha256, toOwnedArrayBuffer } from "@/lib/bytes"
import { IV_BYTES } from "@/lib/limits"

// WebCrypto takes owned ArrayBuffers; a secret's copy is wiped once the call settles.
async function withOwnedCopy<T>(
  secret: Uint8Array,
  operation: (buffer: ArrayBuffer) => Promise<T>,
): Promise<T> {
  const buffer = toOwnedArrayBuffer(secret)
  try {
    return await operation(buffer)
  } finally {
    new Uint8Array(buffer).fill(0)
  }
}

async function deriveMessageKey(ikm: Uint8Array, info: Uint8Array): Promise<CryptoKey> {
  const material = await withOwnedCopy(ikm, (raw) =>
    crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]),
  )
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-512",
      salt: toOwnedArrayBuffer(hkdfSaltV3()),
      info: toOwnedArrayBuffer(info),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )
  if (key.extractable || key.type !== "secret") throw new Error("message key")
  return key
}

async function pqAadV3(
  suite: WireSuite,
  recipientKemKeyId: string,
  kemCiphertext: Uint8Array,
): Promise<ArrayBuffer> {
  return toOwnedArrayBuffer(
    encodePqAadV3({
      version: 3,
      type: "pq-message-v3",
      suite,
      recipientKemKeyId,
      kemCiphertextSha256: await sha256(kemCiphertext),
    }),
  )
}

interface EncryptHybridKemV3Args {
  suite: WireSuite
  recipientKemKeyId: string
  recipientKemPublicKey: Uint8Array // ML-KEM-1024 public key || HQC-256 public key.
  innerPlaintext: Uint8Array // Canonical SignedMessageV3; the caller owns and wipes it.
  providers: PqProviders
  iv?: Uint8Array // Test seam; otherwise a fresh 12B CSPRNG IV.
}

export async function encryptHybridKemV3(
  args: EncryptHybridKemV3Args,
): Promise<PqMessageEnvelopeV3> {
  let mlKemSharedSecret: Uint8Array | undefined
  let hqcSharedSecret: Uint8Array | undefined
  let ikm: Uint8Array | undefined
  let transcript: Uint8Array | undefined
  let info: Uint8Array | undefined
  try {
    assertActiveSuite(args.suite)
    const { mlKemPublicKey, hqcPublicKey } = splitCompositeKemPublicKey(
      args.recipientKemPublicKey,
    )
    const mlKem = args.providers.mlKem1024.encapsulate(mlKemPublicKey)
    mlKemSharedSecret = mlKem.sharedSecret
    const hqc = args.providers.hqc256.encapsulate(hqcPublicKey)
    hqcSharedSecret = hqc.sharedSecret
    const iv = args.iv ?? randomBytes(IV_BYTES)
    transcript = await kemTranscriptHashV3(
      args.suite,
      mlKemPublicKey,
      hqcPublicKey,
      mlKem.ciphertext,
      hqc.ciphertext,
    )
    info = hkdfInfoV3(args.suite, args.recipientKemKeyId, iv, transcript)
    ikm = concatBytes(mlKemSharedSecret, hqcSharedSecret)
    const key = await deriveMessageKey(ikm, info)
    const kemCiphertext = concatBytes(mlKem.ciphertext, hqc.ciphertext)
    const additionalData = await pqAadV3(
      args.suite,
      args.recipientKemKeyId,
      kemCiphertext,
    )
    const ciphertext = new Uint8Array(
      await withOwnedCopy(args.innerPlaintext, (plaintext) =>
        crypto.subtle.encrypt(
          { name: "AES-GCM", iv: toOwnedArrayBuffer(iv), additionalData, tagLength: 128 },
          key,
          plaintext,
        ),
      ),
    )
    return {
      version: 3,
      type: "pq-message-v3",
      suite: args.suite,
      recipientKemKeyId: args.recipientKemKeyId,
      kemCiphertext,
      iv,
      ciphertext,
    }
  } catch (error) {
    throw toAppError(error, "ENCRYPTION_FAILED")
  } finally {
    zeroize(mlKemSharedSecret, hqcSharedSecret, ikm, transcript, info)
  }
}

interface OpenHybridKemV3Args {
  envelope: PqMessageEnvelopeV3
  // Expanded from the Vault seeds after their public keys regenerated; caller wipes them.
  mlKemSecretKey: Uint8Array
  hqcSecretKey: Uint8Array
  recipientKemPublicKey: Uint8Array // The stored composite key both seeds regenerated.
  providers: PqProviders
}

// Returns the authenticated but still unverified inner SignedMessageV3 bytes; the
// caller wipes them.
export async function openHybridKemV3(args: OpenHybridKemV3Args): Promise<Uint8Array> {
  const { envelope } = args
  let mlKemSharedSecret: Uint8Array | undefined
  let hqcSharedSecret: Uint8Array | undefined
  let ikm: Uint8Array | undefined
  let transcript: Uint8Array | undefined
  let info: Uint8Array | undefined
  try {
    assertActiveSuite(envelope.suite)
    const { mlKemCiphertext, hqcCiphertext } = splitCompositeKemCiphertext(
      envelope.kemCiphertext,
    )
    const { mlKemPublicKey, hqcPublicKey } = splitCompositeKemPublicKey(
      args.recipientKemPublicKey,
    )
    // Both decapsulations always run: each implicitly rejects a tampered half with a
    // pseudorandom secret instead of failing early, and only GCM authentication decides.
    mlKemSharedSecret = args.providers.mlKem1024.decapsulate(
      mlKemCiphertext,
      args.mlKemSecretKey,
    )
    hqcSharedSecret = args.providers.hqc256.decapsulate(hqcCiphertext, args.hqcSecretKey)
    transcript = await kemTranscriptHashV3(
      envelope.suite,
      mlKemPublicKey,
      hqcPublicKey,
      mlKemCiphertext,
      hqcCiphertext,
    )
    info = hkdfInfoV3(envelope.suite, envelope.recipientKemKeyId, envelope.iv, transcript)
    ikm = concatBytes(mlKemSharedSecret, hqcSharedSecret)
    const key = await deriveMessageKey(ikm, info)
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toOwnedArrayBuffer(envelope.iv),
          additionalData: await pqAadV3(
            envelope.suite,
            envelope.recipientKemKeyId,
            envelope.kemCiphertext,
          ),
          tagLength: 128,
        },
        key,
        toOwnedArrayBuffer(envelope.ciphertext),
      ),
    )
  } catch (error) {
    throw toAppError(error, "DECRYPTION_FAILED")
  } finally {
    zeroize(mlKemSharedSecret, hqcSharedSecret, ikm, transcript, info)
  }
}
