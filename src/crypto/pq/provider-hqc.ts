// HQC-256: HQC-5 from the official pqc-hqc/hqc v5.1.0 reference C (vendor/hqc-5), run
// through the zero-import hqc5.wasm. Browser-pure (no node:* imports); like the noble
// providers it runs only inside the PQ Worker and Node tests.
// The reference C is unmasked, WASM JIT timing is not measured constant-time, and wiping
// linear memory cannot erase engine-internal copies. See security-review.md §1.
import { AppError } from "@/crypto/errors"
import { HQC_256_SIZES } from "@/crypto/pq/profiles"
import { zeroize } from "@/crypto/pq/zeroize"
import { randomBytes } from "@/crypto/random"
import { bytesEqual, sha256Hex } from "@/lib/bytes"
import type { HQC_COMPONENT_ALGORITHM } from "@/schemas/domain"

const MEMORY_BYTES = 2 * 1024 * 1024
const STACK_BYTES = 1024 * 1024
const ENCAPS_RANDOMNESS_BYTES = 48 // m (32 B) || salt (16 B), drawn by upstream in that order

// Bridge pointer getters and the size of the static slot each one returns.
const SLOT_BYTES = {
  hqc5_ek_ptr: HQC_256_SIZES.publicKeyBytes,
  hqc5_dk_ptr: HQC_256_SIZES.secretKeyBytes,
  hqc5_ct_ptr: HQC_256_SIZES.ciphertextBytes,
  hqc5_ss_ptr: HQC_256_SIZES.sharedSecretBytes,
  hqc5_seed_ptr: ENCAPS_RANDOMNESS_BYTES,
} as const

type Slot = keyof typeof SLOT_BYTES

export interface Hqc5WasmExports extends Record<Slot, () => number> {
  readonly memory: WebAssembly.Memory
  hqc5_stack_low(): number
  hqc5_stack_high(): number
  hqc5_keygen(): number
  hqc5_encaps(): number
  hqc5_decaps(): number
  hqc5_wipe(): void
}

const FUNCTION_EXPORTS = [
  ...Object.keys(SLOT_BYTES),
  "hqc5_stack_low",
  "hqc5_stack_high",
  "hqc5_keygen",
  "hqc5_encaps",
  "hqc5_decaps",
  "hqc5_wipe",
]

export interface Hqc5WasmHandle {
  readonly exports: Hqc5WasmExports
  readonly memory: WebAssembly.Memory
  readonly stackLow: number
  readonly stackHigh: number
}

export interface HqcKemProvider {
  readonly algorithm: typeof HQC_COMPONENT_ALGORITHM

  keygen(seed?: Uint8Array): {
    publicKey: Uint8Array
    secretKey: Uint8Array
  }

  encapsulate(
    publicKey: Uint8Array,
    randomness?: Uint8Array,
  ): {
    ciphertext: Uint8Array
    sharedSecret: Uint8Array
  }

  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array
}

function canGrow(memory: WebAssembly.Memory): boolean {
  try {
    memory.grow(1)
    return true
  } catch {
    return false
  }
}

export async function instantiateHqc5(
  wasmBytes: ArrayBuffer | Uint8Array,
): Promise<Hqc5WasmHandle> {
  try {
    const module = await WebAssembly.compile(new Uint8Array(wasmBytes))
    // Zero imports: the module can reach nothing outside its own linear memory.
    if (WebAssembly.Module.imports(module).length !== 0) throw new Error("imports")
    const { exports } = await WebAssembly.instantiate(module, {})
    const { memory } = exports
    if (
      !(memory instanceof WebAssembly.Memory) ||
      FUNCTION_EXPORTS.some((name) => typeof exports[name] !== "function")
    ) {
      throw new Error("exports")
    }
    const hqc = exports as unknown as Hqc5WasmExports
    const stackLow = hqc.hqc5_stack_low()
    const stackHigh = hqc.hqc5_stack_high()
    // The layout the per-call wipe restores: fixed 2 MiB, the 1 MiB stack first, and
    // every slot above it.
    if (
      memory.buffer.byteLength !== MEMORY_BYTES ||
      canGrow(memory) ||
      stackLow !== 0 ||
      stackHigh !== STACK_BYTES ||
      Object.entries(SLOT_BYTES).some(([slot, bytes]) => {
        const pointer = hqc[slot as Slot]()
        return !(pointer >= stackHigh && pointer + bytes <= MEMORY_BYTES)
      })
    ) {
      throw new Error("layout")
    }
    return Object.freeze({ exports: hqc, memory, stackLow, stackHigh })
  } catch {
    throw new AppError("WORKER_UNAVAILABLE")
  }
}

function assertBytes(value: Uint8Array, expected: number, label: string): void {
  if (!(value instanceof Uint8Array) || value.byteLength !== expected) {
    throw new RangeError(`${label} length`)
  }
}

function hqcProvider({
  exports,
  memory,
  stackLow,
  stackHigh,
}: Hqc5WasmHandle): HqcKemProvider {
  const slot = (name: Slot) =>
    new Uint8Array(memory.buffer, exports[name](), SLOT_BYTES[name])

  // Every call, failing ones included, ends with linear memory back at its
  // post-instantiation bytes: hqc5_wipe() zeroes the static slots and the stack is
  // zero-filled here. .data (memset_zero's volatile function pointer) is in neither.
  function run<T>(operation: () => T): T {
    try {
      return operation()
    } finally {
      try {
        exports.hqc5_wipe()
      } finally {
        new Uint8Array(memory.buffer, stackLow, stackHigh - stackLow).fill(0)
      }
    }
  }

  function call(operation: "hqc5_keygen" | "hqc5_encaps" | "hqc5_decaps"): void {
    if (exports[operation]() !== 0) throw new AppError("WORKER_UNAVAILABLE")
  }

  return Object.freeze({
    algorithm: HQC_256_SIZES.algorithm,
    keygen(seed?: Uint8Array) {
      const input = seed ?? randomBytes(HQC_256_SIZES.seedBytes)
      try {
        return run(() => {
          assertBytes(input, HQC_256_SIZES.seedBytes, "HQC seed")
          slot("hqc5_seed_ptr").set(input)
          call("hqc5_keygen")
          // dk is seed_kem itself in HQC-5 v5.1.0.
          return {
            publicKey: slot("hqc5_ek_ptr").slice(),
            secretKey: slot("hqc5_dk_ptr").slice(),
          }
        })
      } finally {
        if (input !== seed) zeroize(input)
      }
    },
    encapsulate(publicKey: Uint8Array, randomness?: Uint8Array) {
      const input = randomness ?? randomBytes(ENCAPS_RANDOMNESS_BYTES)
      try {
        return run(() => {
          assertBytes(publicKey, HQC_256_SIZES.publicKeyBytes, "HQC public key")
          assertBytes(input, ENCAPS_RANDOMNESS_BYTES, "HQC encapsulation randomness")
          slot("hqc5_ek_ptr").set(publicKey)
          slot("hqc5_seed_ptr").set(input)
          call("hqc5_encaps")
          return {
            ciphertext: slot("hqc5_ct_ptr").slice(),
            sharedSecret: slot("hqc5_ss_ptr").slice(),
          }
        })
      } finally {
        if (input !== randomness) zeroize(input)
      }
    },
    decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array) {
      return run(() => {
        assertBytes(ciphertext, HQC_256_SIZES.ciphertextBytes, "HQC ciphertext")
        assertBytes(secretKey, HQC_256_SIZES.secretKeyBytes, "HQC secret key")
        slot("hqc5_ct_ptr").set(ciphertext)
        slot("hqc5_dk_ptr").set(secretKey)
        call("hqc5_decaps")
        return slot("hqc5_ss_ptr").slice()
      })
    },
  })
}

// Startup KAT: kats/ref/hqc-5/intermediates_values of pqc-hqc/hqc v5.1.0 (commit
// 06567ccbad10580d78dd7863b15d23f41076d57f). seed_kem, m, salt, and K verbatim;
// ek_kem and c_kem by SHA-256.
const STARTUP_KAT = {
  seedKem: "061550234d158c5ec95595fe04ef7a25767f2e24cc2bc479d09d86dc9abcfde7",
  m: "1a9fbcbc8da36dff2abe203296170fdb97c3297f67fcb679ac719c9fd00253b0",
  salt: "b2f004f5435f10c4cd451148447afd9b",
  ekKemSha256: "abe348c6bc3b6bfb1f72c9a8e49e7636959fd71781cb82a80f96899081281ddc",
  cKemSha256: "cbb4a1ce23e3390fc3d6397e708a2bc7c7c3d682ca76706b0904d8d7f57e58c2",
  k: "4702776571dbda461db1aa8a527a297752d6b97d2daaaca7582686b9e8f5a290",
}

const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))

async function passesStartupKat(hqc: HqcKemProvider): Promise<boolean> {
  const seedKem = fromHex(STARTUP_KAT.seedKem)
  const k = fromHex(STARTUP_KAT.k)
  const keys = hqc.keygen(seedKem)
  const { ciphertext, sharedSecret } = hqc.encapsulate(
    keys.publicKey,
    fromHex(STARTUP_KAT.m + STARTUP_KAT.salt),
  )
  const flipped = ciphertext.slice()
  flipped[0] = flipped[0]! ^ 1
  return (
    bytesEqual(keys.secretKey, seedKem) &&
    (await sha256Hex(keys.publicKey)) === STARTUP_KAT.ekKemSha256 &&
    (await sha256Hex(ciphertext)) === STARTUP_KAT.cKemSha256 &&
    bytesEqual(sharedSecret, k) &&
    bytesEqual(hqc.decapsulate(ciphertext, keys.secretKey), k) &&
    // Implicit rejection: one flipped ciphertext bit must not decapsulate to K.
    !bytesEqual(hqc.decapsulate(flipped, keys.secretKey), k)
  )
}

// Hands out the provider only after the upstream startup KAT passes on this instance.
export async function createHqc256(handle: Hqc5WasmHandle): Promise<HqcKemProvider> {
  const hqc = hqcProvider(handle)
  if (!(await passesStartupKat(hqc).catch(() => false))) {
    throw new AppError("WORKER_UNAVAILABLE")
  }
  return hqc
}

export async function createHqc256FromBytes(
  wasmBytes: ArrayBuffer | Uint8Array,
): Promise<HqcKemProvider> {
  return createHqc256(await instantiateHqc5(wasmBytes))
}
