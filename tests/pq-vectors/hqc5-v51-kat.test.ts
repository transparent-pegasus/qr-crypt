import { createCipheriv } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import type { HqcKemProvider } from "@/crypto/pq/provider-hqc"
import { bytesToHex, concatBytes, sha256Hex } from "@/lib/bytes"
import { createNodeHqc256 } from "../helpers/hqc-node"
import { HQC5_INTERMEDIATES, HQC5_KATS } from "./hqc5-v51-fixtures"

const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"))
const hex = (bytes: Uint8Array) => bytesToHex(bytes).toUpperCase()

function flipFirstBit(bytes: Uint8Array): Uint8Array {
  const flipped = Uint8Array.from(bytes)
  flipped[0] = flipped[0]! ^ 1
  return flipped
}

// NIST SP 800-90A AES-256 CTR_DRBG without derivation function, as rng.c in the NIST PQC
// KAT harness runs it. Built on node:crypto AES-256-ECB, independent of the code under test.
function nistCtrDrbg(seed: Uint8Array): (length: number) => Uint8Array {
  let key = new Uint8Array(32)
  let v = new Uint8Array(16)
  const nextBlock = () => {
    for (let index = 15; index >= 0; index -= 1) {
      v[index] = (v[index]! + 1) & 0xff
      if (v[index] !== 0) break
    }
    return createCipheriv("aes-256-ecb", key, null).setAutoPadding(false).update(v)
  }
  const update = (provided?: Uint8Array) => {
    const temp = new Uint8Array(48)
    for (let offset = 0; offset < 48; offset += 16) temp.set(nextBlock(), offset)
    if (provided) temp.forEach((byte, index) => (temp[index] = byte ^ provided[index]!))
    key = temp.slice(0, 32)
    v = temp.slice(32)
  }
  update(seed)
  return (length) => {
    const output = new Uint8Array(length)
    for (let offset = 0; offset < length; offset += 16) {
      output.set(nextBlock().subarray(0, length - offset), offset)
    }
    update()
    return output
  }
}

let hqc: HqcKemProvider

beforeAll(async () => {
  hqc = await createNodeHqc256()
})

describe("HQC-5 v5.1.0 intermediates_values", () => {
  it("reproduces keygen, encapsulation, decapsulation, and implicit rejection", async () => {
    const seedKem = fromHex(HQC5_INTERMEDIATES.seedKem)
    const keys = hqc.keygen(seedKem)
    expect(keys.secretKey).toEqual(seedKem)
    expect(await sha256Hex(keys.publicKey)).toBe(HQC5_INTERMEDIATES.ekKemSha256)

    const { ciphertext, sharedSecret } = hqc.encapsulate(
      keys.publicKey,
      fromHex(HQC5_INTERMEDIATES.m + HQC5_INTERMEDIATES.salt),
    )
    expect(await sha256Hex(ciphertext)).toBe(HQC5_INTERMEDIATES.cKemSha256)
    expect(bytesToHex(sharedSecret)).toBe(HQC5_INTERMEDIATES.k)
    expect(bytesToHex(hqc.decapsulate(ciphertext, keys.secretKey))).toBe(
      HQC5_INTERMEDIATES.k,
    )
    expect(
      bytesToHex(hqc.decapsulate(flipFirstBit(ciphertext), keys.secretKey)),
    ).not.toBe(HQC5_INTERMEDIATES.k)
  })
})

describe("HQC-5 v5.1.0 PQCkemKAT_32.rsp", () => {
  it("carries every upstream vector, count = 0..99", () => {
    expect(HQC5_KATS.map(({ count }) => count)).toEqual(
      Array.from({ length: 100 }, (_, count) => count),
    )
  })

  for (const vector of HQC5_KATS) {
    it(`count=${vector.count}`, async () => {
      const drbg = nistCtrDrbg(fromHex(vector.seed))
      // keygen draws seed_kem, which is sk itself: a matching sk proves the DRBG
      // before its later output is trusted as m and salt.
      const seedKem = drbg(32)
      expect(hex(seedKem)).toBe(vector.sk)
      const keys = hqc.keygen(seedKem)
      expect(hex(keys.secretKey)).toBe(vector.sk)
      expect(await sha256Hex(keys.publicKey)).toBe(vector.pkSha256)
      if (vector.pk !== undefined) expect(hex(keys.publicKey)).toBe(vector.pk)

      // encaps draws m and salt in two DRBG calls (32 B, then 16 B), not one 48 B call.
      const { ciphertext, sharedSecret } = hqc.encapsulate(
        keys.publicKey,
        concatBytes(drbg(32), drbg(16)),
      )
      expect(await sha256Hex(ciphertext)).toBe(vector.ctSha256)
      if (vector.ct !== undefined) expect(hex(ciphertext)).toBe(vector.ct)
      expect(hex(sharedSecret)).toBe(vector.ss)

      expect(hex(hqc.decapsulate(ciphertext, keys.secretKey))).toBe(vector.ss)
      expect(hex(hqc.decapsulate(flipFirstBit(ciphertext), keys.secretKey))).not.toBe(
        vector.ss,
      )
    })
  }
})
