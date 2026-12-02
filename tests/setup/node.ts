import "fake-indexeddb/auto"
import { vi } from "vitest"
import { installWebLocksStub } from "../helpers/web-locks"

installWebLocksStub()

// Node cannot fetch the Vite ?url asset, so code under test gets the committed
// hqc5.wasm from disk instead: same bytes, zero network.
vi.mock("@/crypto/pq/hqc5-wasm-bytes", async () => {
  const { readHqc5WasmBytes } = await import("../helpers/hqc-node")
  return {
    loadHqc5WasmBytes: async () => Uint8Array.from(await readHqc5WasmBytes()).buffer,
  }
})
