// Key-generation seeds: ML-KEM-1024 64B (FIPS 203), HQC-256 32B (HQC-5 v5.1.0
// seed_kem), SLH-DSA-SHA2-256f 96B (FIPS 205 SK.seed || SK.prf || PK.seed).
// No two components may share a seed or the output of one CSPRNG call
// (tests pin that the generation paths make separate randomBytes calls).
import { randomBytes } from "@/crypto/random"
import { HQC_SEED_BYTES, ML_KEM_SEED_BYTES, SLH_DSA_SEED_BYTES } from "@/lib/limits"

export function generateMlKemSeed(): Uint8Array {
  return randomBytes(ML_KEM_SEED_BYTES)
}

export function generateHqcSeed(): Uint8Array {
  return randomBytes(HQC_SEED_BYTES)
}

export function generateSlhDsaSeed(): Uint8Array {
  return randomBytes(SLH_DSA_SEED_BYTES)
}
