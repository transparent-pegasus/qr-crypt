// SLH-DSA-SHA2-256f signatures. The signing target is canonical CBOR for
// SignedMessageBodyV3 (canonical-cbor.signingTargetBytes), with the context
// slhDsaContextV3(recipient composite KEM public key). This module calls the
// synchronous provider directly and is therefore limited to the Worker and Node tests;
// never import it on the browser main thread.
import type { SlhDsaProvider } from "@/crypto/pq/provider"
import type { PqSignatureAlgorithm, SignedMessageBodyV3 } from "@/schemas/domain"
import { signingTargetBytes } from "@/crypto/pq/canonical-cbor"
import { slhDsaContextV3 } from "@/crypto/pq/wire-bytes"
import { zeroize } from "@/crypto/pq/zeroize"

interface SignBodyArgs {
  provider: SlhDsaProvider
  body: SignedMessageBodyV3
  secretKey: Uint8Array // Caller re-expands it from the seed and zeroizes it after the call.
  recipientKemPublicKey: Uint8Array // The key the message is sealed to.
}

interface SignedBodyResult {
  algorithm: PqSignatureAlgorithm
  value: Uint8Array
}

// Hedged: the provider draws fresh FIPS 205 opt_rand for every signature.
export async function signBody(args: SignBodyArgs): Promise<SignedBodyResult> {
  const context = await slhDsaContextV3(args.recipientKemPublicKey)
  const target = signingTargetBytes(args.body)
  try {
    return {
      algorithm: args.provider.algorithm,
      value: args.provider.sign(target, args.secretKey, context),
    }
  } finally {
    zeroize(target)
  }
}

interface VerifySignedBodyArgs {
  provider: SlhDsaProvider
  body: SignedMessageBodyV3
  signature: SignedBodyResult
  senderPublicKey: Uint8Array
  recipientKemPublicKey: Uint8Array // The verifier's own stored composite KEM key.
}

// Return only the verification result. When false, the caller must not display plaintext.
// A false result maps to SIGNATURE_INVALID.
export async function verifySignedBody(args: VerifySignedBodyArgs): Promise<boolean> {
  if (args.signature.algorithm !== args.provider.algorithm) return false
  const target = signingTargetBytes(args.body)
  try {
    const context = await slhDsaContextV3(args.recipientKemPublicKey)
    return args.provider.verify(
      args.signature.value,
      target,
      args.senderPublicKey,
      context,
    )
  } catch {
    return false
  } finally {
    zeroize(target)
  }
}
