import { bench, describe } from "vitest"
import { encryptHybridKemV3, openHybridKemV3 } from "@/crypto/pq/hybrid-kem"
import { resolveProviders } from "@/crypto/pq/provider"
import { slhDsaContextV3 } from "@/crypto/pq/wire-bytes"
import { toBase64Url } from "@/lib/base64url"
import { concatBytes } from "@/lib/bytes"
import type { WireSuite } from "@/schemas/domain"
import { createNodeHqc256 } from "../../helpers/hqc-node"
import { fixedIdentity } from "../../helpers/pq-fixtures"
import { createInProcessPqClient } from "../../setup/pq-in-process-client"

const SUITE: WireSuite = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
const providers = resolveProviders(await createNodeHqc256())
const { mlKem1024: kem, hqc256: hqc, slhDsa256f: slhDsa } = providers
const kemSeed = new Uint8Array(64).fill(0x41)
const hqcSeed = new Uint8Array(32).fill(0x43)
const slhDsaSeed = new Uint8Array(96).fill(0x42)
const kemKeys = kem.keygen(kemSeed)
const hqcKeys = hqc.keygen(hqcSeed)
const slhDsaKeys = slhDsa.keygen(slhDsaSeed)
const kemEncapsulated = kem.encapsulate(kemKeys.publicKey)
const hqcEncapsulated = hqc.encapsulate(hqcKeys.publicKey)
const message = new TextEncoder().encode("maximum PQ benchmark message")

const recipientKemKeyId = toBase64Url(new Uint8Array(16).fill(0x44))
const recipientKemPublicKey = concatBytes(kemKeys.publicKey, hqcKeys.publicKey)
const context = await slhDsaContextV3(recipientKemPublicKey)
const signature = slhDsa.sign(message, slhDsaKeys.secretKey, context)
// The size of a signed inner message carrying an empty plaintext.
const innerPlaintext = new Uint8Array(50_059)
const envelope = await encryptHybridKemV3({
  suite: SUITE,
  recipientKemKeyId,
  recipientKemPublicKey,
  innerPlaintext,
  providers,
})

const client = createInProcessPqClient()
const { identity, vaultKey } = await fixedIdentity()
const plaintext = new TextEncoder().encode("end-to-end v3 benchmark message")
function encryptRequest() {
  return {
    suite: SUITE,
    recipientKemKeyId: identity.kem.keyId,
    recipientKemPublicKey: identity.kem.publicKey,
    plaintext: Uint8Array.from(plaintext), // The Worker wipes each request's plaintext.
    messageId: new Uint8Array(16).fill(0x45),
    createdAt: 1_700_000_000_000,
    sign: {
      senderSigningKeyId: identity.signing.keyId,
      algorithm: identity.signing.algorithm,
      vaultKey,
      identityId: identity.id,
      encryptedSeed: identity.signing.encryptedSeed,
      storedPublicKey: identity.signing.publicKey,
    },
  }
}
const sealed = await client.encryptPqMessage(encryptRequest())

describe("maximum PQ primitives", () => {
  bench("ML-KEM-1024 keygen", () => {
    void kem.keygen(kemSeed)
  })
  bench("ML-KEM-1024 encapsulate", () => {
    void kem.encapsulate(kemKeys.publicKey)
  })
  bench("ML-KEM-1024 decapsulate", () => {
    void kem.decapsulate(kemEncapsulated.ciphertext, kemKeys.secretKey)
  })
  bench("HQC-256 keygen (hqc5.wasm)", () => {
    void hqc.keygen(hqcSeed)
  })
  bench("HQC-256 encapsulate (hqc5.wasm)", () => {
    void hqc.encapsulate(hqcKeys.publicKey)
  })
  bench("HQC-256 decapsulate (hqc5.wasm)", () => {
    void hqc.decapsulate(hqcEncapsulated.ciphertext, hqcKeys.secretKey)
  })
  bench("SLH-DSA-SHA2-256f keygen", () => {
    void slhDsa.keygen(slhDsaSeed)
  })
  bench("SLH-DSA-SHA2-256f sign", () => {
    void slhDsa.sign(message, slhDsaKeys.secretKey, context)
  })
  bench("SLH-DSA-SHA2-256f verify", () => {
    void slhDsa.verify(signature, message, slhDsaKeys.publicKey, context)
  })
})

describe("v3 hybrid KEM combiner (HKDF-SHA-512 + AES-256-GCM, 50,059 B inner)", () => {
  bench("encryptHybridKemV3", async () => {
    await encryptHybridKemV3({
      suite: SUITE,
      recipientKemKeyId,
      recipientKemPublicKey,
      innerPlaintext,
      providers,
    })
  })
  bench("openHybridKemV3", async () => {
    await openHybridKemV3({
      envelope,
      mlKemSecretKey: kemKeys.secretKey,
      hqcSecretKey: hqcKeys.secretKey,
      recipientKemPublicKey,
      providers,
    })
  })
})

describe("v3 end-to-end in the Worker handler", () => {
  bench("encryptPqMessage (Vault open, SLH-DSA sign, hybrid KEM)", async () => {
    await client.encryptPqMessage(encryptRequest())
  })
  bench("openPqEnvelope + verifySignedMessage", async () => {
    const opened = await client.openPqEnvelope({
      envelope: sealed,
      recipient: {
        identityId: identity.id,
        kemAlgorithm: identity.kem.algorithm,
        kemKeyId: identity.kem.keyId,
        encryptedMlKemSeed: identity.kem.encryptedMlKemSeed,
        encryptedHqcSeed: identity.kem.encryptedHqcSeed,
        storedKemPublicKey: identity.kem.publicKey,
        vaultKey,
      },
    })
    await client.verifySignedMessage({
      signedMessageBytes: opened.signedMessageBytes,
      senderPublicKey: identity.signing.publicKey,
      algorithm: identity.signing.algorithm,
      recipientKemPublicKey: identity.kem.publicKey,
    })
  })
})
