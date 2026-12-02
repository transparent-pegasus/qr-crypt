// Golden fixtures for v3 PQ canonical CBOR (the OCF2 frame shape stays v2).
// The hex values were derived from the normative v3 shapes by an independent
// canonical-CBOR oracle that first reproduced the frozen v2 goldens.
// Changing a value requires a wire-protocol revision; do not update them casually.
import { describe, expect, it, vi } from "vitest"
import type { PqMessageEnvelopeV3, QrFrameV2 } from "@/schemas/domain"
import { AppError, type ErrorCode } from "@/crypto/errors"
import {
  decodeCanonicalCbor,
  decodePqEnvelopeV3,
  decodePublicIdentityBundleV3,
  decodeQrFrameV2,
  decodeSignedMessageV3,
  encodeCanonicalCbor,
  encodePqAadV3,
  encodePqEnvelopeV3,
  encodePublicIdentityBundleV3,
  encodeQrFrameV2,
  encodeSignedMessageV3,
  signingTargetBytes,
} from "@/crypto/pq/canonical-cbor"
import {
  HQC_256_SIZES,
  KEM_SIZES,
  ML_KEM_1024_SIZES,
  PQ_PROFILES,
  SIGNATURE_SIZES,
  splitCompositeKemCiphertext,
  splitCompositeKemPublicKey,
} from "@/crypto/pq/profiles"
import { resolveSuite, suiteComponents } from "@/crypto/pq/suites"
import { bytesToHex, sha256Hex } from "@/lib/bytes"
import {
  MAX_ARTIFACT_BYTES_ABSOLUTE,
  MAX_FRAME_PAYLOAD_CHARS,
} from "@/lib/limits"
import { qrByteCapacity } from "@/qr/encode"
import { WIRE_SUITES } from "@/schemas/domain"

const KEY_ID = "AAECAwQFBgcICQoLDA0ODw" // 22-character base64url for bytes 00..0f.
const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

function expectCode(fn: () => unknown, code: ErrorCode): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe(code)
    return
  }
  expect.unreachable("expected AppError " + code)
}

function exactSizeCanonicalMap(
  targetByteLength: number,
  valueWithPayload: (
    payload: Uint8Array,
  ) => Parameters<typeof encodeCanonicalCbor>[0],
): Uint8Array {
  let low = 0
  let high = targetByteLength
  while (low <= high) {
    const payloadBytes = Math.floor((low + high) / 2)
    const encoded = encodeCanonicalCbor(
      valueWithPayload(new Uint8Array(payloadBytes)),
    )
    if (encoded.byteLength === targetByteLength) return encoded
    if (encoded.byteLength < targetByteLength) low = payloadBytes + 1
    else high = payloadBytes - 1
  }
  throw new Error(`cannot construct ${targetByteLength}-byte canonical map`)
}

// ---------------------------------------------------------------------------
// Golden values (frozen hex).
// ---------------------------------------------------------------------------

const AAD_GOLDEN_HEX =
  "a564747970656d70712d6d6573736167652d763365737569746578394d4c2d4b454d2d31" +
  "3032342b4851432d3235362b534c482d4453412d534841322d323536662b484b44462d53" +
  "48413531322b4132353647434d6776657273696f6e0371726563697069656e744b656d4b" +
  "657949647641414543417751464267634943516f4c4441304f4477736b656d4369706865" +
  "727465787453686132353658202222222222222222222222222222222222222222222222" +
  "222222222222222222"

const TINY_FRAME_GOLDEN_HEX =
  "a864747970656871722d6672616d65656368756e6b44aabbccdd6776657273696f6e026a66" +
  "72616d65436f756e74026a6672616d65496e646578006a7472616e73666572496450010101" +
  "010101010101010101010101016c6172746966616374547970656d70712d6d657373616765" +
  "2d76336f746f74616c427974654c656e67746808"

const SIGNING_TARGET_GOLDEN_HEX =
  "a66776657273696f6e03696372656174656441741b0000018bcfe56800696d657373616765" +
  "4964500707070707070707070707070707070769706c61696e7465787444746573747172" +
  "6563697069656e744b656d4b657949647641414543417751464267634943516f4c4441304f" +
  "44777273656e6465725369676e696e674b657949647641414543417751464267634943516f" +
  "4c4441304f4477"

function fixtureEnvelope(): PqMessageEnvelopeV3 {
  return {
    version: 3,
    type: "pq-message-v3",
    suite: SUITE,
    recipientKemKeyId: KEY_ID,
    kemCiphertext: new Uint8Array(15_989).fill(0x33),
    iv: new Uint8Array(12).fill(0x55),
    ciphertext: new Uint8Array(20).fill(0x66),
  }
}

function fixtureFrame(): QrFrameV2 {
  return {
    version: 2,
    type: "qr-frame",
    transferId: new Uint8Array(16).fill(0x01),
    artifactType: "pq-message-v3",
    frameIndex: 0,
    frameCount: 2,
    totalByteLength: 8,
    chunk: new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]),
  }
}

describe("canonical-cbor goldens", () => {
  it("matches the frozen encoded bytes for PqAadV3", () => {
    const bytes = encodePqAadV3({
      version: 3,
      type: "pq-message-v3",
      suite: SUITE,
      recipientKemKeyId: KEY_ID,
      kemCiphertextSha256: new Uint8Array(32).fill(0x22),
    })
    expect(bytesToHex(bytes)).toBe(AAD_GOLDEN_HEX)
  })

  it("encodes equivalent objects with different key insertion order identically", () => {
    const reordered = {
      kemCiphertextSha256: new Uint8Array(32).fill(0x22),
      recipientKemKeyId: KEY_ID,
      suite: SUITE,
      version: 3,
      type: "pq-message-v3",
    }
    expect(bytesToHex(encodeCanonicalCbor(reordered))).toBe(AAD_GOLDEN_HEX)
  })

  it("matches the frozen envelope encoding length and SHA-256", async () => {
    const bytes = encodePqEnvelopeV3(fixtureEnvelope())
    expect(bytes.byteLength).toBe(16_189)
    expect(await sha256Hex(bytes)).toBe(
      "b2470cf8e78bb87e0381c5ca044965e0c4ec63cb58b25570df78e69ddaa3142c",
    )
    // Also pin the first 48 bytes: map header a7 and iv/type/suite ordering.
    expect(bytesToHex(bytes.subarray(0, 48))).toBe(
      "a76269764c55555555555555555555555564747970656d70712d6d6573736167652d763365737569746578394d4c2d4b",
    )
  })

  it("matches the frozen QrFrameV2 encoding and round-trips identically", () => {
    const bytes = encodeQrFrameV2(fixtureFrame())
    expect(bytesToHex(bytes)).toBe(TINY_FRAME_GOLDEN_HEX)
    expect(decodeQrFrameV2(bytes)).toEqual(fixtureFrame())
  })

  it("matches the frozen signing-target bytes for SignedMessageBodyV3", () => {
    const bytes = signingTargetBytes({
      version: 3,
      messageId: new Uint8Array(16).fill(0x07),
      createdAt: 1_700_000_000_000,
      recipientKemKeyId: KEY_ID,
      plaintext: new Uint8Array([0x74, 0x65, 0x73, 0x74]),
      senderSigningKeyId: KEY_ID,
    })
    // createdAt must be uint64 (1b …), not float64 (fb …).
    expect(bytesToHex(bytes)).toBe(SIGNING_TARGET_GOLDEN_HEX)
    expect(bytesToHex(bytes)).toContain("1b0000018bcfe56800")
  })

  it("matches the frozen PublicIdentityBundleV3 encoding length and SHA-256", async () => {
    const bundle = fixtureBundle()
    const bytes = encodePublicIdentityBundleV3(bundle)
    expect(bytes.byteLength).toBe(9_129)
    expect(await sha256Hex(bytes)).toBe(
      "5129850b16194ca7c5dffc774921c27190fa57b8a59649d623fe806255513370",
    )
    expect(decodePublicIdentityBundleV3(bytes)).toEqual(bundle)
  })

  it("round-trips the envelope identically", () => {
    const envelope = fixtureEnvelope()
    expect(decodePqEnvelopeV3(encodePqEnvelopeV3(envelope))).toEqual(envelope)
  })

  it("round-trips a signed message carrying a full SLH-DSA-SHA2-256f signature", () => {
    const message = {
      body: {
        version: 3 as const,
        messageId: new Uint8Array(16).fill(0x07),
        createdAt: 1_700_000_000_000,
        recipientKemKeyId: KEY_ID,
        senderSigningKeyId: KEY_ID,
        plaintext: new Uint8Array([0x74, 0x65, 0x73, 0x74]),
      },
      signature: {
        algorithm: "SLH-DSA-SHA2-256f" as const,
        value: new Uint8Array(49_856).fill(0x5a),
      },
    }
    const bytes = encodeSignedMessageV3(message)
    // 50,059 fixed bytes + 1-byte plaintext header + 4 plaintext bytes.
    expect(bytes).toHaveLength(50_064)
    expect(decodeSignedMessageV3(bytes)).toEqual(message)
  })
})

// ---------------------------------------------------------------------------
// Reject non-canonical and out-of-profile input.
// ---------------------------------------------------------------------------

function fixtureBundle() {
  return {
    version: 3 as const,
    type: "pq-public-identity-v3" as const,
    identityId: KEY_ID,
    name: "テスト",
    kem: {
      algorithm: "ML-KEM-1024+HQC-256" as const,
      keyId: KEY_ID,
      publicKey: new Uint8Array(8805).fill(0x0a),
    },
    signing: {
      algorithm: "SLH-DSA-SHA2-256f" as const,
      keyId: KEY_ID,
      publicKey: new Uint8Array(64).fill(0x0b),
    },
    createdAt: 1_700_000_000_000,
  }
}

describe("canonical-cbor rejections", () => {
  const rejects: [string, string][] = [
    ["duplicate key", "a2616101616102"],
    ["key-order violation", "a2616201616102"],
    ["indefinite-length map", "bf616101ff"],
    ["trailing data", "0101"],
    ["float64", "fb4000000000000000"],
    ["negative integer", "20"],
    ["tag", "c001"],
    ["array", "8101"],
    ["null", "f6"],
    ["non-minimal integer (23 encoded in two bytes)", "1817"],
    ["non-minimal length header (text length 3 encoded in two bytes)", "7803616263"],
    ["empty input", ""],
  ]
  for (const [label, hex] of rejects) {
    it(`decodeCanonicalCbor rejects ${label}`, () => {
      expectCode(() => decodeCanonicalCbor(hexToBytes(hex)), "INVALID_QR_PAYLOAD")
    })
  }

  it("rejects an envelope containing an unknown key", () => {
    const bytes = encodeCanonicalCbor({
      ...(fixtureEnvelope() as unknown as Record<string, never>),
      extra: 1,
    } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
    expectCode(() => decodePqEnvelopeV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it.each([10, 1_568, 15_988, 15_990])(
    "rejects an envelope whose %iB KEM ciphertext disagrees with the composite suite",
    (kemCiphertextBytes) => {
      const broken = {
        ...fixtureEnvelope(),
        kemCiphertext: new Uint8Array(kemCiphertextBytes),
      }
      expectCode(() => encodePqEnvelopeV3(broken), "INVALID_QR_PAYLOAD")
      const bytes = encodeCanonicalCbor(
        broken as unknown as Parameters<typeof encodeCanonicalCbor>[0],
      )
      expectCode(() => decodePqEnvelopeV3(bytes), "INVALID_QR_PAYLOAD")
    },
  )

  it("rejects a retired v2 PQ envelope at the v3 decoder", () => {
    const bytes = encodeCanonicalCbor({
      version: 2,
      type: "pq-message",
      suite: "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM",
      recipientKemKeyId: KEY_ID,
      kemCiphertext: new Uint8Array(1568).fill(0x33),
      iv: new Uint8Array(12).fill(0x55),
      ciphertext: new Uint8Array(20).fill(0x66),
    })
    expectCode(() => decodePqEnvelopeV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it.each([
    ["version", 2],
    ["type", "pq-message"],
    ["suite", "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM"],
  ] as const)("rejects a v3 envelope whose %s is retired", (field, value) => {
    const bytes = encodeCanonicalCbor({
      ...(fixtureEnvelope() as unknown as Record<string, never>),
      [field]: value,
    } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
    expectCode(() => decodePqEnvelopeV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it("rejects a signed message with a missing signature", () => {
    const bytes = encodeCanonicalCbor({
      body: {
        version: 3,
        messageId: new Uint8Array(16),
        createdAt: 1,
        recipientKemKeyId: KEY_ID,
        plaintext: new Uint8Array([0x01]),
        senderSigningKeyId: KEY_ID,
      },
    } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
    expectCode(() => decodeSignedMessageV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it.each([
    ["a retired ML-DSA-87 signature", "ML-DSA-87", 4_627],
    ["a short SLH-DSA-SHA2-256f signature", "SLH-DSA-SHA2-256f", 49_855],
    ["a long SLH-DSA-SHA2-256f signature", "SLH-DSA-SHA2-256f", 49_857],
  ] as const)("rejects a signed message with %s", (_label, algorithm, length) => {
    const bytes = encodeCanonicalCbor({
      body: {
        version: 3,
        messageId: new Uint8Array(16),
        createdAt: 1,
        recipientKemKeyId: KEY_ID,
        plaintext: new Uint8Array([0x01]),
        senderSigningKeyId: KEY_ID,
      },
      signature: { algorithm, value: new Uint8Array(length) },
    })
    expectCode(() => decodeSignedMessageV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it.each([
    [
      "a lone ML-KEM-1024 KEM",
      { algorithm: "ML-KEM-1024", keyId: KEY_ID, publicKey: new Uint8Array(1568) },
      undefined,
    ],
    [
      "a composite KEM key one byte short",
      {
        algorithm: "ML-KEM-1024+HQC-256",
        keyId: KEY_ID,
        publicKey: new Uint8Array(8804),
      },
      undefined,
    ],
    [
      "a retired ML-DSA-87 signing key",
      undefined,
      { algorithm: "ML-DSA-87", keyId: KEY_ID, publicKey: new Uint8Array(2592) },
    ],
  ] as const)("rejects a mixed-profile bundle with %s", (_label, kem, signing) => {
    const bundle = fixtureBundle()
    const bytes = encodeCanonicalCbor({
      ...bundle,
      kem: kem ?? bundle.kem,
      signing: signing ?? bundle.signing,
    } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
    expectCode(() => decodePublicIdentityBundleV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it("rejects a retired v2 public identity bundle", () => {
    const bytes = encodeCanonicalCbor({
      version: 2,
      type: "pq-public-identity",
      identityId: KEY_ID,
      kem: {
        algorithm: "ML-KEM-1024",
        keyId: KEY_ID,
        publicKey: new Uint8Array(1568).fill(0x0a),
      },
      signing: {
        algorithm: "ML-DSA-87",
        keyId: KEY_ID,
        publicKey: new Uint8Array(2592).fill(0x0b),
      },
      createdAt: 1,
    })
    expectCode(() => decodePublicIdentityBundleV3(bytes), "INVALID_QR_PAYLOAD")
  })

  it.each(["pq-message", "pq-public-identity"])(
    "rejects a frame carrying retired artifact type %s",
    (artifactType) => {
      const bytes = encodeCanonicalCbor({
        ...(fixtureFrame() as unknown as Record<string, never>),
        artifactType,
      } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
      expectCode(() => decodeQrFrameV2(bytes), "INVALID_QR_PAYLOAD")
    },
  )

  it("rejects a frame with frameIndex ≥ frameCount", () => {
    const bytes = encodeCanonicalCbor({
      ...(fixtureFrame() as unknown as Record<string, never>),
      frameIndex: 2,
    } as unknown as Parameters<typeof encodeCanonicalCbor>[0])
    expectCode(() => decodeQrFrameV2(bytes), "INVALID_QR_PAYLOAD")
  })

  it("accepts canonical input at the absolute byte boundary and rejects one byte beyond", () => {
    const valueWithPayload = (payload: Uint8Array) => ({
      type: "pq-message-v3",
      payload,
    })
    const atLimit = exactSizeCanonicalMap(
      MAX_ARTIFACT_BYTES_ABSOLUTE,
      valueWithPayload,
    )
    const beyondLimit = exactSizeCanonicalMap(
      MAX_ARTIFACT_BYTES_ABSOLUTE + 1,
      valueWithPayload,
    )

    expect(atLimit).toHaveLength(MAX_ARTIFACT_BYTES_ABSOLUTE)
    const decoded = decodeCanonicalCbor(atLimit) as Record<string, unknown>
    expect(decoded["type"]).toBe("pq-message-v3")
    expect(decoded["payload"]).toBeInstanceOf(Uint8Array)
    expect((decoded["payload"] as Uint8Array).byteLength).toBeGreaterThan(0)
    expect(
      encodeCanonicalCbor(
        decoded as Parameters<typeof encodeCanonicalCbor>[0],
      ),
    ).toEqual(atLimit)
    expect(beyondLimit).toHaveLength(MAX_ARTIFACT_BYTES_ABSOLUTE + 1)
    expectCode(
      () => decodeCanonicalCbor(beyondLimit),
      "INVALID_QR_PAYLOAD",
    )
  })

  it("rejects a maximum-size canonical map with too many unique entries", () => {
    const manyUniqueEntries = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`k${index}`, index]),
    )
    const bytes = exactSizeCanonicalMap(
      MAX_ARTIFACT_BYTES_ABSOLUTE,
      (payload) =>
        ({
          ...manyUniqueEntries,
          payload,
        }) as Parameters<typeof encodeCanonicalCbor>[0],
    )

    expect(bytes).toHaveLength(MAX_ARTIFACT_BYTES_ABSOLUTE)
    expectCode(() => decodeCanonicalCbor(bytes), "INVALID_QR_PAYLOAD")
  })

  it("rejects aggregate map entries, oversized keys, and oversized text", () => {
    const nestedNineEntries = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`k${index}`, index]),
    )
    const aggregateFourteenEntries = encodeCanonicalCbor({
      a: 1,
      b: 2,
      c: 3,
      d: 4,
      nested: nestedNineEntries,
    })
    const oversizedKey = encodeCanonicalCbor({
      ["k".repeat(20)]: 1,
    })
    const oversizedText = encodeCanonicalCbor({
      a: "x".repeat(301),
    })

    for (const bytes of [
      aggregateFourteenEntries,
      oversizedKey,
      oversizedText,
    ]) {
      expectCode(() => decodeCanonicalCbor(bytes), "INVALID_QR_PAYLOAD")
    }
  })

  it("retains no attacker-selected key encoding across repeated decodes", () => {
    const attackerKeys = Array.from(
      { length: 24 },
      (_, index) => `k${String(index).padStart(17, "0")}`,
    )
    const submissions = attackerKeys.map((key, index) =>
      encodeCanonicalCbor({ [key]: index }),
    )
    const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode")

    try {
      const firstRound = submissions.map((bytes) =>
        decodeCanonicalCbor(bytes),
      )
      const secondRound = submissions.map((bytes) =>
        decodeCanonicalCbor(bytes),
      )

      for (let index = 0; index < attackerKeys.length; index += 1) {
        expect(Object.getPrototypeOf(firstRound[index] as object)).toBeNull()
        expect(Object.getPrototypeOf(secondRound[index] as object)).toBeNull()
        expect(secondRound[index]).not.toBe(firstRound[index])
      }

      const attackerKeyEncodes = encodeSpy.mock.calls
        .map(([value]) => value)
        .filter(
          (value): value is string =>
            typeof value === "string" && attackerKeys.includes(value),
        )
      for (const key of attackerKeys) {
        expect(attackerKeyEncodes.filter((value) => value === key)).toHaveLength(
          2,
        )
      }
    } finally {
      encodeSpy.mockRestore()
    }
  })
})

// ---------------------------------------------------------------------------
// Suite contract and capacity consistency.
// ---------------------------------------------------------------------------

describe("suite contract", () => {
  it("round-trips resolveSuite and suiteComponents consistently", () => {
    for (const suite of WIRE_SUITES) {
      const components = suiteComponents(suite)
      expect(resolveSuite(components.kem, components.signature)).toBe(suite)
    }
  })

  it("pins the single active suite and its components", () => {
    expect(WIRE_SUITES).toEqual([SUITE])
    expect(suiteComponents(SUITE)).toEqual({
      kem: "ML-KEM-1024+HQC-256",
      signature: "SLH-DSA-SHA2-256f",
    })
  })

  it("rejects retired algorithm combinations", () => {
    expectCode(
      () => resolveSuite("ML-KEM-1024" as never, "SLH-DSA-SHA2-256f"),
      "UNSUPPORTED_ALGORITHM",
    )
    expectCode(
      () => resolveSuite("ML-KEM-1024+HQC-256", "ML-DSA-87" as never),
      "UNSUPPORTED_ALGORITHM",
    )
    expectCode(
      () => suiteComponents("ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM" as never),
      "UNSUPPORTED_ALGORITHM",
    )
  })

  it("matches MAX_FRAME_PAYLOAD_CHARS to QR v40 EC-Q capacity", () => {
    expect(MAX_FRAME_PAYLOAD_CHARS).toBe(qrByteCapacity("Q"))
  })
})

// ---------------------------------------------------------------------------
// Size tables and the normative composite KEM byte layout.
// ---------------------------------------------------------------------------

describe("composite KEM layout and size tables", () => {
  it("pins the component, composite, and signature size tables", () => {
    expect(ML_KEM_1024_SIZES).toEqual({
      algorithm: "ML-KEM-1024",
      publicKeyBytes: 1568,
      secretKeyBytes: 3168,
      ciphertextBytes: 1568,
      sharedSecretBytes: 32,
      seedBytes: 64,
    })
    expect(HQC_256_SIZES).toEqual({
      algorithm: "HQC-256",
      publicKeyBytes: 7237,
      secretKeyBytes: 32,
      ciphertextBytes: 14421,
      sharedSecretBytes: 32,
      seedBytes: 32,
    })
    expect(KEM_SIZES["ML-KEM-1024+HQC-256"]).toEqual({
      algorithm: "ML-KEM-1024+HQC-256",
      publicKeyBytes: 8805,
      ciphertextBytes: 15989,
      sharedSecretBytes: 64,
    })
    expect(SIGNATURE_SIZES["SLH-DSA-SHA2-256f"]).toEqual({
      algorithm: "SLH-DSA-SHA2-256f",
      publicKeyBytes: 64,
      secretKeyBytes: 128,
      signatureBytes: 49856,
      seedBytes: 96,
    })
    expect(PQ_PROFILES.maximum).toEqual({
      id: "maximum",
      kem: KEM_SIZES["ML-KEM-1024+HQC-256"],
      signature: SIGNATURE_SIZES["SLH-DSA-SHA2-256f"],
      symmetric: "AES-256-GCM",
      kdf: "HKDF-SHA-512",
    })
  })

  it("splits the composite public key and ciphertext ML-KEM-1024 first", () => {
    const publicKey = new Uint8Array(8805)
    publicKey.fill(0x01, 0, 1568)
    publicKey.fill(0x02, 1568)
    const { mlKemPublicKey, hqcPublicKey } = splitCompositeKemPublicKey(publicKey)
    expect(mlKemPublicKey).toEqual(new Uint8Array(1568).fill(0x01))
    expect(hqcPublicKey).toEqual(new Uint8Array(7237).fill(0x02))

    const ciphertext = new Uint8Array(15_989)
    ciphertext.fill(0x03, 0, 1568)
    ciphertext.fill(0x04, 1568)
    const { mlKemCiphertext, hqcCiphertext } = splitCompositeKemCiphertext(ciphertext)
    expect(mlKemCiphertext).toEqual(new Uint8Array(1568).fill(0x03))
    expect(hqcCiphertext).toEqual(new Uint8Array(14_421).fill(0x04))

    // Owned copies: mutating the composite input never reaches a split half.
    publicKey.fill(0)
    ciphertext.fill(0)
    expect(mlKemPublicKey[0]).toBe(0x01)
    expect(hqcCiphertext[0]).toBe(0x04)
  })

  it.each([0, 1568, 8804, 8806])("rejects a %iB composite public key", (length) => {
    expectCode(
      () => splitCompositeKemPublicKey(new Uint8Array(length)),
      "INVALID_QR_PAYLOAD",
    )
  })

  it.each([0, 1568, 15_988, 15_990])("rejects a %iB composite ciphertext", (length) => {
    expectCode(
      () => splitCompositeKemCiphertext(new Uint8Array(length)),
      "INVALID_QR_PAYLOAD",
    )
  })
})
