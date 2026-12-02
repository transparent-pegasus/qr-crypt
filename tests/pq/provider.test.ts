import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { loadHqc5WasmBytes } from "@/crypto/pq/hqc5-wasm-bytes"
import { createNobleKem1024, createNobleSlhDsa256f } from "@/crypto/pq/provider-noble"
import {
  createHqc256,
  createHqc256FromBytes,
  instantiateHqc5,
  type HqcKemProvider,
} from "@/crypto/pq/provider-hqc"
import { resolveProviders } from "@/crypto/pq/provider"
import { HQC_256_SIZES, ML_KEM_1024_SIZES, SIGNATURE_SIZES } from "@/crypto/pq/profiles"
import { slhDsaContextV3 } from "@/crypto/pq/wire-bytes"
import { bytesEqual } from "@/lib/bytes"
import { createNodeHqc256, readHqc5WasmBytes } from "../helpers/hqc-node"
import { HQC5_INTERMEDIATES } from "../pq-vectors/hqc5-v51-fixtures"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each([["ML-KEM-1024", createNobleKem1024]] as const)(
  "%s provider",
  (algorithm, createProvider) => {
  const sizes = ML_KEM_1024_SIZES

  it("has frozen lengths and deterministic seed keygen", () => {
    const provider = createProvider()
    expect(provider.algorithm).toBe(algorithm)
    const seed = new Uint8Array(sizes.seedBytes).fill(0x31)
    const first = provider.keygen(seed)
    const second = provider.keygen(seed)
    expect(first.publicKey).toHaveLength(sizes.publicKeyBytes)
    expect(first.secretKey).toHaveLength(sizes.secretKeyBytes)
    expect(second).toEqual(first)

    const other = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x32))
    expect(bytesEqual(other.publicKey, first.publicKey)).toBe(false)
  })

  it("returns adapter output lengths and decapsulates with the seeded key", () => {
    const provider = createProvider()
    const recipient = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x41))
    const encapsulated = provider.encapsulate(recipient.publicKey)
    expect(encapsulated.ciphertext).toHaveLength(sizes.ciphertextBytes)
    expect(encapsulated.sharedSecret).toHaveLength(sizes.sharedSecretBytes)
    expect(provider.decapsulate(encapsulated.ciphertext, recipient.secretKey)).toEqual(
      encapsulated.sharedSecret,
    )
  })

  it("keeps encapsulation per-call fresh and bound to one recipient key", () => {
    // Adapter contract, not a noble unit test: a wrapper that cached, reused,
    // or transposed its arguments would still pass the round trip above.
    const provider = createProvider()
    const recipient = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x41))
    const other = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x42))

    const first = provider.encapsulate(recipient.publicKey)
    const second = provider.encapsulate(recipient.publicKey)
    expect(bytesEqual(first.ciphertext, second.ciphertext)).toBe(false)
    expect(bytesEqual(first.sharedSecret, second.sharedSecret)).toBe(false)

    expect(
      bytesEqual(
        provider.decapsulate(first.ciphertext, other.secretKey),
        first.sharedSecret,
      ),
    ).toBe(false)
  })

  it("rejects every wrong input length before noble", () => {
    const provider = createProvider()
    expect(() => provider.keygen(new Uint8Array(sizes.seedBytes - 1))).toThrow(RangeError)
    expect(() => provider.encapsulate(new Uint8Array(sizes.publicKeyBytes - 1))).toThrow(
      RangeError,
    )
    expect(() =>
      provider.decapsulate(
        new Uint8Array(sizes.ciphertextBytes - 1),
        new Uint8Array(sizes.secretKeyBytes),
      ),
    ).toThrow(RangeError)
  })
  },
)

// FIPS 202 Keccak-f[1600] round constants, little-endian as fips202.c stores them.
const KECCAK_ROUND_CONSTANTS = Buffer.concat(
  [
    0x0000000000000001n,
    0x0000000000008082n,
    0x800000000000808an,
    0x8000000080008000n,
    0x000000000000808bn,
    0x0000000080000001n,
    0x8000000080008081n,
    0x8000000000008009n,
    0x000000000000008an,
    0x0000000000000088n,
    0x0000000080008009n,
    0x000000008000000an,
    0x000000008000808bn,
    0x800000000000008bn,
    0x8000000000008089n,
    0x8000000000008003n,
    0x8000000000008002n,
    0x8000000000000080n,
    0x000000000000800an,
    0x800000008000000an,
    0x8000000080008081n,
    0x8000000000008080n,
    0x0000000080000001n,
    0x8000000080008008n,
  ].map((constant) => {
    const bytes = Buffer.alloc(8)
    bytes.writeBigUInt64LE(constant)
    return bytes
  }),
)

function differingBytes(actual: Uint8Array, expected: Uint8Array): number {
  let count = 0
  for (let index = 0; index < expected.byteLength; index += 1) {
    if (actual[index] !== expected[index]) count += 1
  }
  return count + Math.abs(actual.byteLength - expected.byteLength)
}

describe("HQC-256 provider", () => {
  const sizes = HQC_256_SIZES
  let hqc: HqcKemProvider

  beforeAll(async () => {
    hqc = await createNodeHqc256()
  })

  it("has frozen lengths and deterministic seed keygen whose secret key is the seed", () => {
    expect(hqc.algorithm).toBe("HQC-256")
    const seed = new Uint8Array(sizes.seedBytes).fill(0x31)
    const first = hqc.keygen(seed)
    expect(first.publicKey).toHaveLength(sizes.publicKeyBytes)
    expect(first.secretKey).toEqual(seed)
    expect(bytesEqual(hqc.keygen(seed).publicKey, first.publicKey)).toBe(true)
    expect(
      bytesEqual(
        hqc.keygen(new Uint8Array(sizes.seedBytes).fill(0x32)).publicKey,
        first.publicKey,
      ),
    ).toBe(false)

    const random = hqc.keygen()
    expect(random.secretKey).toHaveLength(sizes.secretKeyBytes)
    expect(bytesEqual(random.secretKey, hqc.keygen().secretKey)).toBe(false)
  })

  it("encapsulates fresh per call or from given randomness, bound to one recipient", () => {
    const recipient = hqc.keygen(new Uint8Array(sizes.seedBytes).fill(0x41))
    const other = hqc.keygen(new Uint8Array(sizes.seedBytes).fill(0x42))
    const first = hqc.encapsulate(recipient.publicKey)
    const second = hqc.encapsulate(recipient.publicKey)
    expect(first.ciphertext).toHaveLength(sizes.ciphertextBytes)
    expect(first.sharedSecret).toHaveLength(sizes.sharedSecretBytes)
    expect(bytesEqual(first.ciphertext, second.ciphertext)).toBe(false)
    expect(bytesEqual(first.sharedSecret, second.sharedSecret)).toBe(false)
    expect(hqc.decapsulate(first.ciphertext, recipient.secretKey)).toEqual(
      first.sharedSecret,
    )
    expect(
      bytesEqual(hqc.decapsulate(first.ciphertext, other.secretKey), first.sharedSecret),
    ).toBe(false)

    const randomness = new Uint8Array(48).fill(0x51)
    const fixed = hqc.encapsulate(recipient.publicKey, randomness)
    const repeated = hqc.encapsulate(recipient.publicKey, randomness)
    expect(bytesEqual(repeated.ciphertext, fixed.ciphertext)).toBe(true)
    expect(repeated.sharedSecret).toEqual(fixed.sharedSecret)
  })

  it("rejects every wrong input length", () => {
    expect(() => hqc.keygen(new Uint8Array(sizes.seedBytes - 1))).toThrow(RangeError)
    expect(() => hqc.encapsulate(new Uint8Array(sizes.publicKeyBytes - 1))).toThrow(
      RangeError,
    )
    expect(() =>
      hqc.encapsulate(new Uint8Array(sizes.publicKeyBytes), new Uint8Array(47)),
    ).toThrow(RangeError)
    expect(() =>
      hqc.decapsulate(
        new Uint8Array(sizes.ciphertextBytes - 1),
        new Uint8Array(sizes.secretKeyBytes),
      ),
    ).toThrow(RangeError)
    expect(() =>
      hqc.decapsulate(
        new Uint8Array(sizes.ciphertextBytes),
        new Uint8Array(sizes.secretKeyBytes + 1),
      ),
    ).toThrow(RangeError)
  })

  it("restores all 2 MiB of linear memory after every call, error paths included", async () => {
    const handle = await instantiateHqc5(await readHqc5WasmBytes())
    const snapshot = new Uint8Array(handle.memory.buffer).slice()
    const differing = () => differingBytes(new Uint8Array(handle.memory.buffer), snapshot)
    expect(snapshot.byteLength).toBe(2 * 1024 * 1024)
    expect([handle.stackLow, handle.stackHigh]).toEqual([0, 1024 * 1024])
    // .data above the stack (memset_zero's volatile function pointer) must survive wipes.
    expect(snapshot.subarray(handle.stackHigh).some((byte) => byte !== 0)).toBe(true)

    // Control: a raw bridge call leaves key material in the slots and on the stack.
    expect(handle.exports.hqc5_keygen()).toBe(0)
    expect(differing()).toBeGreaterThan(0)

    const provider = await createHqc256(handle) // the startup KAT runs through the wrapper
    expect(differing()).toBe(0)
    const keys = provider.keygen()
    expect(differing()).toBe(0)
    const { ciphertext } = provider.encapsulate(keys.publicKey)
    expect(differing()).toBe(0)
    provider.decapsulate(ciphertext, keys.secretKey)
    expect(differing()).toBe(0)

    // A failing call still wipes, even residue it did not leave itself.
    expect(handle.exports.hqc5_encaps()).toBe(0)
    expect(differing()).toBeGreaterThan(0)
    expect(() => provider.decapsulate(ciphertext.subarray(1), keys.secretKey)).toThrow(
      RangeError,
    )
    expect(differing()).toBe(0)
  })

  it("fails closed when one Keccak round-constant bit of hqc5.wasm flips", async () => {
    const wasm = Buffer.from(await readHqc5WasmBytes())
    const offset = wasm.indexOf(KECCAK_ROUND_CONSTANTS)
    expect(offset).toBeGreaterThanOrEqual(0)
    expect(wasm.indexOf(KECCAK_ROUND_CONSTANTS, offset + 1)).toBe(-1)
    wasm[offset + 8] = wasm[offset + 8]! ^ 1 // RC[1]: 0x8082 -> 0x8083

    // Still a valid zero-import module, so only the startup KAT can catch it.
    await expect(instantiateHqc5(wasm)).resolves.toBeDefined()
    await expect(createHqc256FromBytes(wasm)).rejects.toMatchObject({
      name: "AppError",
      code: "WORKER_UNAVAILABLE",
    })
  })

  it("fails closed when the engine decapsulates a tampered ciphertext to K", async () => {
    const real = await instantiateHqc5(await readHqc5WasmBytes())
    const k = Uint8Array.from(Buffer.from(HQC5_INTERMEDIATES.k, "hex"))
    // Every startup KAT value matches except implicit rejection: decaps always yields K.
    const exports = {
      ...real.exports,
      hqc5_decaps: () => {
        const status = real.exports.hqc5_decaps()
        const ss = new Uint8Array(real.memory.buffer, real.exports.hqc5_ss_ptr(), 32)
        ss.set(k)
        return status
      },
    }
    await expect(createHqc256({ ...real, exports })).rejects.toMatchObject({
      name: "AppError",
      code: "WORKER_UNAVAILABLE",
    })
  })

  it("fails closed on a non-zero bridge status and still restores memory", async () => {
    const real = await instantiateHqc5(await readHqc5WasmBytes())
    const snapshot = new Uint8Array(real.memory.buffer).slice()
    const differing = () => differingBytes(new Uint8Array(real.memory.buffer), snapshot)
    type Operation = "hqc5_keygen" | "hqc5_encaps" | "hqc5_decaps"
    let failing: Operation | undefined
    // Runs the real operation, so its residue is in memory, then reports -1.
    const reporting = (operation: Operation) => () => {
      const status = real.exports[operation]()
      return operation === failing ? -1 : status
    }
    const exports = {
      ...real.exports,
      hqc5_keygen: reporting("hqc5_keygen"),
      hqc5_encaps: reporting("hqc5_encaps"),
      hqc5_decaps: reporting("hqc5_decaps"),
    }
    const provider = await createHqc256({ ...real, exports }) // startup KAT passes
    const keys = provider.keygen()
    const { ciphertext } = provider.encapsulate(keys.publicKey)
    expect(differing()).toBe(0)

    for (const [operation, run] of [
      ["hqc5_keygen", () => provider.keygen()],
      ["hqc5_encaps", () => provider.encapsulate(keys.publicKey)],
      ["hqc5_decaps", () => provider.decapsulate(ciphertext, keys.secretKey)],
    ] as const) {
      failing = operation
      expect(run).toThrowError(
        expect.objectContaining({ name: "AppError", code: "WORKER_UNAVAILABLE" }),
      )
      expect(differing()).toBe(0)
    }
  })

  it("rejects non-modules and any module that declares an import", async () => {
    // (module (import "m" "f" (func))): header, type section, import section.
    const oneImport = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
      0x02, 0x07, 0x01, 0x01, 0x6d, 0x01, 0x66, 0x00, 0x00,
    ])
    expect(WebAssembly.Module.imports(new WebAssembly.Module(oneImport))).toHaveLength(1)
    const instantiate = vi.spyOn(WebAssembly, "instantiate")

    await expect(createHqc256FromBytes(oneImport)).rejects.toMatchObject({
      name: "AppError",
      code: "WORKER_UNAVAILABLE",
    })
    expect(instantiate).not.toHaveBeenCalled()
    await expect(createHqc256FromBytes(Uint8Array.of(1, 2, 3))).rejects.toMatchObject({
      name: "AppError",
      code: "WORKER_UNAVAILABLE",
    })
  })
})

describe("hqc5.wasm loading", () => {
  it("serves Node tests the committed binary from disk", async () => {
    const loaded = new Uint8Array(await loadHqc5WasmBytes())
    expect(bytesEqual(loaded, await readHqc5WasmBytes())).toBe(true)
  })

  it("fetches the same-origin asset in browsers and fails closed otherwise", async () => {
    const { loadHqc5WasmBytes: browserLoad } = await vi.importActual<
      typeof import("@/crypto/pq/hqc5-wasm-bytes")
    >("@/crypto/pq/hqc5-wasm-bytes")
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal("fetch", fetch)

    fetch.mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3)))
    expect(new Uint8Array(await browserLoad())).toEqual(Uint8Array.of(1, 2, 3))
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/hqc5.*\.wasm/)

    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(browserLoad()).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" })
    fetch.mockRejectedValueOnce(new TypeError("offline"))
    await expect(browserLoad()).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" })
  })
})

describe("SLH-DSA-SHA2-256f provider", () => {
  const sizes = SIGNATURE_SIZES["SLH-DSA-SHA2-256f"]
  const provider = createNobleSlhDsa256f()
  const message = new TextEncoder().encode("pq signature provider test")
  const recipientKemPublicKey = new Uint8Array(8_805).fill(0x0a)

  it("has frozen lengths and deterministic seed keygen", () => {
    expect(provider.algorithm).toBe("SLH-DSA-SHA2-256f")
    const seed = new Uint8Array(sizes.seedBytes).fill(0x61)
    const first = provider.keygen(seed)
    expect(first.publicKey).toHaveLength(sizes.publicKeyBytes)
    expect(first.secretKey).toHaveLength(sizes.secretKeyBytes)
    expect(provider.keygen(seed)).toEqual(first)
    expect(
      bytesEqual(
        provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x62)).publicKey,
        first.publicKey,
      ),
    ).toBe(false)
  })

  it("hedges every signature and rejects bit, key, message, and context changes", async () => {
    const keys = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x71))
    const other = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x72))
    const context = await slhDsaContextV3(recipientKemPublicKey)
    const first = provider.sign(message, keys.secretKey, context)
    const second = provider.sign(message, keys.secretKey, context)
    expect(first).toHaveLength(sizes.signatureBytes)
    expect(bytesEqual(first, second)).toBe(false)
    expect(provider.verify(first, message, keys.publicKey, context)).toBe(true)
    expect(provider.verify(second, message, keys.publicKey, context)).toBe(true)

    const tampered = Uint8Array.from(first)
    const tamperedIndex = Math.floor(tampered.byteLength / 2)
    tampered[tamperedIndex] = tampered[tamperedIndex]! ^ 1
    expect(provider.verify(tampered, message, keys.publicKey, context)).toBe(false)
    expect(provider.verify(first, message, other.publicKey, context)).toBe(false)
    expect(provider.verify(first, message.subarray(1), keys.publicKey, context)).toBe(
      false,
    )
    expect(provider.verify(first, message, keys.publicKey, new Uint8Array())).toBe(false)
    expect(provider.verify(first, message, keys.publicKey, context.subarray(1))).toBe(
      false,
    )
  })

  it("uses a given 32-byte extraEntropy as the signing randomness", async () => {
    const keys = provider.keygen(new Uint8Array(sizes.seedBytes).fill(0x73))
    const context = await slhDsaContextV3(recipientKemPublicKey)
    const entropy = new Uint8Array(32).fill(0x74)
    const first = provider.sign(message, keys.secretKey, context, entropy)
    expect(
      bytesEqual(provider.sign(message, keys.secretKey, context, entropy), first),
    ).toBe(true)
    expect(
      bytesEqual(
        provider.sign(message, keys.secretKey, context, new Uint8Array(32).fill(0x75)),
        first,
      ),
    ).toBe(false)
    expect(provider.verify(first, message, keys.publicKey, context)).toBe(true)
  })

  it("returns false, never throws, for a wrong-length signature", async () => {
    const publicKey = new Uint8Array(sizes.publicKeyBytes)
    const context = await slhDsaContextV3(recipientKemPublicKey)
    for (const length of [0, sizes.signatureBytes - 1, sizes.signatureBytes + 1]) {
      expect(provider.verify(new Uint8Array(length), message, publicKey, context)).toBe(
        false,
      )
    }
  })

  it("rejects wrong seed, key, context, and extraEntropy lengths", () => {
    const secretKey = new Uint8Array(sizes.secretKeyBytes)
    const context = new Uint8Array()
    expect(() => provider.keygen(new Uint8Array(sizes.seedBytes + 1))).toThrow(RangeError)
    expect(() =>
      provider.sign(message, new Uint8Array(sizes.secretKeyBytes - 1), context),
    ).toThrow(RangeError)
    expect(() => provider.sign(message, secretKey, new Uint8Array(256))).toThrow(
      RangeError,
    )
    for (const length of [31, 33]) {
      expect(() =>
        provider.sign(message, secretKey, context, new Uint8Array(length)),
      ).toThrow(RangeError)
    }
    expect(() =>
      provider.verify(
        new Uint8Array(sizes.signatureBytes),
        message,
        new Uint8Array(sizes.publicKeyBytes - 1),
        context,
      ),
    ).toThrow(RangeError)
    expect(() =>
      provider.verify(
        new Uint8Array(sizes.signatureBytes),
        message,
        new Uint8Array(sizes.publicKeyBytes),
        new Uint8Array(256),
      ),
    ).toThrow(RangeError)
  })
})

it("resolves frozen providers around the given HQC-256 instance", async () => {
  const hqc256 = await createNodeHqc256()
  const providers = resolveProviders(hqc256)
  expect(Object.isFrozen(providers)).toBe(true)
  expect(providers.hqc256).toBe(hqc256)
  expect([
    providers.mlKem1024.algorithm,
    providers.hqc256.algorithm,
    providers.slhDsa256f.algorithm,
  ]).toEqual(["ML-KEM-1024", "HQC-256", "SLH-DSA-SHA2-256f"])
})

it("pins the independent component seed lengths", () => {
  expect(ML_KEM_1024_SIZES.seedBytes).toBe(64)
  expect(HQC_256_SIZES.seedBytes).toBe(32)
  expect(SIGNATURE_SIZES["SLH-DSA-SHA2-256f"].seedBytes).toBe(96)
})
