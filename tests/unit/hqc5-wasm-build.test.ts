import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// Structure only: the bit-for-bit rebuild needs zig and runs as `aube run check:hqc-wasm`.
const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const VENDOR = path.join(ROOT, "vendor/hqc-5")
const WASM = "src/crypto/pq/wasm/hqc5.wasm"
const STACK_BYTES = 1024 * 1024
const MEMORY_BYTES = 2 * 1024 * 1024
// CRYPTO_PUBLICKEYBYTES, CRYPTO_SECRETKEYBYTES, CRYPTO_CIPHERTEXTBYTES, CRYPTO_BYTES, m || salt.
const SLOT_BYTES = {
  hqc5_ek_ptr: 7237,
  hqc5_dk_ptr: 32,
  hqc5_ct_ptr: 14421,
  hqc5_ss_ptr: 32,
  hqc5_seed_ptr: 48,
}

const read = (file: string) => readFileSync(path.join(ROOT, file))
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

describe("hqc5.wasm build", () => {
  it("locks every vendored upstream file to SHA256SUMS and admits no other file", () => {
    const entries = read("vendor/hqc-5/SHA256SUMS")
      .toString("utf8")
      .trimEnd()
      .split("\n")
      .map((line) => {
        const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line)
        if (!match) throw new Error(`malformed SHA256SUMS line: ${line}`)
        return { digest: match[1]!, file: match[2]! }
      })

    expect(entries).toHaveLength(28)
    for (const { digest, file } of entries) {
      expect(sha256(readFileSync(path.join(VENDOR, file))), file).toBe(digest)
    }
    const present = readdirSync(VENDOR, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) =>
        path
          .relative(VENDOR, path.join(entry.parentPath, entry.name))
          .replaceAll("\\", "/"),
      )
    expect(present.sort()).toEqual(
      [...entries.map(({ file }) => file), "PROVENANCE.md", "SHA256SUMS"].sort(),
    )
  })

  it("records the committed binary's SHA-256", () => {
    expect(read("native/hqc5-wasm/hqc5.wasm.sha256").toString("utf8")).toBe(
      `${sha256(read(WASM))}  ${WASM}\n`,
    )
  })

  it("imports nothing and keeps every slot above the stack in fixed memory", async () => {
    const module = await WebAssembly.compile(read(WASM))
    expect(WebAssembly.Module.imports(module)).toEqual([])
    expect(
      Object.fromEntries(
        WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]),
      ),
    ).toEqual({
      memory: "memory",
      ...Object.fromEntries(Object.keys(SLOT_BYTES).map((name) => [name, "function"])),
      hqc5_stack_low: "function",
      hqc5_stack_high: "function",
      hqc5_keygen: "function",
      hqc5_encaps: "function",
      hqc5_decaps: "function",
      hqc5_wipe: "function",
    })

    const { exports } = await WebAssembly.instantiate(module, {})
    const memory = exports.memory as WebAssembly.Memory
    const call = (name: string) => (exports[name] as () => number)()
    expect(memory.buffer.byteLength).toBe(MEMORY_BYTES)
    expect(() => memory.grow(1)).toThrow(RangeError)
    expect(call("hqc5_stack_low")).toBe(0)
    expect(call("hqc5_stack_high")).toBe(STACK_BYTES)

    const slots = Object.entries(SLOT_BYTES)
      .map(([name, size]) => ({ start: call(name), end: call(name) + size }))
      .sort((a, b) => a.start - b.start)
    let floor = STACK_BYTES
    for (const { start, end } of slots) {
      expect(start).toBeGreaterThanOrEqual(floor)
      floor = end
    }
    expect(floor).toBeLessThanOrEqual(MEMORY_BYTES)
  })
})
