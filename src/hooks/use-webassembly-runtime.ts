import { useEffect, useState } from "react"
import {
  probeWebAssemblyRuntime,
  webAssemblyRuntimeSupport,
} from "@/lib/feature-detect"

/**
 * The boot-time WebAssembly probe, as React state: undefined until it settles.
 * Post-quantum surfaces gate only on a confirmed false; while the answer is
 * unknown the Worker still fails closed with WORKER_UNAVAILABLE on its own.
 */
export function useWebAssemblyRuntime(): boolean | undefined {
  const [available, setAvailable] = useState(webAssemblyRuntimeSupport)

  useEffect(() => {
    if (available !== undefined) return
    let active = true
    void probeWebAssemblyRuntime().then((settled) => {
      if (active) setAvailable(settled)
    })
    return () => {
      active = false
    }
  }, [available])

  return available
}
