// SLH-DSA-SHA2-256f signatures. The signing target is canonical CBOR for
// SignedMessageBodyV3 (canonical-cbor.signingTargetBytes), with context fixed to
// slhDsaContextV3(). This module calls the synchronous provider directly and is therefore
// limited to the Worker and Node tests; never import it on the browser main thread.
import type { SlhDsaProvider } from "@/crypto/pq/provider"
import type { PqSignatureAlgorithm, SignedMessageBodyV3 } from "@/schemas/domain"
import { signingTargetBytes } from "@/crypto/pq/canonical-cbor"
import { slhDsaContextV3 } from "@/crypto/pq/wire-bytes"
import { zeroize } from "@/crypto/pq/zeroize"

interface SignBodyArgs {
  provider: SlhDsaProvider
  body: SignedMessageBodyV3
  secretKey: Uint8Array // Caller re-expands it from the seed and zeroizes it after the call.
}

interface SignedBodyResult {
  algorithm: PqSignatureAlgorithm
  value: Uint8Array
}

// Hedged: the provider draws fresh FIPS 205 opt_rand for every signature.
export function signBody(args: SignBodyArgs): SignedBodyResult {
  const target = signingTargetBytes(args.body)
  try {
    return {
      algorithm: args.provider.algorithm,
      value: args.provider.sign(target, args.secretKey, slhDsaContextV3()),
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
}

// Return only the verification result. When false, the caller must not display plaintext.
// A false result maps to SIGNATURE_INVALID.
export function verifySignedBody(args: VerifySignedBodyArgs): boolean {
  if (args.signature.algorithm !== args.provider.algorithm) return false
  const target = signingTargetBytes(args.body)
  try {
    return args.provider.verify(
      args.signature.value,
      target,
      args.senderPublicKey,
      slhDsaContextV3(),
    )
  } catch {
    return false
  } finally {
    zeroize(target)
  }
}
