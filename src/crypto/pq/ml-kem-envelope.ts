// Main-thread facade for v3 PQ message encryption. It owns the recipient revocation,
// fingerprint trust, and signer status checks, derives the suite from the selected
// keys' actual algorithms via resolveSuite rather than from a preference, and delegates
// the cryptography to the encryptPqMessage Worker RPC, so the main thread never holds
// secret material or loads a PQ engine (the hybrid KEM lives in the Worker only).
import type { PqCryptoClient } from "@/crypto/pq/worker-client"
import type {
  PostQuantumIdentity,
  PqMessageEnvelopeV3,
  PqPublicBundleRecord,
} from "@/schemas/domain"
import { AppError, toAppError } from "@/crypto/errors"
import { randomBytes } from "@/crypto/random"
import { resolveSuite } from "@/crypto/pq/suites"
import { MAX_PLAINTEXT_BYTES, MESSAGE_ID_BYTES } from "@/lib/limits"

interface EncryptPqArgs {
  client: PqCryptoClient
  // Recipient: imported bundle that supplies the recipient KEM public key and keyId.
  recipient: PqPublicBundleRecord
  plaintext: Uint8Array
  // Local identity (signing side) plus the Vault key.
  sign: {
    identity: PostQuantumIdentity
    vaultKey: CryptoKey
  }
  now: number
}

export async function encryptPq(args: EncryptPqArgs): Promise<PqMessageEnvelopeV3> {
  try {
    if (
      !Number.isSafeInteger(args.now) ||
      args.now < 0 ||
      !(args.plaintext instanceof Uint8Array) ||
      args.plaintext.byteLength > MAX_PLAINTEXT_BYTES
    ) {
      throw new AppError("ENCRYPTION_FAILED")
    }
    if (args.recipient.revokedAt !== undefined) {
      throw new AppError("KEY_NOT_FOUND")
    }
    if (args.recipient.trust !== "fingerprint-confirmed") {
      // Parity with the revocation check above: an imported bundle whose fingerprint
      // was never compared out of band must not reach KEM encapsulation. The UI
      // filters first, so this is the backstop for any other caller.
      throw new AppError("KEY_NOT_FOUND")
    }
    if (args.sign.identity.status !== "active") {
      throw new AppError("ENCRYPTION_FAILED")
    }

    const suite = resolveSuite(
      args.recipient.kem.algorithm,
      args.sign.identity.signing.algorithm,
    )
    const sign = {
      senderSigningKeyId: args.sign.identity.signing.keyId,
      algorithm: args.sign.identity.signing.algorithm,
      vaultKey: args.sign.vaultKey,
      identityId: args.sign.identity.id,
      encryptedSeed: args.sign.identity.signing.encryptedSeed,
      storedPublicKey: args.sign.identity.signing.publicKey,
    }

    return await args.client.encryptPqMessage({
      suite,
      recipientKemKeyId: args.recipient.kem.keyId,
      recipientKemPublicKey: args.recipient.kem.publicKey,
      plaintext: args.plaintext,
      messageId: randomBytes(MESSAGE_ID_BYTES),
      createdAt: args.now,
      sign,
    })
  } catch (error) {
    throw toAppError(error, "ENCRYPTION_FAILED")
  }
}
