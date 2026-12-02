// Node-only access to the committed hqc5.wasm: tests read it from disk, never the network.
import { readFile } from "node:fs/promises"
import { createHqc256FromBytes, type HqcKemProvider } from "@/crypto/pq/provider-hqc"

const HQC5_WASM = new URL("../../src/crypto/pq/wasm/hqc5.wasm", import.meta.url)

export function readHqc5WasmBytes(): Promise<Uint8Array> {
  return readFile(HQC5_WASM)
}

export async function createNodeHqc256(): Promise<HqcKemProvider> {
  return createHqc256FromBytes(await readHqc5WasmBytes())
}
