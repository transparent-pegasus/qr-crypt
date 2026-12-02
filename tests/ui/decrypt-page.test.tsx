import "./helpers/module-mocks/feature-detection"
import "./helpers/module-mocks/pwa"
import "./helpers/module-mocks/preferences"
import "./helpers/module-mocks/crypto-runtime"
import "./helpers/module-mocks/symmetric-crypto"
import "./helpers/module-mocks/pq-crypto"
import "./helpers/module-mocks/qr-codec"
import "./helpers/module-mocks/qr-scanner"
import "./helpers/module-mocks/key-records"
import "./helpers/module-mocks/pq-records"
import "./helpers/module-mocks/browser-effects"
import "./helpers/module-mocks/receipts"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AppError, messageFor } from "@/crypto/errors"
import { decodePqEnvelopeV3, encodeCanonicalCbor } from "@/crypto/pq/canonical-cbor"
import { formatDateTime } from "@/features/presentation"
import { toBase64Url } from "@/lib/base64url"
import { translate } from "@/i18n/messages"
import { buildV2Payload } from "@/qr/wire-codec"
import { decodePayload } from "@/qr/decode-artifact"
import type {
  PqMessageEnvelopeV3,
  PqPublicBundleRecord,
  StoredKeyRecord,
  SymMessageEnvelopeV2,
} from "@/schemas/domain"
import { env } from "@/schemas/env-schema"
import { deferred } from "../helpers/deferred"
import {
  openSymMessage,
  sealSymMessage,
} from "./helpers/fakes/symmetric-crypto"
import {
  decryptPqMessage,
  encryptPq,
  fakePqCreatedAt,
  fakePqDecrypt,
  fakePqMessageId,
} from "./helpers/fakes/pq-crypto"
import {
  deferNextMultipartAdd,
  decodeSymMessageEnvelopeV2,
  encodeSymMessageEnvelopeV2,
  multipartPayload,
  payloadSha256Hex,
  setNextMultipartArtifactBytes,
} from "./helpers/fakes/qr-codec"
import {
  emitScannedPayload,
  startQrScan,
} from "./helpers/fakes/qr-scanner"
import {
  fakeKeys,
  markKeyUsed,
} from "./helpers/fakes/key-records"
import {
  fakeBundles,
  fakeIdentities,
  findBundleBySigningKeyId,
  findIdentityByKemKeyId,
  markIdentityUsed,
} from "./helpers/fakes/pq-records"
import { recordReceipt } from "./helpers/fakes/receipts"
import { renderApp, resetUi } from "./helpers/render-app"

const defaultQrMaxFrames = env.qrMaxFrames
const defaultAutoClearSeconds = env.autoClearSeconds

function setVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  })
}

// A zero delay makes useAutoClear clear inside the visibilitychange handler, so the
// background clear lands mid-decrypt without fake timers - which this suite's
// userEvent.setup() calls cannot survive.
function clearInBackground(): void {
  env.autoClearSeconds = 0
  act(() => {
    setVisibility("hidden")
    document.dispatchEvent(new Event("visibilitychange"))
  })
}
const fakePqMessageIdHex = Array.from(fakePqMessageId, (byte) =>
  byte.toString(16).padStart(2, "0"),
).join("")
let clearRealReceipts: (() => void) | undefined

function addSymmetricKey(
  idCharacter: string,
  name: string,
  overrides: Partial<StoredKeyRecord> = {},
): StoredKeyRecord {
  const record = {
    ...fakeKeys[0]!,
    id: idCharacter.repeat(22),
    name,
    createdAt: 1_723_000_000_000,
    useCount: 0,
    status: "active",
    ...overrides,
  } satisfies StoredKeyRecord
  fakeKeys.unshift(record)
  return record
}

async function prepareSymPayload(record: StoredKeyRecord): Promise<{
  artifactBytes: Uint8Array
  envelope: SymMessageEnvelopeV2
  payload: string
}> {
  const envelope = await sealSymMessage({
    record,
    plaintext: new TextEncoder().encode("sym-v2 sealed plaintext"),
    now: record.createdAt + 1,
  })
  const artifactBytes = encodeSymMessageEnvelopeV2(envelope)
  return {
    artifactBytes,
    envelope,
    payload: buildV2Payload("sym-message", artifactBytes),
  }
}

async function preparePqPayload(): Promise<PqMessageEnvelopeV3> {
  const identity = fakeIdentities[0]!
  const storedBundle = fakeBundles[0]!
  const envelope = await encryptPq({
    recipient: {
      ...storedBundle,
      kem: {
        ...storedBundle.kem,
        keyId: identity.kem.keyId,
      },
    },
    plaintext: Uint8Array.of(1),
    sign: { identity },
    now: fakePqCreatedAt,
  })
  fakePqDecrypt.kind = "signed-valid"
  return envelope
}

async function withRealPqParser(run: () => Promise<void>): Promise<void> {
  const [parser, cbor] = await Promise.all([
    vi.importActual<typeof import("@/qr/decode-artifact")>("@/qr/decode-artifact"),
    vi.importActual<typeof import("@/crypto/pq/canonical-cbor")>(
      "@/crypto/pq/canonical-cbor",
    ),
  ])
  // The shared UI fixtures replace both layers, so restoring only decodePayload
  // would still accept whatever envelope the fake CBOR decoder returned.
  await vi.mocked(decodePqEnvelopeV3).withImplementation(
    cbor.decodePqEnvelopeV3,
    async () => {
      await vi.mocked(decodePayload).withImplementation(parser.decodePayload, run)
    },
  )
}

describe("decrypt page v2", () => {
  beforeEach(resetUi)
  afterEach(() => {
    clearRealReceipts?.()
    clearRealReceipts = undefined
    env.qrMaxFrames = defaultQrMaxFrames
    env.autoClearSeconds = defaultAutoClearSeconds
    setVisibility("visible")
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    resetUi()
  })

  it.each([
    { suite: "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM", kemBytes: 1_568 },
    { suite: "ML-KEM-1024+HKDF-SHA256+A256GCM", kemBytes: 1_568 },
    { suite: "ML-KEM-768+HKDF-SHA256+A256GCM", kemBytes: 1_088 },
    { suite: "ML-KEM-768+ML-DSA-65+HKDF-SHA256+A256GCM", kemBytes: 1_088 },
  ])(
    "shows removed suite $suite as invalid input through the real parser",
    async ({ suite, kemBytes }) => {
      const bytes = encodeCanonicalCbor({
        version: 3,
        type: "pq-message-v3",
        suite,
        recipientKemKeyId: fakeIdentities[0]!.kem.keyId,
        kemCiphertext: new Uint8Array(kemBytes),
        iv: new Uint8Array(12),
        ciphertext: new Uint8Array(16),
      })
      await withRealPqParser(async () => {
        await renderApp("/decrypt")
        fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
          target: { value: buildV2Payload("pq-message-v3", bytes) },
        })

        expect(
          await screen.findByRole("alert", {
            name: translate("en", "decrypt.invalidTitle"),
          }),
        ).toBeInTheDocument()
        expect(screen.getAllByRole("alert")).toHaveLength(1)
        expect(screen.getByRole("button", { name: "Decrypt" })).toBeDisabled()
        expect(screen.queryByText(suite)).not.toBeInTheDocument()
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        expect(decryptPqMessage).not.toHaveBeenCalled()
      })
    },
  )

  it("shows a retired OCM2 payload as invalid input through the real parser", async () => {
    const bytes = encodeCanonicalCbor({
      version: 2,
      type: "pq-message",
      suite: "ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM",
      recipientKemKeyId: fakeIdentities[0]!.kem.keyId,
      kemCiphertext: new Uint8Array(1_568),
      iv: new Uint8Array(12),
      ciphertext: new Uint8Array(16),
    })
    await withRealPqParser(async () => {
      await renderApp("/decrypt")
      fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
        target: { value: `OCM2:${toBase64Url(bytes)}` },
      })

      expect(
        await screen.findByRole("alert", {
          name: translate("en", "decrypt.invalidTitle"),
        }),
      ).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Decrypt" })).toBeDisabled()
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      expect(decryptPqMessage).not.toHaveBeenCalled()
    })
  })

  it("shows the active suite and recipient with an enabled Decrypt control for real accepted input", async () => {
    const suite = "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM"
    const recipientKemKeyId = fakeIdentities[0]!.kem.keyId
    const bytes = encodeCanonicalCbor({
      version: 3,
      type: "pq-message-v3",
      suite,
      recipientKemKeyId,
      kemCiphertext: new Uint8Array(15_989),
      iv: new Uint8Array(12),
      ciphertext: new Uint8Array(16),
    })
    await withRealPqParser(async () => {
      await renderApp("/decrypt")
      fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
        target: { value: buildV2Payload("pq-message-v3", bytes) },
      })

      expect(await screen.findByText(suite)).toBeInTheDocument()
      expect(screen.getByText(recipientKemKeyId)).toBeInTheDocument()
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Decrypt" })).toBeEnabled(),
      )
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    })
  })

  it("decrypts a pasted OCA2 payload with its stored key and gates the repeated payload as a replay", async () => {
    const user = userEvent.setup()
    const key = addSymmetricKey("A", "sym-v2 active key")
    const { envelope, payload } = await prepareSymPayload(key)
    const actualReceiptCache =
      await vi.importActual<typeof import("@/features/receipt-cache")>(
        "@/features/receipt-cache",
      )
    actualReceiptCache.clearReceipts()
    clearRealReceipts = actualReceiptCache.clearReceipts
    recordReceipt.mockImplementation(actualReceiptCache.recordReceipt)

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    let dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect(openSymMessage).toHaveBeenCalledWith({ record: key, envelope })
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument(),
    )

    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })

    expect(
      within(dialog).getByRole("alert", {
        name: translate("en", "decrypt.result.replay.title"),
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText("sym-v2復号済み平文"),
    ).not.toBeInTheDocument()
    expect(openSymMessage).toHaveBeenCalledTimes(2)
    expect(recordReceipt).toHaveBeenCalledTimes(2)
  })

  it("decrypts a sym-message sealed before rotation with the rotated generation", async () => {
    const user = userEvent.setup()
    const previous = addSymmetricKey("P", "sym-v2 previous key")
    const { envelope, payload } = await prepareSymPayload(previous)
    previous.status = "rotated"
    previous.rotatedAt = 1_724_000_000_000
    addSymmetricKey("H", "sym-v2 active head", {
      createdAt: previous.rotatedAt,
      rotatedFromId: previous.id,
    })

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect(openSymMessage).toHaveBeenCalledWith({
      record: expect.objectContaining({
        id: previous.id,
        status: "rotated",
      }),
      envelope,
    })
    expect(markKeyUsed).toHaveBeenCalledWith(previous.id, expect.any(Number))
  })

  it("decrypts with a rotated generation, using the re-resolved record", async () => {
    // Rotated records stay decryptable by design. Renaming it elsewhere after
    // the list snapshot is what proves the page re-resolved instead of using
    // its own cached object — openSymMessage is mocked, so plaintext alone
    // would pass on the unfixed code too.
    const user = userEvent.setup()
    const key = addSymmetricKey("R", "sym-v2 to rotate")
    const { envelope, payload } = await prepareSymPayload(key)
    key.status = "rotated"
    key.rotatedAt = Date.now()

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())

    const rotated = { ...key, name: "renamed-elsewhere" }
    const index = fakeKeys.findIndex((record) => record.id === key.id)
    fakeKeys[index] = rotated

    await user.click(decryptButton)

    expect(await screen.findByText("sym-v2復号済み平文")).toBeVisible()
    expect(openSymMessage).toHaveBeenCalledWith(
      expect.objectContaining({ record: rotated, envelope }),
    )
  })

  it("refuses to decrypt with a key another tab deleted", async () => {
    const user = userEvent.setup()
    const key = addSymmetricKey("D", "sym-v2 doomed key")
    const { payload } = await prepareSymPayload(key)

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())

    // Deletion after the snapshot match and before the action — deleting
    // earlier would return at the list match without reaching re-resolution.
    fakeKeys.length = 0

    await user.click(decryptButton)
    expect(
      await screen.findByText(messageFor("KEY_NOT_FOUND", "en")),
    ).toBeVisible()
    expect(openSymMessage).not.toHaveBeenCalled()
  })

  it("warns above unchanged symmetric plaintext containing a zero-width space", async () => {
    const user = userEvent.setup()
    const plaintext = "visible\u200Binvisible"
    const expectedBytes = new TextEncoder().encode(plaintext)
    openSymMessage.mockResolvedValueOnce(expectedBytes.slice())

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCA2:sym-key-00000001" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    const alert = within(dialog).getByRole("alert")
    const plaintextParagraph =
      dialog.querySelector<HTMLParagraphElement>("p.select-text")

    expect(alert).toHaveClass("text-destructive")
    expect(alert).toHaveTextContent(/\b1\b/u)
    expect(plaintextParagraph).not.toBeNull()
    expect(
      alert.compareDocumentPosition(plaintextParagraph!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(
      new TextEncoder().encode(plaintextParagraph!.textContent ?? ""),
    ).toEqual(expectedBytes)
  })

  it("canonicalizes bare and multipart sym-message receipts to the same OCA2 hash and decrypts both", async () => {
    const user = userEvent.setup()
    const key = addSymmetricKey("M", "sym-v2 multipart key")
    const { artifactBytes, payload } = await prepareSymPayload(key)

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    let dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument(),
    )

    setNextMultipartArtifactBytes(artifactBytes)
    await user.click(
      screen.getByRole("button", { name: "Scan a ciphertext QR code" }),
    )
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())
    await act(async () =>
      emitScannedPayload(
        multipartPayload("sym-message-transfer", 0, 1, "sym-message"),
      ),
    )

    dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect(decodeSymMessageEnvelopeV2).toHaveBeenCalledWith(artifactBytes)
    expect(openSymMessage).toHaveBeenCalledTimes(2)
    expect(recordReceipt).toHaveBeenCalledTimes(2)

    const [barePayloadForHash, multipartPayloadForHash] =
      payloadSha256Hex.mock.calls.map(([canonicalPayload]) => canonicalPayload)
    expect(barePayloadForHash).toMatch(/^OCA2:/)
    expect(multipartPayloadForHash).toBe(barePayloadForHash)
    expect(recordReceipt.mock.calls[1]![0].envelopeHash).toBe(
      recordReceipt.mock.calls[0]![0].envelopeHash,
    )
    expect(recordReceipt.mock.calls.map(([subject]) => subject)).toEqual([
      expect.objectContaining({ recipientKeyId: key.id }),
      expect.objectContaining({ recipientKeyId: key.id }),
    ])
  })

  it("does not persist during scan decryption success", async () => {
    const user = userEvent.setup()
    const key = addSymmetricKey("N", "non-persistent scan key")
    const { artifactBytes } = await prepareSymPayload(key)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    expect(startQrScan).not.toHaveBeenCalled()
    setNextMultipartArtifactBytes(artifactBytes)
    await user.click(screen.getByRole("button", { name: "Scan a ciphertext QR code" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())
    await act(async () =>
      emitScannedPayload(
        multipartPayload("non-persistent-sym", 0, 1, "sym-message"),
      ),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Scan a ciphertext QR code" }),
      ).not.toBeInTheDocument(),
    )
    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect(
      within(dialog).getByText(/held only in memory and is not stored/),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText(/Saved key QR|Save key QR/),
    ).not.toBeInTheDocument()
  })

  it("gates already-received plaintext behind a labelled replay alert", async () => {
    const user = userEvent.setup()
    const firstSeenAt = 1_724_000_000_000
    recordReceipt.mockReturnValueOnce({
      kind: "already-received",
      firstSeenAt,
    })
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCA2:sym-key-00000001" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    const replayTitle = translate("en", "decrypt.result.replay.title")
    const replayAlert = within(dialog).getByRole("alert", {
      name: replayTitle,
    })
    expect(replayAlert).toHaveTextContent(
      translate("en", "decrypt.result.replay.body", {
        time: formatDateTime(firstSeenAt, "en"),
      }),
    )
    expect(
      within(dialog).queryByText("sym-v2復号済み平文"),
    ).not.toBeInTheDocument()

    await user.click(
      within(dialog).getByRole("button", {
        name: translate("en", "decrypt.result.replay.reveal"),
      }),
    )
    expect(within(dialog).getByText("sym-v2復号済み平文")).toBeInTheDocument()
  })

  it("refuses a reused message id from a signed PQ payload without opening a result dialog", async () => {
    const user = userEvent.setup()
    await preparePqPayload()
    recordReceipt.mockReturnValueOnce({
      kind: "message-id-reused",
      firstSeenAt: 1_724_000_000_000,
    })
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:signed-reused-id" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    await waitFor(() => expect(recordReceipt).toHaveBeenCalledOnce())
    expect(decryptPqMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        envelope: expect.objectContaining({
          suite: "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
        }),
      }),
    )
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument()
    })
    const reusedMessage = messageFor(
      "MESSAGE_ID_REUSED" as Parameters<typeof messageFor>[0],
      "en",
    )
    expect(await screen.findByText(reusedMessage)).toBeInTheDocument()
  })

  it("zeroizes the exact PQ plaintext buffer after a reused message-id refusal", async () => {
    const user = userEvent.setup()
    const plaintext = Uint8Array.of(91, 17, 203, 44, 5, 188)
    await preparePqPayload()
    decryptPqMessage.mockImplementationOnce(async ({ resolveSigningKey }) => {
      const senderSigningKeyId = fakeBundles[0]!.signing.keyId
      await resolveSigningKey(senderSigningKeyId)
      return {
        kind: "signed-valid",
        plaintext,
        messageId: fakePqMessageId.slice(),
        createdAt: fakePqCreatedAt,
        senderSigningKeyId,
      }
    })
    recordReceipt.mockReturnValueOnce({
      kind: "message-id-reused",
      firstSeenAt: 1_724_000_000_000,
    })
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:zeroize-reused-id" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    expect(
      await screen.findByText(messageFor("MESSAGE_ID_REUSED", "en")),
    ).toBeInTheDocument()
    expect(plaintext).toEqual(new Uint8Array(plaintext.byteLength))
  })

  it("uses the real receipt cache to gate a second decryption of the same payload", async () => {
    const user = userEvent.setup()
    const actualReceiptCache =
      await vi.importActual<typeof import("@/features/receipt-cache")>(
        "@/features/receipt-cache",
      )
    actualReceiptCache.clearReceipts()
    clearRealReceipts = actualReceiptCache.clearReceipts
    recordReceipt.mockImplementation(actualReceiptCache.recordReceipt)
    await preparePqPayload()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:real-receipt-cache" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    let dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(within(dialog).getByText("署名済みPQ復号結果")).toBeInTheDocument()
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument(),
    )

    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(
      within(dialog).getByRole("alert", {
        name: translate("en", "decrypt.result.replay.title"),
      }),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText("署名済みPQ復号結果"),
    ).not.toBeInTheDocument()
    expect(recordReceipt).toHaveBeenCalledTimes(2)
  })

  it("shows sender-reported time without a replay alert for first-seen PQ plaintext", async () => {
    const user = userEvent.setup()
    await preparePqPayload()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:first-seen" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    await waitFor(() => expect(recordReceipt).toHaveBeenCalledOnce())
    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    expect(
      within(dialog).queryByRole("alert", {
        name: translate("en", "decrypt.result.replay.title"),
      }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).getByText(
        translate("en", "decrypt.result.senderCreatedAt", {
          time: formatDateTime(fakePqCreatedAt, "en"),
        }),
      ),
    ).toBeInTheDocument()
  })

  it("does not warn for unchanged ordinary post-quantum plaintext", async () => {
    const user = userEvent.setup()
    const plaintext = "Ordinary 日本語 plaintext 🔐"
    const expectedBytes = new TextEncoder().encode(plaintext)
    await preparePqPayload()
    decryptPqMessage.mockImplementationOnce(async ({ resolveSigningKey }) => {
      const senderSigningKeyId = fakeBundles[0]!.signing.keyId
      await resolveSigningKey(senderSigningKeyId)
      return {
        kind: "signed-valid",
        plaintext: expectedBytes.slice(),
        messageId: fakePqMessageId.slice(),
        createdAt: fakePqCreatedAt,
        senderSigningKeyId,
      }
    })

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:ordinary-plaintext" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    const plaintextParagraph =
      dialog.querySelector<HTMLParagraphElement>("p.select-text")

    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument()
    expect(plaintextParagraph).not.toBeNull()
    expect(
      new TextEncoder().encode(plaintextParagraph!.textContent ?? ""),
    ).toEqual(expectedBytes)
  })

  it("does not record a receipt when decryption throws or the signing key is unknown", async () => {
    const user = userEvent.setup()
    openSymMessage.mockRejectedValueOnce(new AppError("DECRYPTION_FAILED"))
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCA2:sym-key-00000001" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    expect(
      await screen.findByText(messageFor("DECRYPTION_FAILED", "en")),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
    expect(recordReceipt).not.toHaveBeenCalled()

    await preparePqPayload()
    fakePqDecrypt.kind = "signed-key-unknown"
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:unknown-signer" },
    })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    expect(await screen.findByText("SIGNING_KEY_NOT_FOUND")).toBeInTheDocument()
    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
    expect(recordReceipt).not.toHaveBeenCalled()
  })

  it("records exact AES and signed PQ receipt subjects", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    const input = screen.getByLabelText("Ciphertext payload")
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })

    fireEvent.change(input, {
      target: { value: "OCA2:sym-key-00000001" },
    })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    let dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument(),
    )

    await preparePqPayload()
    fireEvent.change(input, {
      target: { value: "OCM3:signed" },
    })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument(),
    )

    // Both receipts hash the canonical payload the page rebuilds, not the text
    // that was pasted, so bare and multipart arrivals agree.
    expect(payloadSha256Hex).toHaveBeenCalledTimes(2)
    const symCanonicalPayload = payloadSha256Hex.mock.calls[0]![0]
    const pqCanonicalPayload = payloadSha256Hex.mock.calls[1]![0]
    expect(symCanonicalPayload).toMatch(/^OCA2:/)
    expect(pqCanonicalPayload).toMatch(/^OCM3:/)
    expect(recordReceipt.mock.calls).toEqual([
      [
        {
          kind: "sym",
          recipientKeyId: "sym-key-00000001",
          envelopeHash: await payloadSha256Hex(symCanonicalPayload),
        },
        expect.any(Number),
      ],
      [
        {
          kind: "pq-signed",
          senderFingerprint: fakeBundles[0]!.signing.fingerprint,
          recipientKemKeyId: fakeIdentities[0]!.kem.keyId,
          messageIdHex: fakePqMessageIdHex,
          envelopeHash: await payloadSha256Hex(pqCanonicalPayload),
        },
        expect.any(Number),
      ],
    ])
    expect(
      new Set(recordReceipt.mock.calls.map(([subject]) => subject.envelopeHash)).size,
    ).toBe(2)
  })

  it("distinguishes signature validity from person trust and hides unknown-signer plaintext", async () => {
    const user = userEvent.setup()
    const unverifiedSender: PqPublicBundleRecord = {
      ...fakeBundles[0]!,
      trust: "unverified",
    }
    delete unverifiedSender.trustConfirmedAt
    fakeBundles.splice(0, fakeBundles.length, unverifiedSender)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:fake" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    await waitFor(() => expect(decryptPqMessage).toHaveBeenCalledOnce())
    expect(
      await screen.findByText("The signature is valid for this key"),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        (_content, element) =>
          element?.textContent ===
          `${translate("en", "decrypt.result.identityCheck.label")} ${translate(
            "en",
            "decrypt.result.identityCheck.unverified",
          )}`,
      ),
    ).toBeInTheDocument()
    const identityWarningTitle = translate(
      "en",
      "decrypt.result.identityUnconfirmed.title",
    )
    expect(
      screen.getByText(identityWarningTitle, { exact: true }),
    ).toBeInTheDocument()
    const warning = screen.getByRole("alert", {
      name: identityWarningTitle,
    })
    expect(
      within(warning).getByText(
        translate("en", "decrypt.result.identityUnconfirmed.body"),
        { exact: true },
      ),
    ).toBeInTheDocument()

    const dialog = screen.getByRole("dialog", { name: "Decryption complete" })
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument()
    })
    fakePqDecrypt.kind = "signed-key-unknown"
    await user.click(screen.getByRole("button", { name: "Decrypt" }))
    expect(await screen.findByText("SIGNING_KEY_NOT_FOUND")).toBeInTheDocument()
    expect(screen.queryByText("署名済みPQ復号結果")).not.toBeInTheDocument()
  })

  it("keeps a revoked signer unknown to the resolver without exposing plaintext", async () => {
    const user = userEvent.setup()
    const revokedSender: PqPublicBundleRecord = {
      ...fakeBundles[0]!,
      revokedAt: 1_724_000_000_000,
    }
    fakeBundles.splice(0, fakeBundles.length, revokedSender)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:revoked-signer" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    expect(
      await screen.findByText("SIGNING_KEY_NOT_FOUND"),
    ).toBeInTheDocument()
    expect(findBundleBySigningKeyId).toHaveBeenCalledWith(
      revokedSender.signing.keyId,
    )
    expect(decryptPqMessage).toHaveBeenCalledOnce()
    expect(recordReceipt).not.toHaveBeenCalled()
    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText("署名済みPQ復号結果")).not.toBeInTheDocument()
  })

  it("resolves the signing key from storage, not from the cached list", async () => {
    const user = userEvent.setup()
    const confirmed = fakeBundles[0]!
    const staleShadow: PqPublicBundleRecord = {
      ...confirmed,
      recordId: "S".repeat(22),
      trust: "unverified",
      importedAt: confirmed.importedAt + 60_000,
    }
    delete staleShadow.trustConfirmedAt
    fakeBundles.splice(0, fakeBundles.length, staleShadow, confirmed)
    findBundleBySigningKeyId.mockResolvedValue(confirmed)

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:fake" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)
    await waitFor(() => expect(decryptPqMessage).toHaveBeenCalledOnce())

    expect(findBundleBySigningKeyId).toHaveBeenCalledWith(confirmed.signing.keyId)
    expect(
      screen.getByText(translate("en", "decrypt.result.identityCheck.confirmed"), {
        exact: false,
      }),
    ).toBeInTheDocument()
  })

  it("re-resolves the recipient from storage and refuses a discarded generation", async () => {
    const user = userEvent.setup()
    const cachedIdentity = fakeIdentities[0]!
    findIdentityByKemKeyId.mockResolvedValueOnce(undefined)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:fake" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())

    await user.click(decryptButton)

    expect(
      await screen.findByText(messageFor("KEY_NOT_FOUND", "en")),
    ).toBeInTheDocument()
    expect(findIdentityByKemKeyId).toHaveBeenCalledWith(cachedIdentity.kem.keyId)
    expect(decryptPqMessage).not.toHaveBeenCalled()
  })

  it("refuses a storage-resolved recipient from a non-active suite", async () => {
    const user = userEvent.setup()
    const cachedIdentity = fakeIdentities[0]!
    findIdentityByKemKeyId.mockResolvedValueOnce({
      ...cachedIdentity,
      profile: "balanced" as never,
      kem: { ...cachedIdentity.kem, algorithm: "ML-KEM-768" as never },
      signing: { ...cachedIdentity.signing, algorithm: "ML-DSA-65" as never },
    })
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:fake" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())

    await user.click(decryptButton)

    expect(
      await screen.findByText(messageFor("KEY_NOT_FOUND", "en")),
    ).toBeInTheDocument()
    expect(findIdentityByKemKeyId).toHaveBeenCalledWith(cachedIdentity.kem.keyId)
    expect(decryptPqMessage).not.toHaveBeenCalled()
  })

  it("decrypts with and marks the freshly resolved recipient", async () => {
    const user = userEvent.setup()
    const cachedIdentity = fakeIdentities[0]!
    const freshIdentity = {
      ...cachedIdentity,
      id: "F".repeat(22),
      name: "resolved-from-storage",
    }
    findIdentityByKemKeyId.mockResolvedValueOnce(freshIdentity)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:fake" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())

    await user.click(decryptButton)

    await waitFor(() =>
      expect(decryptPqMessage).toHaveBeenCalledWith(
        expect.objectContaining({ recipient: freshIdentity }),
      ),
    )
    expect(findIdentityByKemKeyId).toHaveBeenCalledWith(cachedIdentity.kem.keyId)
    expect(markIdentityUsed).toHaveBeenCalledWith(
      freshIdentity.id,
      expect.any(Number),
    )
  })

  it("opens the result modal when a multipart transfer completes", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    await user.click(
      screen.getByRole("button", { name: "Scan a ciphertext QR code" }),
    )
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())

    await act(async () =>
      emitScannedPayload(
        multipartPayload("decrypt-transfer", 0, 1, "pq-message-v3"),
      ),
    )

    expect(
      await screen.findByRole("dialog", { name: "Decryption complete" }),
    ).toBeInTheDocument()
  })

  it("R1 consumes a multipart completion delivered after the scanner closes", async () => {
    const user = userEvent.setup()
    const finalAdd = deferred<void>()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    const scannerTrigger = screen.getByRole("button", {
      name: "Scan a ciphertext QR code",
    })
    await user.click(scannerTrigger)
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    await act(async () => {
      emitScannedPayload(multipartPayload("post-close-decrypt", 0, 2, "pq-message-v3"))
    })
    deferNextMultipartAdd(finalAdd.promise)
    act(() => {
      emitScannedPayload(multipartPayload("post-close-decrypt", 1, 2, "pq-message-v3"))
    })
    await user.click(
      within(
        screen.getByRole("dialog", {
          name: "Scan a ciphertext QR code",
        }),
      ).getByRole("button", { name: "Close" }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Scan a ciphertext QR code",
        }),
      ).not.toBeInTheDocument(),
    )

    await act(async () => {
      finalAdd.resolve()
      await finalAdd.promise
    })

    expect(
      await screen.findByText(
        "All frames of the multi-frame QR code were received and imported.",
        {},
        { timeout: 2_500 },
      ),
    ).toBeInTheDocument()
    const postCloseResult = await screen
      .findByRole(
        "dialog",
        { name: "Decryption complete" },
        { timeout: 2_500 },
      )
      .catch(() => null)
    if (postCloseResult !== null) {
      await user.click(
        within(postCloseResult).getByRole("button", { name: "Close" }),
      )
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Decryption complete" }),
        ).not.toBeInTheDocument(),
      )
    }

    const postCloseResultOpened = postCloseResult !== null
    decryptPqMessage.mockClear()
    await user.click(scannerTrigger)
    const reopenedScanner = await screen.findByRole("dialog", {
      name: "Scan a ciphertext QR code",
    })
    await user.click(
      within(reopenedScanner).getByRole("button", { name: "Close" }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Scan a ciphertext QR code",
        }),
      ).not.toBeInTheDocument(),
    )

    const unrelatedCloseResult = await screen
      .findByRole(
        "dialog",
        { name: "Decryption complete" },
        { timeout: 1_000 },
      )
      .catch(() => null)
    expect({
      postCloseResultOpened,
      decryptCallsAfterUnrelatedClose: decryptPqMessage.mock.calls.length,
      resultOpenedAfterUnrelatedClose: unrelatedCloseResult !== null,
    }).toEqual({
      postCloseResultOpened: true,
      decryptCallsAfterUnrelatedClose: 0,
      resultOpenedAfterUnrelatedClose: false,
    })
  }, 10_000)

  it("shows the invalid-payload alert and no modal for unparseable input", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    await user.type(screen.getByLabelText("Ciphertext payload"), "not-a-payload")

    expect(await screen.findByRole("alert")).toHaveTextContent(
      translate("en", "decrypt.invalidTitle"),
    )
    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
  })

  it("shows key-not-found and no modal when a scanned payload has no stored key", async () => {
    const user = userEvent.setup()
    const missingKey = {
      ...fakeKeys[0]!,
      id: "Z".repeat(22),
    } satisfies StoredKeyRecord
    const { artifactBytes } = await prepareSymPayload(missingKey)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    setNextMultipartArtifactBytes(artifactBytes)
    await user.click(
      screen.getByRole("button", { name: "Scan a ciphertext QR code" }),
    )
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())

    await act(async () =>
      emitScannedPayload(multipartPayload("missing-key", 0, 1, "sym-message")),
    )

    expect(await screen.findByText("KEY_NOT_FOUND")).toBeInTheDocument()
    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
  })

  it("discards the decrypted plaintext when the modal closes", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: "OCA2:sym-key-00000001" },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    await user.click(decryptButton)

    const dialog = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    await user.click(within(dialog).getByRole("button", { name: "Close" }))

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Decryption complete" }),
      ).not.toBeInTheDocument()
    })
    expect(screen.queryByText("sym-v2復号済み平文")).not.toBeInTheDocument()
  })

  it("F2 never stacks scanner and decryption result dialogs while marking key use", async () => {
    const user = userEvent.setup()
    const pendingMark = deferred<void>()
    markKeyUsed.mockReturnValueOnce(pendingMark.promise)
    const key = addSymmetricKey("U", "pending mark scan key")
    const { artifactBytes } = await prepareSymPayload(key)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    setNextMultipartArtifactBytes(artifactBytes)
    await user.click(screen.getByRole("button", { name: "Scan a ciphertext QR code" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())

    let maximumDialogCount = document.querySelectorAll('[role="dialog"]').length
    const dialogObserver = new MutationObserver(() => {
      maximumDialogCount = Math.max(
        maximumDialogCount,
        document.querySelectorAll('[role="dialog"]').length,
      )
    })
    dialogObserver.observe(document.body, { childList: true, subtree: true })

    await act(async () => {
      emitScannedPayload(multipartPayload("pending-mark", 0, 1, "sym-message"))
    })
    await waitFor(() => expect(markKeyUsed).toHaveBeenCalledOnce())
    await act(async () => {
      await Promise.resolve()
    })
    maximumDialogCount = Math.max(
      maximumDialogCount,
      document.querySelectorAll('[role="dialog"]').length,
    )
    const resultAppearedBeforeMarkSettled =
      screen.queryByRole("dialog", { name: "Decryption complete" }) !== null

    await act(async () => {
      pendingMark.resolve()
      await pendingMark.promise
    })
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Scan a ciphertext QR code" }),
      ).not.toBeInTheDocument(),
    )
    const result = await screen.findByRole("dialog", {
      name: "Decryption complete",
    })
    dialogObserver.disconnect()

    expect(within(result).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect({
      maximumDialogCount,
      resultAppearedBeforeMarkSettled,
    }).toEqual({
      maximumDialogCount: 1,
      resultAppearedBeforeMarkSettled: false,
    })
  })

  it("F1 keeps the scanner and the decrypt button closed while crypto is in flight", async () => {
    const user = userEvent.setup()
    const defaultOpenSymMessage = openSymMessage.getMockImplementation()!
    const pendingDecryption =
      deferred<Awaited<ReturnType<typeof defaultOpenSymMessage>>>()
    openSymMessage.mockReturnValueOnce(pendingDecryption.promise)
    const key = addSymmetricKey("F", "in-flight scan key")
    const { artifactBytes } = await prepareSymPayload(key)
    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    setNextMultipartArtifactBytes(artifactBytes)
    await user.click(
      screen.getByRole("button", { name: "Scan a ciphertext QR code" }),
    )
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())
    await act(async () => {
      emitScannedPayload(
        multipartPayload("in-flight-decrypt", 0, 1, "sym-message"),
      )
    })
    await waitFor(() => expect(openSymMessage).toHaveBeenCalledOnce())
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Scan a ciphertext QR code" }),
      ).not.toBeInTheDocument(),
    )

    const busyState = {
      scannerDisabled: screen
        .getByRole("button", { name: "Scan a ciphertext QR code" })
        .hasAttribute("disabled"),
      payloadDisabled: screen
        .getByLabelText("Ciphertext payload")
        .hasAttribute("disabled"),
      decryptDisabled: screen
        .getByRole("button", { name: "Decrypting…" })
        .hasAttribute("disabled"),
    }

    const decryptedBytes = await defaultOpenSymMessage()
    await act(async () => {
      pendingDecryption.resolve(decryptedBytes)
      await pendingDecryption.promise
    })
    await screen.findByRole("dialog", { name: "Decryption complete" })
    expect(openSymMessage).toHaveBeenCalledOnce()

    expect(busyState).toEqual({
      scannerDisabled: true,
      payloadDisabled: true,
      decryptDisabled: true,
    })
  })
  async function startDeferredSymDecrypt(): Promise<{
    pending: ReturnType<typeof deferred<Uint8Array<ArrayBuffer>>>
  }> {
    const pending = deferred<Uint8Array<ArrayBuffer>>()
    openSymMessage.mockReturnValueOnce(pending.promise)
    const key = addSymmetricKey("A", "sym-v2 active key")
    const { payload } = await prepareSymPayload(key)

    await renderApp("/decrypt")
    await screen.findByRole("heading", { name: "Scan with the camera" })
    fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
      target: { value: payload },
    })
    const decryptButton = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decryptButton).toBeEnabled())
    fireEvent.click(decryptButton)
    await waitFor(() => expect(openSymMessage).toHaveBeenCalledOnce())
    return { pending }
  }

  it("keeps the page cleared when a decrypt resolves after a background clear", async () => {
    const { pending } = await startDeferredSymDecrypt()

    clearInBackground()
    expect(screen.getByLabelText("Ciphertext payload")).toHaveValue("")

    await act(async () => {
      pending.resolve(new TextEncoder().encode("late plaintext"))
      await pending.promise
    })

    expect(
      screen.queryByRole("dialog", { name: "Decryption complete" }),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText("Ciphertext payload")).toHaveValue("")
  })

  it("suppresses a late decrypt error after a background clear", async () => {
    const { pending } = await startDeferredSymDecrypt()

    clearInBackground()

    await act(async () => {
      pending.reject(new AppError("DECRYPTION_FAILED"))
      await pending.promise.catch(() => undefined)
    })
    // Let the rejection walk back through decryptMessage into runDecrypt's
    // catch before asserting the alert never appeared.
    await act(async () => undefined)
    await act(async () => undefined)

    expect(
      screen.queryByRole("alert", {
        name: translate("en", "common.operationFailed"),
      }),
    ).not.toBeInTheDocument()
  })
})
