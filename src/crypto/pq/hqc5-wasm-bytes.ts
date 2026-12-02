// Same-origin hqc5.wasm for the PQ Worker; offline, the service-worker precache serves it.
// Node tests replace this module (tests/setup/node.ts) and read the file from disk.
import hqc5WasmUrl from "@/crypto/pq/wasm/hqc5.wasm?url"
import { AppError } from "@/crypto/errors"

export async function loadHqc5WasmBytes(): Promise<ArrayBuffer> {
  try {
    const response = await fetch(hqc5WasmUrl)
    if (!response.ok) throw new AppError("WORKER_UNAVAILABLE")
    return await response.arrayBuffer()
  } catch {
    throw new AppError("WORKER_UNAVAILABLE")
  }
}
