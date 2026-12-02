// Golden fixtures for v3 PQ byte conventions. The hex values were derived from
// the normative v3 layout by an independent canonical-CBOR/SHA oracle (not this
// implementation) that first reproduced the frozen v2 goldens.
import { describe, expect, it } from "vitest"
import type {
  ArtifactType,
  PublicIdentityBundleV3,
  VaultComponentAlgorithm,
  VaultSecretRole,
} from "@/schemas/domain"
import { AppError, type ErrorCode } from "@/crypto/errors"
import { encodeCanonicalCbor } from "@/crypto/pq/canonical-cbor"
import {
  buildVaultAadV3,
  hkdfInfoV3,
  hkdfSaltV3,
  kemTranscriptHashV3,
  keyIdRawBytes,
  pqIdentityFingerprint,
  pqKeyFingerprint,
  slhDsaContextV3,
} from "@/crypto/pq/wire-bytes"
import {
  buildV2Payload,
  classifyV2Payload,
  decodeFramePayload,
  encodeFrameToPayload,
  isQrCryptPayload,
  QR_PREFIX_V2,
  splitV2Payload,
} from "@/qr/wire-codec"
import { decodePayload } from "@/qr/decode-artifact"
import { toBase64Url } from "@/lib/base64url"
import { bytesToHex } from "@/lib/bytes"
import {
  FRAME_CHUNK_MAX_BYTES,
  MAX_FRAME_PAYLOAD_CHARS,
} from "@/lib/limits"
import { payloadFits } from "@/qr/encode"

const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"
const SUITE = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"

async function expectCodeAsync(
  fn: () => Promise<unknown>,
  code: ErrorCode,
): Promise<void> {
  try {
    await fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe(code)
    return
  }
  expect.unreachable("expected AppError " + code)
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

describe("hkdfSaltV3", () => {
  it("is UTF8(QR-CRYPT-HKDF-SALT-V3), 21 bytes, in a fresh array per call", () => {
    const salt = hkdfSaltV3()
    expect(bytesToHex(salt)).toBe("51522d43525950542d484b44462d53414c542d5633")
    expect(salt).toHaveLength(21)
    salt.fill(0)
    expect(bytesToHex(hkdfSaltV3())).toBe("51522d43525950542d484b44462d53414c542d5633")
  })
})

describe("kemTranscriptHashV3", () => {
  const mlKemPublicKey = new Uint8Array(1568).fill(0x01)
  const hqcPublicKey = new Uint8Array(7237).fill(0x02)
  const mlKemCiphertext = new Uint8Array(1568).fill(0x03)
  const hqcCiphertext = new Uint8Array(14421).fill(0x04)

  it("matches the frozen SHA-512 transcript over suite, both public keys, and both ciphertexts", async () => {
    const hash = await kemTranscriptHashV3(
      SUITE,
      mlKemPublicKey,
      hqcPublicKey,
      mlKemCiphertext,
      hqcCiphertext,
    )
    expect(hash).toHaveLength(64)
    expect(bytesToHex(hash)).toBe(
      "5e3af0cf30e061bac1801f338979c03cde3fae5e60a15b598d06c844f5dd3d8c" +
        "4336b70347fb352dc67a75d1b0e8ad695888a4dcccd679c1fed3507de308feda",
    )
  })

  it("changes when a single HQC-256 ciphertext bit flips", async () => {
    const reference = await kemTranscriptHashV3(
      SUITE,
      mlKemPublicKey,
      hqcPublicKey,
      mlKemCiphertext,
      hqcCiphertext,
    )
    const flippedCiphertext = Uint8Array.from(hqcCiphertext)
    flippedCiphertext[14_420] = flippedCiphertext[14_420]! ^ 1
    const tampered = await kemTranscriptHashV3(
      SUITE,
      mlKemPublicKey,
      hqcPublicKey,
      mlKemCiphertext,
      flippedCiphertext,
    )
    expect(bytesToHex(tampered)).not.toBe(bytesToHex(reference))
  })

  it.each([
    ["ML-KEM-1024 public key", [1567, 7237, 1568, 14421]],
    ["HQC-256 public key", [1568, 7238, 1568, 14421]],
    ["ML-KEM-1024 ciphertext", [1568, 7237, 1569, 14421]],
    ["HQC-256 ciphertext", [1568, 7237, 1568, 14420]],
  ] as const)("fails closed on a wrong-length %s", async (_label, lengths) => {
    const [mlKemPk, hqcPk, mlKemCt, hqcCt] = lengths.map(
      (length) => new Uint8Array(length),
    ) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array]
    await expectCodeAsync(
      () => kemTranscriptHashV3(SUITE, mlKemPk, hqcPk, mlKemCt, hqcCt),
      "INVALID_QR_PAYLOAD",
    )
  })
})

describe("hkdfInfoV3", () => {
  it("matches the frozen info bytes for the v3 suite", () => {
    const info = hkdfInfoV3(
      SUITE,
      KEY_ID,
      new Uint8Array(12).fill(0x55),
      new Uint8Array(64).fill(0x77),
    )
    expect(info).toHaveLength(171)
    expect(bytesToHex(info)).toBe(
      "51522d43525950542d4d4553534147452d563300" +
        "4d4c2d4b454d2d313032342b4851432d3235362b534c482d4453412d534841322d" +
        "323536662b484b44462d5348413531322b4132353647434d00" +
        "000102030405060708090a0b0c0d0e0f" +
        "555555555555555555555555" +
        "77".repeat(64) +
        "03",
    )
  })

  it("fails closed on a wrong-length IV or transcript hash", () => {
    expectCode(
      () => hkdfInfoV3(SUITE, KEY_ID, new Uint8Array(11), new Uint8Array(64)),
      "INVALID_QR_PAYLOAD",
    )
    expectCode(
      () => hkdfInfoV3(SUITE, KEY_ID, new Uint8Array(12), new Uint8Array(32)),
      "INVALID_QR_PAYLOAD",
    )
  })

  it("accepts only a 22-character base64url keyId encoding 16 raw bytes", () => {
    expect(bytesToHex(keyIdRawBytes(KEY_ID))).toBe("000102030405060708090a0b0c0d0e0f")
    expectCode(() => keyIdRawBytes("AAAA"), "INVALID_QR_PAYLOAD")
    expectCode(() => keyIdRawBytes("AAECAwQFBgcICQoLDA0OD+"), "INVALID_QR_PAYLOAD")
  })
})

describe("slhDsaContextV3", () => {
  it("binds SHA-256 of the recipient composite KEM public key in 52B", async () => {
    const context = await slhDsaContextV3(new Uint8Array(8_805).fill(0x0a))
    // UTF8("QR-CRYPT-MESSAGE-V3") || 0x00 || SHA-256(0x0a × 8805)
    expect(bytesToHex(context)).toBe(
      "51522d43525950542d4d4553534147452d5633" +
        "00" +
        "49013fcf4bf4cddedc3f2b90bbf6a64f3fde29918e2d3ce8b4420c889a0dba5c",
    )
    expect(context.byteLength).toBe(52)
  })

  it("differs for a different recipient key", async () => {
    const other = new Uint8Array(8_805).fill(0x0a)
    other[8_804] = 0x0b
    expect(await slhDsaContextV3(other)).not.toEqual(
      await slhDsaContextV3(new Uint8Array(8_805).fill(0x0a)),
    )
  })

  it.each([0, 1_568, 8_804, 8_806])(
    "rejects a %i-byte recipient key with RangeError",
    async (length) => {
      await expect(slhDsaContextV3(new Uint8Array(length))).rejects.toThrow(RangeError)
    },
  )
})

describe("buildVaultAadV3", () => {
  const VAULT_AAD_GOLDEN_HEX = {
    "ml-kem-seed":
      "a764726f6c656b6d6c2d6b656d2d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d6b4d4c2d4b454d2d313032346a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111",
    "hqc-seed":
      "a764726f6c65686871632d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d674851432d3235366a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111",
    "slh-dsa-seed":
      "a764726f6c656c736c682d6473612d7365656464747970657271722d63727970742d7661756c742d616164656b657949647641414543417751464267634943516f4c4441304f44776776657273696f6e0369616c676f726974686d71534c482d4453412d534841322d323536666a6964656e7469747949647641414543417751464267634943516f4c4441304f44776f7075626c69634b657953686132353658201111111111111111111111111111111111111111111111111111111111111111",
  } as const
  const ROLE_ALGORITHMS = [
    ["ml-kem-seed", "ML-KEM-1024"],
    ["hqc-seed", "HQC-256"],
    ["slh-dsa-seed", "SLH-DSA-SHA2-256f"],
  ] as const satisfies readonly (readonly [VaultSecretRole, VaultComponentAlgorithm])[]

  it.each(ROLE_ALGORITHMS)("matches the frozen %s AAD bytes", (role, algorithm) => {
    const aad = buildVaultAadV3({
      identityId: KEY_ID,
      role,
      algorithm,
      keyId: KEY_ID,
      publicKeySha256: new Uint8Array(32).fill(0x11),
    })
    expect(bytesToHex(aad)).toBe(VAULT_AAD_GOLDEN_HEX[role])
  })

  it("fails closed on every role/algorithm mismatch to detect seed substitution", () => {
    for (const [roleIndex, [role]] of ROLE_ALGORITHMS.entries()) {
      for (const [algorithmIndex, [, algorithm]] of ROLE_ALGORITHMS.entries()) {
        if (roleIndex === algorithmIndex) continue
        expectCode(
          () =>
            buildVaultAadV3({
              identityId: KEY_ID,
              role,
              algorithm,
              keyId: KEY_ID,
              publicKeySha256: new Uint8Array(32),
            }),
          "ENCRYPTION_FAILED",
        )
      }
    }
    for (const [role, algorithm] of [
      ["ml-dsa-seed", "ML-DSA-87"],
      ["ml-kem-seed", "ML-KEM-1024+HQC-256"],
    ] as const) {
      expectCode(
        () =>
          buildVaultAadV3({
            identityId: KEY_ID,
            role: role as VaultSecretRole,
            algorithm: algorithm as VaultComponentAlgorithm,
            keyId: KEY_ID,
            publicKeySha256: new Uint8Array(32),
          }),
        "ENCRYPTION_FAILED",
      )
    }
  })

  it("fails closed on malformed identifiers or digest length", () => {
    for (const fields of [
      { identityId: "short", keyId: KEY_ID, publicKeySha256: new Uint8Array(32) },
      { identityId: KEY_ID, keyId: "short", publicKeySha256: new Uint8Array(32) },
      { identityId: KEY_ID, keyId: KEY_ID, publicKeySha256: new Uint8Array(31) },
    ]) {
      expectCode(
        () => buildVaultAadV3({ ...fields, role: "hqc-seed", algorithm: "HQC-256" }),
        "ENCRYPTION_FAILED",
      )
    }
  })
})

describe("pq fingerprints", () => {
  it("matches the domain-separated frozen fingerprint for the composite KEM key", async () => {
    expect(
      await pqKeyFingerprint(
        "kem",
        "ML-KEM-1024+HQC-256",
        new Uint8Array(8805).fill(0x0a),
      ),
    ).toBe("dc112aa7e61bca513833f1b9b1f3402094f042b2f75c8c2ed4b428cc119bc184")
  })

  it("matches the domain-separated frozen fingerprint for the signing key", async () => {
    expect(
      await pqKeyFingerprint(
        "signing",
        "SLH-DSA-SHA2-256f",
        new Uint8Array(64).fill(0x0b),
      ),
    ).toBe("effb6017aab3ae1650bd4bed65bb2614c6a757929e1bf65b177fb6f38e923a1c")
  })

  it("fingerprints the identity tuple without name and is independent of name", async () => {
    const bundle: PublicIdentityBundleV3 = {
      version: 3,
      type: "pq-public-identity-v3",
      identityId: KEY_ID,
      name: "テスト",
      kem: {
        algorithm: "ML-KEM-1024+HQC-256",
        keyId: KEY_ID,
        publicKey: new Uint8Array(8805).fill(0x0a),
      },
      signing: {
        algorithm: "SLH-DSA-SHA2-256f",
        keyId: KEY_ID,
        publicKey: new Uint8Array(64).fill(0x0b),
      },
      createdAt: 1_700_000_000_000,
    }
    const expected = "2bc6fdf74ecb38752c04206e2c407543318b768e6f62f92d3b7d6a98ec653b4d"
    expect(await pqIdentityFingerprint(bundle)).toBe(expected)
    const renamed = { ...bundle, name: "別名" }
    expect(await pqIdentityFingerprint(renamed)).toBe(expected)
    const anonymous = { ...bundle }
    delete anonymous.name
    expect(await pqIdentityFingerprint(anonymous)).toBe(expected)
  })
})

describe("wire-codec frame codec", () => {
  it("round-trips OCF2 frames and fits them within EC-Q", () => {
    const frame = {
      version: 2 as const,
      type: "qr-frame" as const,
      transferId: new Uint8Array(16).fill(0x01),
      artifactType: "pq-message-v3" as const,
      frameIndex: 1,
      frameCount: 2,
      totalByteLength: FRAME_CHUNK_MAX_BYTES * 2,
      chunk: new Uint8Array(FRAME_CHUNK_MAX_BYTES).fill(0x03),
    }
    const payload = encodeFrameToPayload(frame)
    expect(payload.startsWith(QR_PREFIX_V2.frame)).toBe(true)
    expect(payload.length).toBeLessThanOrEqual(MAX_FRAME_PAYLOAD_CHARS)
    expect(payloadFits(payload, "Q")).toBe(true)
    expect(decodeFramePayload(payload)).toEqual(frame)
  })

  it("classifies only active prefixes and returns null for retired ones", () => {
    expect(classifyV2Payload("OCF2:xxxx")?.kind).toBe("frame")
    expect(classifyV2Payload("OCM3:xxxx")?.kind).toBe("pq-message-v3")
    expect(classifyV2Payload("OCI3:xxxx")?.kind).toBe("pq-public-identity-v3")
    expect(classifyV2Payload("OCA2:xxxx")?.kind).toBe("sym-message")
    expect(classifyV2Payload("OCK2:xxxx")?.kind).toBe("symmetric-key")
    for (const retired of ["OCM2:xxxx", "OCI2:xxxx", "OCM1:xxxx", "plain"]) {
      expect(classifyV2Payload(retired)).toBeNull()
    }
  })

  it.each(["OCM2:AAAA", "OCI2:AAAA"])(
    "rejects the retired v2 PQ prefix %s as INVALID_QR_PREFIX",
    (payload) => {
      expectCode(() => splitV2Payload(payload), "INVALID_QR_PREFIX")
      expectCode(() => decodePayload(payload), "INVALID_QR_PREFIX")
      expect(isQrCryptPayload(payload)).toBe(false)
    },
  )

  it("rejects removed OCB2 as an unrecognized prefix", () => {
    for (const payload of ["OCB2:AAAA", "OCB2:"]) {
      expectCode(() => splitV2Payload(payload), "INVALID_QR_PREFIX")
      expectCode(() => decodePayload(payload), "INVALID_QR_PREFIX")
      expect(classifyV2Payload(payload)).toBeNull()
      expect(isQrCryptPayload(payload)).toBe(false)
    }
  })

  it.each(["encrypted-seed-backup", "unknown-artifact", "frame", "pq-message"])(
    "rejects runtime invalid bare-artifact kind %s",
    (kind) => {
      expectCode(
        () => buildV2Payload(kind as ArtifactType, Uint8Array.of(1)),
        "INVALID_QR_PAYLOAD",
      )
    },
  )

  it.each([
    "encrypted-seed-backup",
    "unknown-artifact",
    "pq-message",
    "pq-public-identity",
  ])("rejects raw OCF2 with unknown or retired artifact type %s", (artifactType) => {
    const bytes = encodeCanonicalCbor({
      version: 2,
      type: "qr-frame",
      transferId: new Uint8Array(16).fill(1),
      artifactType,
      frameIndex: 0,
      frameCount: 1,
      totalByteLength: 1,
      chunk: Uint8Array.of(1),
    })
    const payload = `OCF2:${toBase64Url(bytes)}`
    expectCode(() => decodeFramePayload(payload), "INVALID_QR_PAYLOAD")
    expectCode(() => decodePayload(payload), "INVALID_QR_PAYLOAD")
  })

  it("rejects non-frame input passed to decodeFramePayload", () => {
    expectCode(() => decodeFramePayload("OCM2:AAAA"), "INVALID_QR_PREFIX")
    expectCode(() => decodeFramePayload("OCF2:"), "INVALID_QR_PAYLOAD")
    expectCode(() => decodeFramePayload("OCF2:!!!"), "INVALID_QR_PAYLOAD")
  })
})
