import { describe, expect, it } from "vitest"
import { QR_PREFIX_V2 } from "@/qr/wire-codec"

describe("payload prefix contract", () => {
  it("payload prefixes expose only the active wire family", () => {
    expect(QR_PREFIX_V2["pq-message-v3"]).toBe("OCM3:")
    expect(QR_PREFIX_V2["pq-public-identity-v3"]).toBe("OCI3:")
    expect(QR_PREFIX_V2["sym-message"]).toBe("OCA2:")
    expect(QR_PREFIX_V2["symmetric-key"]).toBe("OCK2:")
    expect(QR_PREFIX_V2.frame).toBe("OCF2:")
    expect(Object.values(QR_PREFIX_V2)).not.toContain("OCM2:")
    expect(Object.values(QR_PREFIX_V2)).not.toContain("OCI2:")
  })
})
