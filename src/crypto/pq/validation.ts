// Validation for v3 PQ and v2 symmetric/frame structures. Symmetric envelopes use
// canonical-cbor's guards directly; PQ and frame schemas add configured limits and
// cross-field checks.
// Reference the size tables in profiles.ts and limits.ts; do not redefine them.
import type {
  PqMessageEnvelopeV3,
  PublicIdentityBundleV3,
  QrFrameV2,
  SymMessageEnvelopeV2,
  SymmetricKeyEnvelopeV2,
} from "@/schemas/domain"
import {
  ARTIFACT_TYPES,
  PQ_KEM_ALGORITHMS,
  PQ_SIGNATURE_ALGORITHMS,
  WIRE_SUITES,
} from "@/schemas/domain"
import { z } from "zod"
import { AppError } from "@/crypto/errors"
import {
  guardPqEnvelopeV3,
  guardPublicIdentityBundleV3,
  guardQrFrameV2,
  guardSymMessageEnvelopeV2,
  guardSymmetricKeyEnvelopeV2,
} from "@/crypto/pq/canonical-cbor"
import {
  KEM_SIZES,
  maxEnvelopeCiphertextBytes,
  SIGNATURE_SIZES,
} from "@/crypto/pq/profiles"
import { suiteComponents } from "@/crypto/pq/suites"
import {
  FRAME_CHUNK_MAX_BYTES,
  IV_BYTES,
  KEY_ID_PATTERN,
  MAX_ARTIFACT_BYTES_ABSOLUTE,
  PROTOCOL_MAX_FRAMES,
} from "@/lib/limits"

const bytes = (length?: number) =>
  z
    .instanceof(Uint8Array)
    .refine((value) => length === undefined || value.byteLength === length)

const keyId = z.string().regex(KEY_ID_PATTERN)
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

const pqEnvelopeV3Schema = z
  .object({
    version: z.literal(3),
    type: z.literal("pq-message-v3"),
    suite: z.enum(WIRE_SUITES),
    recipientKemKeyId: keyId,
    kemCiphertext: bytes(),
    iv: bytes(IV_BYTES),
    ciphertext: bytes().refine((value) => value.byteLength >= 16),
  })
  .strict()
  .superRefine((envelope, context) => {
    const components = suiteComponents(envelope.suite)
    if (envelope.kemCiphertext.byteLength !== KEM_SIZES[components.kem].ciphertextBytes) {
      context.addIssue({
        code: "custom",
        path: ["kemCiphertext"],
        message: "invalid KEM ciphertext length",
      })
    }
    if (
      envelope.ciphertext.byteLength > maxEnvelopeCiphertextBytes(envelope.suite)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ciphertext"],
        message: "ciphertext exceeds the configured plaintext bound",
      })
    }
  })

const publicIdentityBundleV3Schema = z
  .object({
    version: z.literal(3),
    type: z.literal("pq-public-identity-v3"),
    identityId: keyId,
    name: z.string().min(1).max(100).optional(),
    kem: z
      .object({
        algorithm: z.enum(PQ_KEM_ALGORITHMS),
        keyId,
        publicKey: bytes(),
      })
      .strict(),
    signing: z
      .object({
        algorithm: z.enum(PQ_SIGNATURE_ALGORITHMS),
        keyId,
        publicKey: bytes(),
      })
      .strict(),
    createdAt: timestamp,
  })
  .strict()
  .superRefine((bundle, context) => {
    if (
      bundle.kem.publicKey.byteLength !== KEM_SIZES[bundle.kem.algorithm].publicKeyBytes
    ) {
      context.addIssue({
        code: "custom",
        path: ["kem", "publicKey"],
        message: "invalid KEM public key length",
      })
    }
    if (
      bundle.signing.publicKey.byteLength !==
      SIGNATURE_SIZES[bundle.signing.algorithm].publicKeyBytes
    ) {
      context.addIssue({
        code: "custom",
        path: ["signing", "publicKey"],
        message: "invalid signing public key length",
      })
    }
  })

const qrFrameV2Schema = z
  .object({
    version: z.literal(2),
    type: z.literal("qr-frame"),
    transferId: bytes(16),
    artifactType: z.enum(ARTIFACT_TYPES),
    frameIndex: z.number().int().nonnegative(),
    frameCount: z.number().int().min(1).max(PROTOCOL_MAX_FRAMES),
    totalByteLength: z.number().int().min(1).max(MAX_ARTIFACT_BYTES_ABSOLUTE),
    chunk: bytes().refine(
      (value) => value.byteLength >= 1 && value.byteLength <= FRAME_CHUNK_MAX_BYTES,
    ),
  })
  .strict()
  .superRefine((frame, context) => {
    if (frame.frameIndex >= frame.frameCount) {
      context.addIssue({
        code: "custom",
        path: ["frameIndex"],
        message: "frameIndex must be less than frameCount",
      })
    }
    if (
      frame.chunk.byteLength > frame.totalByteLength ||
      frame.totalByteLength > frame.frameCount * FRAME_CHUNK_MAX_BYTES ||
      (frame.frameCount === 1 && frame.chunk.byteLength !== frame.totalByteLength)
    ) {
      context.addIssue({
        code: "custom",
        path: ["totalByteLength"],
        message: "frame lengths are inconsistent",
      })
    }
  })

function parseOrInvalid<T>(schema: z.ZodType, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new AppError("INVALID_QR_PAYLOAD")
  return result.data as T
}

export function validatePqEnvelopeV3(value: unknown): PqMessageEnvelopeV3 {
  try {
    return parseOrInvalid<PqMessageEnvelopeV3>(
      pqEnvelopeV3Schema,
      guardPqEnvelopeV3(value),
    )
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}

export function validateSymMessageEnvelopeV2(
  value: unknown,
): SymMessageEnvelopeV2 {
  try {
    return guardSymMessageEnvelopeV2(value)
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}

export function validateSymmetricKeyEnvelopeV2(
  value: unknown,
): SymmetricKeyEnvelopeV2 {
  try {
    return guardSymmetricKeyEnvelopeV2(value)
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}

export function validatePublicIdentityBundleV3(value: unknown): PublicIdentityBundleV3 {
  try {
    return parseOrInvalid<PublicIdentityBundleV3>(
      publicIdentityBundleV3Schema,
      guardPublicIdentityBundleV3(value),
    )
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}

export function validateQrFrameV2(value: unknown): QrFrameV2 {
  try {
    return parseOrInvalid<QrFrameV2>(qrFrameV2Schema, guardQrFrameV2(value))
  } catch {
    throw new AppError("INVALID_QR_PAYLOAD")
  }
}
