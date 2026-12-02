import { describe, expect, it } from "vitest"
import { createNobleKem1024, createNobleSlhDsa256f } from "@/crypto/pq/provider-noble"
import type { MlKemProvider, SlhDsaProvider } from "@/crypto/pq/provider"
import { fromBase64Url } from "@/lib/base64url"
import { concatBytes, sha256Hex, utf8ToBytes } from "@/lib/bytes"
import {
  ACVP_KEM_DECAP,
  ACVP_KEM_KEYGEN,
  ACVP_SLH_DSA_KEYGEN,
  ACVP_SLH_DSA_SIGGEN_DETERMINISTIC,
  ACVP_SLH_DSA_SIGGEN_HEDGED,
  ACVP_SLH_DSA_SIGVER,
} from "./acvp-fixtures"

function kemProvider(): MlKemProvider {
  return createNobleKem1024()
}

function slhDsaProvider(): SlhDsaProvider {
  return createNobleSlhDsa256f()
}

describe("NIST ACVP ML-KEM projections", () => {
  for (const vector of ACVP_KEM_KEYGEN) {
    it(`${vector.algorithm} keygen tcId=${vector.tcId}`, async () => {
      const generated = kemProvider().keygen(fromBase64Url(vector.seed))
      expect(await sha256Hex(generated.publicKey)).toBe(vector.publicKeySha256)
      expect(await sha256Hex(generated.secretKey)).toBe(vector.secretKeySha256)
    })
  }

  for (const vector of ACVP_KEM_DECAP) {
    it(`${vector.algorithm} ${vector.kind} decapsulation tcId=${vector.tcId}`, async () => {
      const secretKey = fromBase64Url(vector.secretKey)
      const ciphertext = fromBase64Url(vector.ciphertext)
      const expected = fromBase64Url(vector.sharedSecret)
      const actual = kemProvider().decapsulate(ciphertext, secretKey)
      expect(actual).toEqual(expected)
      expect(
        await sha256Hex(
          concatBytes(secretKey, ciphertext, expected, utf8ToBytes(vector.reason)),
        ),
      ).toBe(vector.projectionSha256)
      expect(vector.reason).toBe(
        vector.kind === "valid" ? "valid decapsulation" : "modified ciphertext",
      )
    })
  }
})

describe("NIST ACVP SLH-DSA projections", () => {
  for (const vector of ACVP_SLH_DSA_KEYGEN) {
    it(`${vector.algorithm} keygen tcId=${vector.tcId}`, async () => {
      const seed = fromBase64Url(vector.seed)
      const generated = slhDsaProvider().keygen(seed)
      expect(generated.publicKey).toEqual(fromBase64Url(vector.publicKey))
      expect(generated.secretKey).toEqual(fromBase64Url(vector.secretKey))
      expect(
        await sha256Hex(concatBytes(seed, generated.publicKey, generated.secretKey)),
      ).toBe(vector.projectionSha256)
    })
  }

  // FIPS 205 deterministic signing is hedged signing with opt_rand = PK.seed, which is
  // secret-key bytes 64..96; the provider takes opt_rand as extraEntropy.
  for (const vector of ACVP_SLH_DSA_SIGGEN_DETERMINISTIC) {
    it(`${vector.algorithm} deterministic sigGen tcId=${vector.tcId}`, async () => {
      const secretKey = fromBase64Url(vector.secretKey)
      const message = fromBase64Url(vector.message)
      const context = fromBase64Url(vector.context)
      const signature = slhDsaProvider().sign(
        message,
        secretKey,
        context,
        secretKey.slice(64, 96),
      )
      expect(await sha256Hex(signature)).toBe(vector.signatureSha256)
      expect(await sha256Hex(concatBytes(secretKey, message, context, signature))).toBe(
        vector.projectionSha256,
      )
    })
  }

  for (const vector of ACVP_SLH_DSA_SIGGEN_HEDGED) {
    it(`${vector.algorithm} hedged sigGen tcId=${vector.tcId}`, async () => {
      const secretKey = fromBase64Url(vector.secretKey)
      const additionalRandomness = fromBase64Url(vector.additionalRandomness)
      const message = fromBase64Url(vector.message)
      const context = fromBase64Url(vector.context)
      const signature = slhDsaProvider().sign(
        message,
        secretKey,
        context,
        additionalRandomness,
      )
      expect(await sha256Hex(signature)).toBe(vector.signatureSha256)
      expect(
        await sha256Hex(
          concatBytes(secretKey, additionalRandomness, message, context, signature),
        ),
      ).toBe(vector.projectionSha256)
    })
  }

  it("covers a valid, a tampered, and both wrong-length signatures", () => {
    expect(
      ACVP_SLH_DSA_SIGVER.map((vector) => [
        vector.valid,
        fromBase64Url(vector.signature).byteLength,
      ]),
    ).toEqual([
      [true, 49_856],
      [false, 49_856],
      [false, 49_855],
      [false, 49_857],
    ])
  })

  for (const vector of ACVP_SLH_DSA_SIGVER) {
    it(`${vector.algorithm} sigVer "${vector.reason}" tcId=${vector.tcId}`, async () => {
      const publicKey = fromBase64Url(vector.publicKey)
      const message = fromBase64Url(vector.message)
      const context = fromBase64Url(vector.context)
      const signature = fromBase64Url(vector.signature)
      expect(slhDsaProvider().verify(signature, message, publicKey, context)).toBe(
        vector.valid,
      )
      expect(
        await sha256Hex(
          concatBytes(
            publicKey,
            message,
            context,
            signature,
            Uint8Array.of(vector.valid ? 1 : 0),
            utf8ToBytes(vector.reason),
          ),
        ),
      ).toBe(vector.projectionSha256)
    })
  }
})
