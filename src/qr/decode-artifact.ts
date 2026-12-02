// Decode canonical payload strings (v3 PQ, v2 symmetric, OCF2 frames) and hash
// complete payload text.
import type {
  PqMessageEnvelopeV3,
  PublicIdentityBundleV3,
  QrFrameV2,
  SymMessageEnvelopeV2,
  SymmetricKeyEnvelopeV2,
} from "@/schemas/domain"
import { AppError, toAppError } from "@/crypto/errors"
import {
  decodePqEnvelopeV3,
  decodePublicIdentityBundleV3,
  decodeSymMessageEnvelopeV2,
  decodeSymmetricKeyEnvelopeV2,
} from "@/crypto/pq/canonical-cbor"
import {
  validatePqEnvelopeV3,
  validatePublicIdentityBundleV3,
  validateQrFrameV2,
  validateSymMessageEnvelopeV2,
  validateSymmetricKeyEnvelopeV2,
} from "@/crypto/pq/validation"
import { sha256Hex, utf8ToBytes } from "@/lib/bytes"
import { classifyV2Payload, decodeFramePayload, splitV2Payload } from "@/qr/wire-codec"

type DecodedPayload =
  | { kind: "pq-message-v3"; envelope: PqMessageEnvelopeV3 }
  | { kind: "sym-message"; envelope: SymMessageEnvelopeV2 }
  | { kind: "symmetric-key"; envelope: SymmetricKeyEnvelopeV2 }
  | { kind: "pq-public-identity-v3"; envelope: PublicIdentityBundleV3 }
  | { kind: "frame"; envelope: QrFrameV2 }

function decodeV2Payload(text: string): DecodedPayload {
  const classified = classifyV2Payload(text)
  if (classified === null) throw new AppError("INVALID_QR_PREFIX")
  if (classified.kind === "frame") {
    const frame = validateQrFrameV2(decodeFramePayload(text))
    return { kind: "frame", envelope: frame }
  }

  const artifact = splitV2Payload(text)
  switch (artifact.kind) {
    case "pq-message-v3":
      return {
        kind: artifact.kind,
        envelope: validatePqEnvelopeV3(decodePqEnvelopeV3(artifact.bytes)),
      }
    case "sym-message":
      return {
        kind: artifact.kind,
        envelope: validateSymMessageEnvelopeV2(
          decodeSymMessageEnvelopeV2(artifact.bytes),
        ),
      }
    case "symmetric-key":
      return {
        kind: artifact.kind,
        envelope: validateSymmetricKeyEnvelopeV2(
          decodeSymmetricKeyEnvelopeV2(artifact.bytes),
        ),
      }
    case "pq-public-identity-v3":
      return {
        kind: artifact.kind,
        envelope: validatePublicIdentityBundleV3(
          decodePublicIdentityBundleV3(artifact.bytes),
        ),
      }
  }
}

export const decodePayload = decodeV2Payload

export async function payloadSha256Hex(payload: string): Promise<string> {
  try {
    return await sha256Hex(utf8ToBytes(payload))
  } catch (error) {
    throw toAppError(error, "INVALID_QR_PAYLOAD")
  }
}
