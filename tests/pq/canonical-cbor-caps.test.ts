// This file isolates the pure entry-count boundaries: 9 rejected, 8 accepted on a generic
// map, and the v3 public identity bundle sitting exactly at the 13-entry aggregate cap.
// The golden file's cap tests sit at maximum artifact size with ten top-level entries.
import { describe, expect, it } from "vitest"
import { AppError } from "@/crypto/errors"
import {
  decodeCanonicalCbor,
  decodePublicIdentityBundleV3,
  encodeCanonicalCbor,
  encodePublicIdentityBundleV3,
} from "@/crypto/pq/canonical-cbor"

const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"

describe("canonical CBOR structural caps", () => {
  it("rejects a canonical map with more entries than any protocol shape (9 > 8)", () => {
    const value: Record<string, number> = {}
    for (let index = 0; index < 9; index += 1) value[`k${index}`] = index
    const bytes = encodeCanonicalCbor(value)
    let caught: unknown
    try {
      decodeCanonicalCbor(bytes)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe("INVALID_QR_PAYLOAD")
  })

  it("still accepts the largest active shape size (8 entries)", () => {
    const value: Record<string, number> = {}
    for (let index = 0; index < 8; index += 1) value[`k${index}`] = index
    expect(decodeCanonicalCbor(encodeCanonicalCbor(value))).toEqual(value)
  })

  it("accepts the named v3 identity bundle at 13 aggregate entries and rejects 14", () => {
    const bundle = {
      version: 3 as const,
      type: "pq-public-identity-v3" as const,
      identityId: KEY_ID,
      name: "n",
      kem: {
        algorithm: "ML-KEM-1024+HQC-256" as const,
        keyId: KEY_ID,
        publicKey: new Uint8Array(8805),
      },
      signing: {
        algorithm: "SLH-DSA-SHA2-256f" as const,
        keyId: KEY_ID,
        publicKey: new Uint8Array(64),
      },
      createdAt: 1,
    }
    expect(decodePublicIdentityBundleV3(encodePublicIdentityBundleV3(bundle))).toEqual(
      bundle,
    )
    const overCap = encodeCanonicalCbor({ ...bundle, kem: { ...bundle.kem, x: 1 } })
    let caught: unknown
    try {
      decodeCanonicalCbor(overCap)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe("INVALID_QR_PAYLOAD")
  })
})
