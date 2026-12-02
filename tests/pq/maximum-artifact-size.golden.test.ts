import { describe, expect, it } from "vitest"
import {
  encodeCanonicalCbor,
  encodePqEnvelopeV3,
  encodePublicIdentityBundleV3,
  encodeQrFrameV2,
  encodeSignedMessageV3,
} from "@/crypto/pq/canonical-cbor"
import { KEM_SIZES, SIGNATURE_SIZES } from "@/crypto/pq/profiles"
import { toBase64Url } from "@/lib/base64url"
import { concatBytes } from "@/lib/bytes"
import {
  FRAME_BYTES_MAX,
  FRAME_BYTES_MIN,
  FRAME_BYTES_STEP,
  FRAME_BYTES_VALUES,
  MAX_ARTIFACT_BYTES_ABSOLUTE,
  MAX_FRAME_PAYLOAD_CHARS,
  MAX_PQ_PLAINTEXT_BYTES,
  minimumFrameBytesForArtifact,
  PROTOCOL_MAX_FRAMES,
  TRANSFER_TIMEOUT_MINUTES_DEFAULT,
} from "@/lib/limits"
import { payloadFits, renderQrSvgString } from "@/qr/encode"
import { TransferAssembler } from "@/qr/multipart/assemble"
import { splitIntoFrames } from "@/qr/multipart/split"
import { decodeFramePayload, encodeFrameToPayload, QR_PREFIX_V2 } from "@/qr/wire-codec"
import {
  ARTIFACT_TYPES,
  type ArtifactType,
  type QrFrameV2,
  SINGLE_FRAME_ARTIFACT_TYPES,
} from "@/schemas/domain"
import { env, parseAppEnv } from "@/schemas/env-schema"

const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"
const CREATED_AT = 1_700_000_000_000
const FRAME_BYTES = [
  100, 200, 300, 400, 500, 600, 700, 800, 900, 1_000,
] as const

interface ArtifactFixture {
  label: string
  artifactType: ArtifactType
  bytes: Uint8Array
  expectedBytes: number
  expectedFrames: Record<(typeof FRAME_BYTES)[number], number>
}

function messageArtifact(plaintextBytes: number): Uint8Array {
  const innerBytes = encodeSignedMessageV3({
    body: {
      version: 3,
      messageId: new Uint8Array(16).fill(0x11),
      createdAt: CREATED_AT,
      recipientKemKeyId: KEY_ID,
      senderSigningKeyId: KEY_ID,
      plaintext: new Uint8Array(plaintextBytes).fill(0x22),
    },
    signature: {
      algorithm: "SLH-DSA-SHA2-256f",
      value: new Uint8Array(SIGNATURE_SIZES["SLH-DSA-SHA2-256f"].signatureBytes).fill(
        0x33,
      ),
    },
  })
  return encodePqEnvelopeV3({
    version: 3,
    type: "pq-message-v3",
    suite: "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
    recipientKemKeyId: KEY_ID,
    kemCiphertext: new Uint8Array(KEM_SIZES["ML-KEM-1024+HQC-256"].ciphertextBytes).fill(
      0x44,
    ),
    iv: new Uint8Array(12).fill(0x66),
    // WebCrypto AES-GCM output length is canonical inner CBOR plus a 128-bit tag.
    ciphertext: new Uint8Array(innerBytes.byteLength + 16).fill(0x77),
  })
}

function publicIdentityArtifact(name: string): Uint8Array {
  return encodePublicIdentityBundleV3({
    version: 3,
    type: "pq-public-identity-v3",
    identityId: KEY_ID,
    name,
    kem: {
      algorithm: "ML-KEM-1024+HQC-256",
      keyId: KEY_ID,
      publicKey: new Uint8Array(8805).fill(0x88),
    },
    signing: {
      algorithm: "SLH-DSA-SHA2-256f",
      keyId: KEY_ID,
      publicKey: new Uint8Array(64).fill(0x99),
    },
    createdAt: CREATED_AT,
  })
}

function artifactFixtures(): ArtifactFixture[] {
  return [
    {
      label: "signed / empty plaintext",
      artifactType: "pq-message-v3",
      bytes: messageArtifact(0),
      expectedBytes: 66_247,
      expectedFrames: {
        100: 663,
        200: 332,
        300: 221,
        400: 166,
        500: 133,
        600: 111,
        700: 95,
        800: 83,
        900: 74,
        1_000: 67,
      },
    },
    {
      label: "signed / maximum plaintext",
      artifactType: "pq-message-v3",
      bytes: messageArtifact(MAX_PQ_PLAINTEXT_BYTES),
      expectedBytes: 126_251,
      expectedFrames: {
        100: 1_263,
        200: 632,
        300: 421,
        400: 316,
        500: 253,
        600: 211,
        700: 181,
        800: 158,
        900: 141,
        1_000: 127,
      },
    },
    {
      label: "OCI3 public bundle",
      artifactType: "pq-public-identity-v3",
      bytes: publicIdentityArtifact("テスト"),
      expectedBytes: 9_129,
      expectedFrames: {
        100: 92,
        200: 46,
        300: 31,
        400: 23,
        500: 19,
        600: 16,
        700: 14,
        800: 12,
        900: 11,
        1_000: 10,
      },
    },
  ]
}

function worstMetadataFrame(artifactType: ArtifactType, chunkBytes: number): QrFrameV2 {
  // Symmetric artifacts are single-frame by protocol, so their worst case is one
  // frame carrying the whole artifact, not a 128-frame header that no legal
  // transfer can produce.
  const singleFrame = SINGLE_FRAME_ARTIFACT_TYPES.has(artifactType)
  return {
    version: 2,
    type: "qr-frame",
    transferId: new Uint8Array(16).fill(0xee),
    artifactType,
    frameIndex: singleFrame ? 0 : PROTOCOL_MAX_FRAMES - 1,
    frameCount: singleFrame ? 1 : PROTOCOL_MAX_FRAMES,
    totalByteLength: singleFrame ? chunkBytes : MAX_ARTIFACT_BYTES_ABSOLUTE,
    chunk: new Uint8Array(chunkBytes).fill(0xa5),
  }
}

describe("maximum canonical CBOR artifact sizing", () => {
  it("pins the complete active density grid", () => {
    expect(FRAME_BYTES_VALUES).toEqual(FRAME_BYTES)
  })

  for (const fixture of artifactFixtures()) {
    it(`${fixture.label} freezes bytes, OCF2 counts, and real EC-Q generation`, async () => {
      expect(fixture.bytes.byteLength).toBe(fixture.expectedBytes)
      for (const frameBytes of FRAME_BYTES) {
        const expectedFrames = fixture.expectedFrames[frameBytes]
        if (expectedFrames > env.qrMaxFrames) {
          await expect(
            splitIntoFrames({
              artifactType: fixture.artifactType,
              artifactBytes: fixture.bytes,
              frameBytes,
            }),
          ).rejects.toMatchObject({ code: "QR_TOO_LARGE" })
          continue
        }
        const frames = await splitIntoFrames({
          artifactType: fixture.artifactType,
          artifactBytes: fixture.bytes,
          frameBytes,
        })
        expect(frames).toHaveLength(expectedFrames)
        for (const frame of frames) {
          const payload = encodeFrameToPayload(frame)
          expect(payloadFits(payload, "Q")).toBe(true)
          const svg = await renderQrSvgString(payload, { ecLevel: "Q" })
          expect(svg).toContain("<svg")
        }
      }
    }, 60_000)
  }

  it("generates every worst-metadata 1000B frame within the EC-Q capacity", async () => {
    const payloadLengths: Array<{
      artifactType: ArtifactType
      cborLength: number
      payloadLength: number
    }> = []

    for (const artifactType of ARTIFACT_TYPES) {
      const singleFrame = SINGLE_FRAME_ARTIFACT_TYPES.has(artifactType)
      const frame = worstMetadataFrame(artifactType, FRAME_BYTES_MAX)
      expect(frame).toMatchObject({
        artifactType,
        frameIndex: singleFrame ? 0 : 127,
        frameCount: singleFrame ? 1 : 128,
        totalByteLength: singleFrame ? FRAME_BYTES_MAX : MAX_ARTIFACT_BYTES_ABSOLUTE,
      })
      expect(frame.chunk).toHaveLength(1_000)
      const payload = encodeFrameToPayload(frame)
      payloadLengths.push({
        artifactType,
        cborLength: encodeQrFrameV2(frame).byteLength,
        payloadLength: payload.length,
      })
      expect(payloadFits(payload, "Q")).toBe(true)
      await expect(
        renderQrSvgString(payload, { ecLevel: "Q" }),
      ).resolves.toContain("<svg")
    }

    const longest = payloadLengths.reduce((current, candidate) =>
      candidate.payloadLength > current.payloadLength ? candidate : current,
    )
    expect(longest, JSON.stringify(payloadLengths)).toEqual({
      artifactType: "pq-public-identity-v3",
      cborLength: 1_143,
      payloadLength: 1_529,
    })
    expect(longest.payloadLength).toBeLessThanOrEqual(MAX_FRAME_PAYLOAD_CHARS)
  }, 60_000)

  it("rejects a 1100B chunk even though its raw frame fits EC-Q", () => {
    const rawFrame = worstMetadataFrame(
      "pq-public-identity-v3",
      FRAME_BYTES_MAX + FRAME_BYTES_STEP,
    )
    expect(rawFrame.chunk).toHaveLength(1_100)
    const rawFrameBytes = encodeCanonicalCbor({ ...rawFrame })
    const payload = `${QR_PREFIX_V2.frame}${toBase64Url(rawFrameBytes)}`

    // Exactly at the EC-Q character limit, so only the chunk guard rejects it.
    expect(payload).toHaveLength(MAX_FRAME_PAYLOAD_CHARS)
    expect(payloadFits(payload, "Q")).toBe(true)
    expect(() => decodeFramePayload(payload)).toThrowError(
      expect.objectContaining({ code: "INVALID_QR_PAYLOAD" }),
    )
  })

  it("signed sizing formula stays exact across canonical byte-string header boundaries", () => {
    // 66,243 fixed bytes + plaintext header + plaintext + outer ciphertext
    // header, where the outer ciphertext is 50,075 + plaintext header + plaintext.
    for (const [plaintextBytes, expectedArtifactBytes] of [
      [0, 66_247],
      [1, 66_248],
      [23, 66_270],
      [24, 66_272],
      [255, 66_503],
      [256, 66_505],
      // The outer ciphertext crosses 65,535 → 65,536 here (3 → 5 byte header).
      [15_457, 81_706],
      [15_458, 81_709],
      [16_384, 82_635],
      [MAX_PQ_PLAINTEXT_BYTES, 126_251],
      // The largest plaintext that still fits the 128,000-byte transfer budget.
      [61_749, MAX_ARTIFACT_BYTES_ABSOLUTE],
      [61_750, MAX_ARTIFACT_BYTES_ABSOLUTE + 1],
    ] as const) {
      expect(messageArtifact(plaintextBytes)).toHaveLength(expectedArtifactBytes)
    }
  })

  it("round-trips a maximum PQ plaintext as 127 EC-Q frames byte for byte", async () => {
    const artifactBytes = messageArtifact(MAX_PQ_PLAINTEXT_BYTES)
    expect(MAX_PQ_PLAINTEXT_BYTES).toBe(60_000)
    expect(artifactBytes).toHaveLength(126_251)

    const frames = await splitIntoFrames({
      artifactType: "pq-message-v3",
      artifactBytes,
      frameBytes: FRAME_BYTES_MAX,
    })
    expect(frames).toHaveLength(127)
    expect(
      frames.every((frame) => payloadFits(encodeFrameToPayload(frame), "Q")),
    ).toBe(true)

    const assembler = new TransferAssembler({
      transferTimeoutMinutes: TRANSFER_TIMEOUT_MINUTES_DEFAULT,
    })
    let state = assembler.state()
    for (const frame of frames) {
      state = await assembler.add(encodeFrameToPayload(frame))
    }
    expect(state.kind).toBe("complete")
    if (state.kind !== "complete") throw new Error("transfer did not complete")
    expect(state.artifactBytes).toEqual(artifactBytes)

    expect(() =>
      parseAppEnv({
        VITE_MAX_PLAINTEXT_BYTES: String(MAX_PQ_PLAINTEXT_BYTES + 1),
      }),
    ).toThrow("Invalid environment variables")
    expect(() => parseAppEnv({ VITE_MAX_PLAINTEXT_BYTES: "60001" })).toThrow(
      "Invalid environment variables",
    )
  }, 60_000)

  it("env capacity guard uses maximum internal density for every active stop", () => {
    // 751 B makes the artifact exactly 67,000 bytes, so a one-byte error in the
    // pinned fixed-byte constants flips the required frame count.
    expect(messageArtifact(751)).toHaveLength(67_000)
    for (const plaintextBytes of [MAX_PQ_PLAINTEXT_BYTES, 16_384, 751, 752]) {
      const signedArtifactBytes = messageArtifact(plaintextBytes).byteLength
      const requiredFrames = Math.ceil(signedArtifactBytes / FRAME_BYTES_MAX)
      for (const [frameBytes, frameIntervalMs] of [
        [1_000, 200],
        [100, 2_000],
      ] as const) {
        expect(
          parseAppEnv({
            VITE_MAX_PLAINTEXT_BYTES: String(plaintextBytes),
            VITE_QR_FRAME_BYTES: String(frameBytes),
            VITE_QR_FRAME_INTERVAL_MS: String(frameIntervalMs),
            VITE_QR_MAX_FRAMES: String(requiredFrames),
          }),
        ).toMatchObject({
          maxPlaintextBytes: plaintextBytes,
          qrFrameBytes: frameBytes,
          qrFrameIntervalMs: frameIntervalMs,
          qrMaxFrames: requiredFrames,
        })
        expect(() =>
          parseAppEnv({
            VITE_MAX_PLAINTEXT_BYTES: String(plaintextBytes),
            VITE_QR_FRAME_BYTES: String(frameBytes),
            VITE_QR_FRAME_INTERVAL_MS: String(frameIntervalMs),
            VITE_QR_MAX_FRAMES: String(requiredFrames - 1),
          }),
        ).toThrow(
          "the maximum signed canonical CBOR for VITE_MAX_PLAINTEXT_BYTES does not fit within VITE_QR_MAX_FRAMES × the maximum selectable frame density",
        )
      }
    }
    expect(() =>
      parseAppEnv({
        VITE_QR_FRAME_BYTES: "250",
      }),
    ).toThrow("Invalid environment variables")
  })

  it("uses the compatible 100B preference for public-key artifacts", async () => {
    for (const fixture of artifactFixtures()) {
      if (fixture.artifactType !== "pq-public-identity-v3") continue
      const frames = await splitIntoFrames({
        artifactType: fixture.artifactType,
        artifactBytes: fixture.bytes,
        frameBytes: FRAME_BYTES_MIN,
      })
      expect(frames).toHaveLength(fixture.expectedFrames[FRAME_BYTES_MIN])
      expect(concatBytes(...frames.map((frame) => frame.chunk))).toEqual(fixture.bytes)
    }
  })

  it.each([
    {
      caseName: "signed empty",
      plaintextBytes: 0,
      qrMaxFrames: PROTOCOL_MAX_FRAMES,
      expectedMinimum: 600,
      expectedFrames: 111,
    },
    {
      caseName: "signed maximum",
      plaintextBytes: MAX_PQ_PLAINTEXT_BYTES,
      qrMaxFrames: PROTOCOL_MAX_FRAMES,
      expectedMinimum: FRAME_BYTES_MAX,
      expectedFrames: 127,
    },
  ])(
    "clamps the compatible 100B preference to $expectedMinimum bytes for $caseName",
    async ({ plaintextBytes, qrMaxFrames, expectedMinimum, expectedFrames }) => {
      const originalMaximum = env.qrMaxFrames
      try {
        env.qrMaxFrames = qrMaxFrames
        const artifactBytes = messageArtifact(plaintextBytes)
        const minimum = minimumFrameBytesForArtifact(artifactBytes.byteLength)
        expect(minimum).toBe(expectedMinimum)
        const frames = await splitIntoFrames({
          artifactType: "pq-message-v3",
          artifactBytes,
          frameBytes: Math.max(FRAME_BYTES_MIN, minimum),
        })
        expect(frames).toHaveLength(expectedFrames)
      } finally {
        env.qrMaxFrames = originalMaximum
      }
    },
  )

  it("fails closed when the grid-rounded minimum exceeds the active density maximum", async () => {
    const artifactBytes = messageArtifact(MAX_PQ_PLAINTEXT_BYTES)
    const originalMaximum = env.qrMaxFrames
    try {
      env.qrMaxFrames = 10
      const minimum = minimumFrameBytesForArtifact(artifactBytes.byteLength)
      expect(minimum).toBeGreaterThan(FRAME_BYTES_MAX)
      expect(minimum % FRAME_BYTES_STEP).toBe(0)
      await expect(
        splitIntoFrames({
          artifactType: "pq-message-v3",
          artifactBytes,
          frameBytes: FRAME_BYTES_MAX,
        }),
      ).rejects.toMatchObject({ code: "QR_TOO_LARGE" })
    } finally {
      env.qrMaxFrames = originalMaximum
    }
  })

  it("raises the compatible 100B preference for a 16KiB signed artifact and keeps 1000B valid", async () => {
    const artifactBytes = messageArtifact(16_384)
    expect(artifactBytes).toHaveLength(82_635)
    const minimum = minimumFrameBytesForArtifact(artifactBytes.byteLength)
    expect(minimum).toBe(700)
    await expect(
      splitIntoFrames({
        artifactType: "pq-message-v3",
        artifactBytes,
        frameBytes: FRAME_BYTES_MIN,
      }),
    ).rejects.toMatchObject({ code: "QR_TOO_LARGE" })
    const lowDensityFrames = await splitIntoFrames({
      artifactType: "pq-message-v3",
      artifactBytes,
      frameBytes: minimum,
    })
    const highDensityFrames = await splitIntoFrames({
      artifactType: "pq-message-v3",
      artifactBytes,
      frameBytes: FRAME_BYTES_MAX,
    })
    expect(lowDensityFrames).toHaveLength(119)
    expect(highDensityFrames).toHaveLength(83)
  })

  it("fails one byte over the independent absolute maximum before generation", async () => {
    const artifactBytes = new Uint8Array(MAX_ARTIFACT_BYTES_ABSOLUTE + 1)
    expect(minimumFrameBytesForArtifact(artifactBytes.byteLength)).toBe(1_100)
    await expect(
      splitIntoFrames({
        artifactType: "pq-message-v3",
        artifactBytes,
        frameBytes: FRAME_BYTES_MAX,
      }),
    ).rejects.toMatchObject({ code: "QR_TOO_LARGE" })
  })
})
