// @noble/post-quantum 0.7.1 adapter. The dependency must remain exactly pinned.
// noble API(0.7.1): ml_kem1024.keygen(seed64?) / .encapsulate(pk) /
// .decapsulate(ct, sk), slh_dsa_sha2_256f.keygen(seed96?) /
// .sign(msg, sk, { context, extraEntropy? }) / .verify(sig, msg, pk, { context }).
// Map context and extraEntropy into opts.
// Input and output lengths must match the constant table in profiles.ts; the adapter verifies them.
// Upstream has no independent audit; buffer cleanup does not establish
// constant-time JS/JIT execution or erase GC/native copies. See security-review.md §1.
import type { MlKemProvider, SlhDsaProvider } from "@/crypto/pq/provider"
import { ML_KEM_1024_SIZES, SIGNATURE_SIZES } from "@/crypto/pq/profiles"
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js"
import { slh_dsa_sha2_256f } from "@noble/post-quantum/slh-dsa.js"

const SLH_DSA_RANDOMNESS_BYTES = 32 // opt_rand is n bytes; n = 32 for SLH-DSA-SHA2-256f

interface NobleKem {
  keygen(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array }
  encapsulate(publicKey: Uint8Array): {
    cipherText: Uint8Array
    sharedSecret: Uint8Array
  }
  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array
}

interface NobleSlhDsa {
  keygen(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array }
  sign(
    message: Uint8Array,
    secretKey: Uint8Array,
    options: { context: Uint8Array; extraEntropy?: Uint8Array },
  ): Uint8Array
  verify(
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array,
    options: { context: Uint8Array },
  ): boolean
}

function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  )
}

function assertBytes(value: Uint8Array, expected: number, label: string): void {
  if (!isUint8Array(value) || value.byteLength !== expected) {
    throw new RangeError(`${label} length`)
  }
}

function assertMessage(value: Uint8Array, label: string): void {
  if (!isUint8Array(value)) throw new TypeError(label)
}

function ownedBytes(value: Uint8Array, sensitive = false): Uint8Array {
  if (
    value.buffer instanceof ArrayBuffer &&
    value.byteOffset === 0 &&
    value.byteLength === value.buffer.byteLength
  ) {
    return value
  }
  const owned = Uint8Array.from(value)
  if (sensitive) value.fill(0)
  return owned
}

function createKem(noble: NobleKem): MlKemProvider {
  const sizes = ML_KEM_1024_SIZES
  return Object.freeze({
    algorithm: sizes.algorithm,
    keygen(seed?: Uint8Array) {
      if (seed !== undefined) assertBytes(seed, sizes.seedBytes, "KEM seed")
      const generated = noble.keygen(seed)
      assertBytes(generated.publicKey, sizes.publicKeyBytes, "KEM public key output")
      assertBytes(generated.secretKey, sizes.secretKeyBytes, "KEM secret key output")
      return {
        publicKey: ownedBytes(generated.publicKey),
        secretKey: ownedBytes(generated.secretKey, true),
      }
    },
    encapsulate(publicKey: Uint8Array) {
      assertBytes(publicKey, sizes.publicKeyBytes, "KEM public key")
      const encapsulated = noble.encapsulate(publicKey)
      assertBytes(encapsulated.cipherText, sizes.ciphertextBytes, "KEM ciphertext output")
      assertBytes(
        encapsulated.sharedSecret,
        sizes.sharedSecretBytes,
        "KEM shared secret output",
      )
      return {
        ciphertext: ownedBytes(encapsulated.cipherText),
        sharedSecret: ownedBytes(encapsulated.sharedSecret, true),
      }
    },
    decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array) {
      assertBytes(ciphertext, sizes.ciphertextBytes, "KEM ciphertext")
      assertBytes(secretKey, sizes.secretKeyBytes, "KEM secret key")
      const sharedSecret = noble.decapsulate(ciphertext, secretKey)
      assertBytes(sharedSecret, sizes.sharedSecretBytes, "KEM shared secret output")
      return ownedBytes(sharedSecret, true)
    },
  })
}

function createSlhDsa(noble: NobleSlhDsa): SlhDsaProvider {
  const sizes = SIGNATURE_SIZES["SLH-DSA-SHA2-256f"]
  return Object.freeze({
    algorithm: sizes.algorithm,
    keygen(seed?: Uint8Array) {
      if (seed !== undefined) assertBytes(seed, sizes.seedBytes, "SLH-DSA seed")
      const generated = noble.keygen(seed)
      assertBytes(generated.publicKey, sizes.publicKeyBytes, "SLH-DSA public key output")
      assertBytes(generated.secretKey, sizes.secretKeyBytes, "SLH-DSA secret key output")
      return {
        publicKey: ownedBytes(generated.publicKey),
        secretKey: ownedBytes(generated.secretKey, true),
      }
    },
    sign(
      message: Uint8Array,
      secretKey: Uint8Array,
      context: Uint8Array,
      extraEntropy?: Uint8Array,
    ) {
      assertMessage(message, "SLH-DSA message")
      assertBytes(secretKey, sizes.secretKeyBytes, "SLH-DSA secret key")
      assertMessage(context, "SLH-DSA context")
      if (context.byteLength > 255) throw new RangeError("SLH-DSA context length")
      if (extraEntropy !== undefined) {
        assertBytes(extraEntropy, SLH_DSA_RANDOMNESS_BYTES, "SLH-DSA extra entropy")
      }
      const signature = noble.sign(message, secretKey, {
        context,
        ...(extraEntropy !== undefined ? { extraEntropy } : {}),
      })
      assertBytes(signature, sizes.signatureBytes, "SLH-DSA signature output")
      return ownedBytes(signature)
    },
    verify(
      signature: Uint8Array,
      message: Uint8Array,
      publicKey: Uint8Array,
      context: Uint8Array,
    ) {
      assertMessage(signature, "SLH-DSA signature")
      assertMessage(message, "SLH-DSA message")
      assertBytes(publicKey, sizes.publicKeyBytes, "SLH-DSA public key")
      assertMessage(context, "SLH-DSA context")
      if (context.byteLength > 255) throw new RangeError("SLH-DSA context length")
      // FIPS 205 Algorithm 20 step 1: a wrong-length signature is invalid, not an error.
      if (signature.byteLength !== sizes.signatureBytes) return false
      try {
        return noble.verify(signature, message, publicKey, { context })
      } catch {
        return false
      }
    },
  })
}

export function createNobleKem1024(): MlKemProvider {
  return createKem(ml_kem1024)
}

export function createNobleSlhDsa256f(): SlhDsaProvider {
  return createSlhDsa(slh_dsa_sha2_256f)
}
