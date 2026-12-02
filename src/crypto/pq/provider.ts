// PQ provider interfaces; strictly preserve the synchronous contract.
// provider-noble.ts implements ML-KEM-1024 and SLH-DSA-SHA2-256f, and provider-hqc.ts
// implements HQC-256. Do not couple cryptographic operations directly to a package or
// the WASM module; always invoke them through these interfaces.
// Caution: never run the synchronous providers on the UI thread.
// In browsers, hold them only inside the Worker (pq-crypto.worker.ts); only Node tests
// may import them directly.
import type { ML_KEM_COMPONENT_ALGORITHM, PqSignatureAlgorithm } from "@/schemas/domain"
import type { HqcKemProvider } from "@/crypto/pq/provider-hqc"
import { createNobleKem1024, createNobleSlhDsa256f } from "@/crypto/pq/provider-noble"

export type { HqcKemProvider }

export interface MlKemProvider {
  readonly algorithm: typeof ML_KEM_COMPONENT_ALGORITHM

  keygen(seed?: Uint8Array): {
    publicKey: Uint8Array
    secretKey: Uint8Array
  }

  encapsulate(publicKey: Uint8Array): {
    ciphertext: Uint8Array
    sharedSecret: Uint8Array
  }

  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array
}

export interface SlhDsaProvider {
  readonly algorithm: PqSignatureAlgorithm

  keygen(seed?: Uint8Array): {
    publicKey: Uint8Array
    secretKey: Uint8Array
  }

  // Hedged with fresh randomness unless extraEntropy (32 B, FIPS 205 opt_rand) is given.
  sign(
    message: Uint8Array,
    secretKey: Uint8Array,
    context: Uint8Array,
    extraEntropy?: Uint8Array,
  ): Uint8Array

  verify(
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array,
    context: Uint8Array,
  ): boolean
}

export interface PqProviders {
  readonly mlKem1024: MlKemProvider
  readonly hqc256: HqcKemProvider
  readonly slhDsa256f: SlhDsaProvider
}

// hqc256 comes from createHqc256FromBytes, which already passed its startup KAT.
export function resolveProviders(hqc256: HqcKemProvider): PqProviders {
  return Object.freeze({
    mlKem1024: createNobleKem1024(),
    hqc256,
    slhDsa256f: createNobleSlhDsa256f(),
  })
}
