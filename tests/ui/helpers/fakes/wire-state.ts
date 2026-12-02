import type {
  PqMessageEnvelopeV3,
  PublicIdentityBundleV3,
  SymMessageEnvelopeV2,
} from "@/schemas/domain"
import { KEM_KEY_ID } from "./pq-fixtures"

let lastSymMessageEnvelope: SymMessageEnvelopeV2 | null = null
let lastPqEnvelope = initialPqEnvelope(128)
let lastPublicBundle: PublicIdentityBundleV3 | null = null

function initialPqEnvelope(ciphertextBytes: number): PqMessageEnvelopeV3 {
  return {
    version: 3,
    type: "pq-message-v3",
    suite: "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
    recipientKemKeyId: KEM_KEY_ID,
    kemCiphertext: new Uint8Array(15_989),
    iv: new Uint8Array(12),
    ciphertext: new Uint8Array(ciphertextBytes),
  }
}

export function getLastSymMessageEnvelope(): SymMessageEnvelopeV2 | null {
  return lastSymMessageEnvelope
}

export function setLastSymMessageEnvelope(
  envelope: SymMessageEnvelopeV2,
): void {
  lastSymMessageEnvelope = envelope
}

export function getLastPqEnvelope(): PqMessageEnvelopeV3 {
  return lastPqEnvelope
}

export function setLastPqEnvelope(envelope: PqMessageEnvelopeV3): void {
  lastPqEnvelope = envelope
}

export function getLastPublicBundle(): PublicIdentityBundleV3 | null {
  return lastPublicBundle
}

export function setLastPublicBundle(bundle: PublicIdentityBundleV3): void {
  lastPublicBundle = bundle
}

export function resetWireState(): void {
  lastSymMessageEnvelope = null
  lastPqEnvelope = initialPqEnvelope(32)
  lastPublicBundle = null
}
