import { vi } from "vitest"
import * as fakes from "../fakes/qr-codec"

vi.mock("@/crypto/pq/canonical-cbor", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/crypto/pq/canonical-cbor")>()
  fakes.encodeSymmetricKeyEnvelopeV2.mockImplementation(
    original.encodeSymmetricKeyEnvelopeV2,
  )
  fakes.decodeSymmetricKeyEnvelopeV2.mockImplementation(
    original.decodeSymmetricKeyEnvelopeV2,
  )
  return {
    ...original,
    encodePqEnvelopeV3: fakes.encodePqEnvelopeV3,
    decodePqEnvelopeV3: fakes.decodePqEnvelopeV3,
    encodeSymMessageEnvelopeV2: fakes.encodeSymMessageEnvelopeV2,
    decodeSymMessageEnvelopeV2: fakes.decodeSymMessageEnvelopeV2,
    encodeSymmetricKeyEnvelopeV2: fakes.encodeSymmetricKeyEnvelopeV2,
    decodeSymmetricKeyEnvelopeV2: fakes.decodeSymmetricKeyEnvelopeV2,
    encodePublicIdentityBundleV3: fakes.encodePublicIdentityBundleV3,
    decodePublicIdentityBundleV3: fakes.decodePublicIdentityBundleV3,
  }
})
vi.mock("@/qr/decode-artifact", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/qr/decode-artifact")>()),
  decodePayload: fakes.decodePayload,
  payloadSha256Hex: fakes.payloadSha256Hex,
}))
vi.mock("@/qr/encode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/qr/encode")>()),
  renderQrDataUrl: fakes.renderQrDataUrl,
  renderQrSvgString: fakes.renderQrSvgString,
}))
vi.mock("@/qr/multipart/split", () => ({
  splitIntoFrames: fakes.splitIntoFrames,
}))
vi.mock("@/qr/multipart/assemble", () => ({
  TransferAssembler: fakes.FakeTransferAssembler,
}))
