// Signed-decryption orchestrator.
//
// Flow (frozen):
//   openPqEnvelope (Worker: both seeds → both public keys regenerate → both Decaps
//   → HKDF-SHA-512 → successful GCM authentication → inner-schema validation;
//   copies unverified plaintext-bearing CBOR to main)
//   → resolveSigningKey by the inner senderSigningKeyId (repository lookup)
//     → unknown key: {kind:"signed-key-unknown", senderSigningKeyId}
//       (withhold plaintext from UI; finally zeroizes the main-thread CBOR copy;
//       continue to the signing-key import path)
//     → known key: verifySignedMessage (context bound to the recipient's own stored
//       composite KEM public key) → return plaintext plus messageId / createdAt from
//       the verified signed body only, never from the pre-verification open
//       failure: AppError("SIGNATURE_INVALID") (do not display plaintext)
// createdAt is authenticated device-asserted metadata, not trusted time.
//
// Cross-binding: compare the outer suite, the recipient identity's
// algorithm and keyId,
// inner body.recipientKemKeyId / signature.algorithm / body.senderSigningKeyId /
// the resolved public key, and key lengths. Any mismatch is DECRYPTION_FAILED.
import type { PqCryptoClient } from "@/crypto/pq/worker-client"
import type {
  PostQuantumIdentity,
  PqDecryptResult,
  PqMessageEnvelopeV3,
  PqSignatureAlgorithm,
} from "@/schemas/domain"
import { AppError } from "@/crypto/errors"
import { KEM_SIZES, SIGNATURE_SIZES } from "@/crypto/pq/profiles"
import { suiteComponents } from "@/crypto/pq/suites"
import { zeroize } from "@/crypto/pq/zeroize"

interface ResolvedSigningKey {
  algorithm: PqSignatureAlgorithm
  publicKey: Uint8Array
  // Revocation state of the imported record. Do not use revoked keys even for
  // verification; treat them as unknown.
  revoked: boolean
}

type ResolveSigningKey = (
  senderSigningKeyId: string,
) => Promise<ResolvedSigningKey | undefined>

export interface DecryptPqMessageArgs {
  client: PqCryptoClient
  envelope: PqMessageEnvelopeV3
  recipient: PostQuantumIdentity
  vaultKey: CryptoKey
  resolveSigningKey: ResolveSigningKey
}

export async function decryptPqMessage(
  args: DecryptPqMessageArgs,
): Promise<PqDecryptResult> {
  const components = suiteComponents(args.envelope.suite)
  if (
    args.recipient.kem.algorithm !== components.kem ||
    args.recipient.kem.keyId !== args.envelope.recipientKemKeyId ||
    args.recipient.kem.publicKey.byteLength !== KEM_SIZES[components.kem].publicKeyBytes
  ) {
    throw new AppError("DECRYPTION_FAILED")
  }

  const opened = await args.client.openPqEnvelope({
    envelope: args.envelope,
    recipient: {
      identityId: args.recipient.id,
      kemAlgorithm: args.recipient.kem.algorithm,
      kemKeyId: args.recipient.kem.keyId,
      encryptedMlKemSeed: args.recipient.kem.encryptedMlKemSeed,
      encryptedHqcSeed: args.recipient.kem.encryptedHqcSeed,
      storedKemPublicKey: args.recipient.kem.publicKey,
      vaultKey: args.vaultKey,
    },
  })

  try {
    if (opened.signatureAlgorithm !== components.signature) {
      throw new AppError("DECRYPTION_FAILED")
    }
    const resolved = await args.resolveSigningKey(opened.senderSigningKeyId)
    if (resolved === undefined || resolved.revoked) {
      return {
        kind: "signed-key-unknown",
        senderSigningKeyId: opened.senderSigningKeyId,
      }
    }
    if (
      resolved.algorithm !== components.signature ||
      resolved.publicKey.byteLength !==
        SIGNATURE_SIZES[components.signature].publicKeyBytes
    ) {
      throw new AppError("DECRYPTION_FAILED")
    }
    const verified = await args.client.verifySignedMessage({
      signedMessageBytes: opened.signedMessageBytes,
      senderPublicKey: resolved.publicKey,
      algorithm: resolved.algorithm,
      recipientKemPublicKey: args.recipient.kem.publicKey,
    })
    if (!verified.valid) throw new AppError("SIGNATURE_INVALID")
    return {
      kind: "signed-valid",
      plaintext: verified.plaintext,
      messageId: verified.messageId,
      createdAt: verified.createdAt,
      senderSigningKeyId: opened.senderSigningKeyId,
    }
  } finally {
    zeroize(opened.signedMessageBytes)
  }
}
