import { describe, expect, it } from "vitest"
import { fromBase64Url, toBase64Url } from "@/lib/base64url"
import {
  bytesEqual,
  bytesToHex,
  bytesToUtf8,
  concatBytes,
  sha256Hex,
  sha512,
  toOwnedArrayBuffer,
  utf8ToBytes,
} from "@/lib/bytes"
import { detectFeatures } from "@/lib/feature-detect"
import { generateArtifactId, generateKeyId, randomBytes, shortId } from "@/crypto/random"
import { parseAppEnv } from "@/schemas/env-schema"

describe("byte and base64url primitives", () => {
  it("round-trips UTF-8, emoji, bytes, and canonical base64url", async () => {
    const text = "日本語🔐"
    const bytes = utf8ToBytes(text)
    expect(bytesToUtf8(bytes)).toBe(text)
    expect(bytesToHex(new Uint8Array([0, 15, 255]))).toBe("000fff")
    expect(concatBytes(new Uint8Array([1, 2]), new Uint8Array([3]))).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(bytesEqual(bytes, Uint8Array.from(bytes))).toBe(true)
    expect(bytesEqual(bytes, new Uint8Array([1]))).toBe(false)
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
    expect(await sha256Hex(utf8ToBytes("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )
    // FIPS 180-2 SHA-512 "abc" test vector.
    const digest = await sha512(utf8ToBytes("abc"))
    expect(digest).toHaveLength(64)
    expect(bytesToHex(digest)).toBe(
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a" +
        "2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    )
  })

  it("rejects malformed UTF-8 and non-canonical base64url", () => {
    expect(() => bytesToUtf8(new Uint8Array([0xc3, 0x28]))).toThrow()
    for (const invalid of ["a=", "a+", "A", "AB", "_"]) {
      expect(() => fromBase64Url(invalid)).toThrow()
    }
  })

  it("returns an owned, exact-length ArrayBuffer for sliced input", () => {
    const source = new Uint8Array([9, 1, 2, 8]).subarray(1, 3)
    const owned = toOwnedArrayBuffer(source)
    source[0] = 7
    expect(owned).toBeInstanceOf(ArrayBuffer)
    expect(owned.byteLength).toBe(2)
    expect(new Uint8Array(owned)).toEqual(new Uint8Array([1, 2]))
  })
})

describe("random ids, feature detection, and env parsing", () => {
  it("uses 16-byte random base64url ids", () => {
    expect(randomBytes(12)).toHaveLength(12)
    expect(generateKeyId()).toMatch(/^[A-Za-z0-9_-]{22}$/u)
    const artifactId = generateArtifactId()
    expect(artifactId).toMatch(/^[A-Za-z0-9_-]{22}$/u)
    expect(shortId(artifactId)).toBe(artifactId.slice(0, 8))
    expect(() => randomBytes(0)).toThrow("ENCRYPTION_FAILED")
  })

  it("detects the node test environment without throwing", () => {
    const support = detectFeatures()
    expect(support.webCrypto).toBe(true)
    expect(support.indexedDb).toBe(true)
    expect(typeof support.camera).toBe("boolean")
    expect(typeof support.serviceWorker).toBe("boolean")
  })

  it("strictly parses active booleans and integers", () => {
    const parsed = parseAppEnv({
      VITE_DEFAULT_ALGORITHM: "MLKEM1024_HQC256_SLHDSA256F_A256GCM",
      VITE_QR_RENDER_SIZE: "640",
      VITE_AUTO_CLEAR_SECONDS: "0",
    })
    expect(parsed.defaultAlgorithm).toBe("MLKEM1024_HQC256_SLHDSA256F_A256GCM")
    expect(parsed.qrRenderSize).toBe(640)
    expect(parsed.autoClearSeconds).toBe(0)
    expect(parsed.buildSha).toBe("development")
    for (const raw of [
      { VITE_MAX_PLAINTEXT_BYTES: "0" },
      { VITE_AUTO_CLEAR_SECONDS: "1.5" },
      { VITE_QR_RENDER_SIZE: "Infinity" },
    ]) {
      expect(() => parseAppEnv(raw)).toThrow("Invalid environment variables")
    }
  })

  it("defaults and validates both background auto-clear delays", () => {
    expect(parseAppEnv({})).toMatchObject({
      autoClearSeconds: 60,
      autoClearFallbackSeconds: 300,
    })
    expect(
      parseAppEnv({ VITE_AUTO_CLEAR_FALLBACK_SECONDS: "420" })
        .autoClearFallbackSeconds,
    ).toBe(420)
    for (const value of ["1.5", "-1", "86401"]) {
      expect(() =>
        parseAppEnv({ VITE_AUTO_CLEAR_FALLBACK_SECONDS: value }),
      ).toThrow("Invalid environment variables")
    }
  })
})
