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
import userEvent, { type UserEvent } from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/reload", () => ({ reloadApplication: vi.fn() }))

import { AppError, messageFor } from "@/crypto/errors"
import type { Language } from "@/i18n"
import { translate, type MessageKey } from "@/i18n/messages"
import { reloadApplication } from "@/lib/reload"
import { buildV2Payload } from "@/qr/wire-codec"
import type { Preferences, UiAlgorithm } from "@/schemas/domain"
import { deferred } from "../helpers/deferred"
import {
  probeWebAssemblyRuntime,
  webAssemblyRuntimeSupport,
} from "./helpers/fakes/feature-detection"
import {
  defaultPreferences,
  fakePreferences,
  getPreferences,
  updatePreferences,
} from "./helpers/fakes/preferences"
import {
  createSymmetricKeyRecord,
  sealSymMessage,
} from "./helpers/fakes/symmetric-crypto"
import {
  createIdentity,
  createPqCryptoClient,
  decryptPqMessage,
  encryptPq,
  rotateIdentity,
} from "./helpers/fakes/pq-crypto"
import {
  encodePublicIdentityBundleV3,
  encodeSymMessageEnvelopeV2,
  multipartPayload,
  splitIntoFrames,
} from "./helpers/fakes/qr-codec"
import { emitScannedPayload, startQrScan } from "./helpers/fakes/qr-scanner"
import { fakeKeys } from "./helpers/fakes/key-records"
import { saveBundle, saveRotation } from "./helpers/fakes/pq-records"
import { memoryLocalStorage, renderApp, resetUi } from "./helpers/render-app"

const PQ_ALGORITHM = "MLKEM1024_HQC256_SLHDSA256F_A256GCM" satisfies UiAlgorithm

function en(key: MessageKey): string {
  return translate("en", key)
}

function setWebAssemblyRuntime(available: boolean): void {
  probeWebAssemblyRuntime.mockResolvedValue(available)
  webAssemblyRuntimeSupport.mockReturnValue(available)
}

function blockedNotice(language: Language = "en"): HTMLElement | null {
  return screen.queryByRole("status", {
    name: translate(language, "pqEngine.blocked.title"),
  })
}

// The notice names what is gated and why, and its reload is the way back in
// once the browser allows WebAssembly again.
async function expectBlockedNotice(
  user: UserEvent,
  language: Language = "en",
): Promise<void> {
  const notice = await screen.findByRole("status", {
    name: translate(language, "pqEngine.blocked.title"),
  })
  expect(notice).toHaveTextContent(translate(language, "pqEngine.blocked.body"))
  await user.click(
    within(notice).getByRole("button", {
      name: translate(language, "pqEngine.reload"),
    }),
  )
  expect(reloadApplication).toHaveBeenCalledOnce()
}

async function chooseSelectOption(
  user: UserEvent,
  label: string,
  option: string | RegExp,
): Promise<void> {
  await user.click(await screen.findByLabelText(label))
  await user.click(await screen.findByRole("option", { name: option }))
}

async function openIdentityDetail(user: UserEvent): Promise<HTMLElement> {
  await renderApp("/keys")
  const row = (await screen.findByText("自分のPQ ID")).closest("button")
  if (row === null) throw new Error("identity row not found")
  await user.click(row)
  return screen.findByRole("dialog", { name: "自分のPQ ID" })
}

async function pasteSymmetricPayload(): Promise<void> {
  const key = fakeKeys[0]!
  const envelope = await sealSymMessage({
    record: key,
    plaintext: new TextEncoder().encode("blocked runtime shared-key message"),
    now: key.createdAt + 1,
  })
  fireEvent.change(screen.getByLabelText("Ciphertext payload"), {
    target: {
      value: buildV2Payload("sym-message", encodeSymMessageEnvelopeV2(envelope)),
    },
  })
}

describe("post-quantum gating when WebAssembly is blocked", () => {
  const defaultGetPreferences = getPreferences.getMockImplementation()!

  beforeEach(() => {
    resetUi()
    setWebAssemblyRuntime(false)
  })
  afterEach(() => {
    getPreferences.mockImplementation(defaultGetPreferences)
    resetUi()
  })

  it("forces key creation to the shared-key kind and keeps it working", async () => {
    fakePreferences.defaultAlgorithm = PQ_ALGORITHM
    const user = userEvent.setup()
    await renderApp("/keys")
    await user.click(await screen.findByRole("button", { name: "Create a key" }))
    const dialog = await screen.findByRole("dialog", { name: "Create" })

    expect(await within(dialog).findByLabelText("Shared-key name")).toBeInTheDocument()
    expect(within(dialog).queryByLabelText("Public-key name")).toBeNull()
    await user.click(within(dialog).getByRole("combobox", { name: "Key type" }))
    expect(
      screen.getByRole("option", { name: en("keys.create.kind.pqIdentity") }),
    ).toHaveAttribute("aria-disabled", "true")
    await user.keyboard("{Escape}")
    await expectBlockedNotice(user)

    await user.type(within(dialog).getByLabelText("Shared-key name"), "offline shared key")
    await user.click(within(dialog).getByRole("button", { name: "Create a shared key" }))
    expect(
      await screen.findByRole("dialog", { name: "offline shared key" }),
    ).toBeInTheDocument()
    expect(createSymmetricKeyRecord).toHaveBeenCalledOnce()
    expect(createIdentity).not.toHaveBeenCalled()
    expect(fakePreferences.defaultAlgorithm).toBe(PQ_ALGORITHM)
  })

  it("disables identity rotation while public-key export stays available", async () => {
    const user = userEvent.setup()
    const dialog = await openIdentityDetail(user)

    expect(within(dialog).getByRole("button", { name: "Rotate" })).toBeDisabled()
    expect(
      within(dialog).getByRole("button", { name: "Revoke on this device" }),
    ).toBeEnabled()
    await expectBlockedNotice(user)
    expect(rotateIdentity).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole("button", { name: "Show public-key QR" }))
    await waitFor(() =>
      expect(splitIntoFrames).toHaveBeenLastCalledWith(
        expect.objectContaining({ artifactType: "pq-public-identity-v3" }),
      ),
    )
  })

  it.each(["stored", "environment"] as const)(
    "falls back from a %s PQ default to AES-256-GCM without rewriting it",
    async (source) => {
      if (source === "stored") {
        fakePreferences.defaultAlgorithm = PQ_ALGORITHM
      } else {
        // An absent row resolves to the VITE_DEFAULT_ALGORITHM-derived defaults.
        const environmentDefaults: Preferences = {
          ...defaultPreferences(),
          defaultAlgorithm: PQ_ALGORITHM,
        }
        defaultPreferences.mockReturnValue(environmentDefaults)
        getPreferences.mockImplementation(async () => ({ ...environmentDefaults }))
      }
      const user = userEvent.setup()
      await renderApp("/encrypt")

      const algorithm = await screen.findByRole("combobox", {
        name: "Cryptographic algorithm",
      })
      await waitFor(() => expect(algorithm).toHaveTextContent(en("algorithm.A256GCM")))
      expect(screen.queryByLabelText(en("encrypt.recipientLabel"))).toBeNull()
      await expectBlockedNotice(user)
      await user.click(algorithm)
      expect(
        screen.getByRole("option", { name: en(`algorithm.${PQ_ALGORITHM}`) }),
      ).toHaveAttribute("aria-disabled", "true")
      await user.keyboard("{Escape}")

      await chooseSelectOption(user, "Key", "共通鍵A")
      await user.type(screen.getByLabelText("Plaintext"), "shared-key still works")
      await user.click(screen.getByRole("button", { name: "Encrypt" }))
      const result = await screen.findByRole("dialog", { name: "Encryption complete" })
      expect(within(result).getByText(/^OCA2:/)).toBeInTheDocument()
      expect(sealSymMessage).toHaveBeenCalledOnce()
      expect(encryptPq).not.toHaveBeenCalled()
      expect(updatePreferences).not.toHaveBeenCalled()
    },
  )

  it("keeps the PQ default unselectable while AES-256-GCM stays selectable", async () => {
    fakePreferences.defaultAlgorithm = PQ_ALGORITHM
    const user = userEvent.setup()
    await renderApp("/settings")
    const select = await screen.findByLabelText("Default cryptographic algorithm")
    await expectBlockedNotice(user)

    await user.click(select)
    expect(
      screen.getByRole("option", { name: en(`algorithm.${PQ_ALGORITHM}`) }),
    ).toHaveAttribute("aria-disabled", "true")
    await user.click(screen.getByRole("option", { name: en("algorithm.A256GCM") }))
    await waitFor(() =>
      expect(updatePreferences).toHaveBeenCalledWith({ defaultAlgorithm: "A256GCM" }),
    )
    expect(updatePreferences).not.toHaveBeenCalledWith({
      defaultAlgorithm: PQ_ALGORITHM,
    })
  })

  it("refuses PQ decryption while pasted shared-key decryption still works", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    await expectBlockedNotice(user)

    // Addressed to the stored identity, so only the runtime gate holds it back.
    fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:addressed-to-a-stored-identity" },
    })
    expect(
      await screen.findByText(
        "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Decrypt" })).toBeDisabled()

    await pasteSymmetricPayload()
    const decrypt = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decrypt).toBeEnabled())
    await user.click(decrypt)
    const result = await screen.findByRole("dialog", { name: "Decryption complete" })
    expect(within(result).getByText("sym-v2復号済み平文")).toBeInTheDocument()
    expect(decryptPqMessage).not.toHaveBeenCalled()
  })

  it("starts no PQ decryption when a scan completes while blocked", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    expect(
      await screen.findByRole("status", { name: en("pqEngine.blocked.title") }),
    ).toBeInTheDocument()

    // The fake envelope is addressed to the stored identity, so only the gate holds.
    await user.click(screen.getByRole("button", { name: "Scan a ciphertext QR code" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalled())
    await act(async () =>
      emitScannedPayload(multipartPayload("blocked-pq", 0, 1, "pq-message-v3")),
    )
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Ciphertext payload") as HTMLTextAreaElement).value,
      ).toMatch(/^OCM3:/),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Scan a ciphertext QR code" }),
      ).not.toBeInTheDocument(),
    )
    // onClosed, and so runDecrypt, runs from the dialog's unmount focus task; a
    // started decryption takes the page's PQ client before its first await.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(createPqCryptoClient).not.toHaveBeenCalled()
    expect(decryptPqMessage).not.toHaveBeenCalled()
  })

  it("shows the notice and its reload control in Japanese", async () => {
    memoryLocalStorage.setItem("oc-lang", "ja")
    const user = userEvent.setup()
    await renderApp("/encrypt")
    await expectBlockedNotice(user, "ja")
  })

  it("gates once a pending runtime probe settles as unavailable", async () => {
    const probe = deferred<boolean>()
    probeWebAssemblyRuntime.mockReturnValue(probe.promise)
    webAssemblyRuntimeSupport.mockReturnValue(undefined)
    fakePreferences.defaultAlgorithm = PQ_ALGORITHM
    await renderApp("/encrypt")

    // Unknown is not blocked: PQ stays the effective choice until the probe says so.
    expect(
      await screen.findByLabelText(en("encrypt.recipientLabel")),
    ).toBeInTheDocument()
    expect(blockedNotice()).toBeNull()

    await act(async () => probe.resolve(false))
    expect(
      await screen.findByRole("status", { name: en("pqEngine.blocked.title") }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText(en("encrypt.recipientLabel"))).toBeNull()
    expect(screen.getByLabelText("Key")).toBeInTheDocument()
  })
})

describe("post-quantum controls when WebAssembly is available", () => {
  beforeEach(() => {
    resetUi()
    setWebAssemblyRuntime(true)
  })
  afterEach(resetUi)

  it("creates, exports as OCI3, and rotates a v3 identity", async () => {
    const user = userEvent.setup()
    await renderApp("/keys")
    await user.click(await screen.findByRole("button", { name: "Create a key" }))
    await screen.findByRole("dialog", { name: "Create" })
    await user.click(screen.getByRole("combobox", { name: "Key type" }))
    await user.click(
      screen.getByRole("option", { name: en("keys.create.kind.pqIdentity") }),
    )
    await user.type(await screen.findByLabelText("Public-key name"), "v3 identity")
    expect(blockedNotice()).toBeNull()
    await user.click(screen.getByRole("button", { name: "Create a public key" }))

    const dialog = await screen.findByRole("dialog", { name: "v3 identity" })
    expect(createIdentity).toHaveBeenCalledOnce()
    await user.click(within(dialog).getByRole("button", { name: "Show public-key QR" }))
    await waitFor(() =>
      expect(splitIntoFrames).toHaveBeenLastCalledWith(
        expect.objectContaining({ artifactType: "pq-public-identity-v3" }),
      ),
    )
    expect(encodePublicIdentityBundleV3).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3, type: "pq-public-identity-v3" }),
    )
    await user.click(within(dialog).getByRole("button", { name: "Back to details" }))

    const rotate = within(dialog).getByRole("button", { name: "Rotate" })
    expect(rotate).toBeEnabled()
    await user.click(rotate)
    await waitFor(() => expect(saveRotation).toHaveBeenCalledOnce())
    expect(rotateIdentity).toHaveBeenCalledOnce()
    expect(blockedNotice()).toBeNull()
  })

  it("imports an OCI3 bundle through the fingerprint ceremony", async () => {
    const user = userEvent.setup()
    await renderApp("/keys")
    await user.click(await screen.findByRole("tab", { name: "Other parties' keys" }))
    await user.click(screen.getByRole("button", { name: "Scan a key QR" }))
    await user.type(screen.getByLabelText("Key payload"), "OCI3:fake")
    await user.click(screen.getByRole("button", { name: "Read the key" }))

    const dialog = await screen.findByRole("dialog", {
      name: "Compare the fingerprint through another channel",
    })
    await user.click(
      within(dialog).getByRole("button", { name: "Save without verification" }),
    )
    await waitFor(() => expect(saveBundle).toHaveBeenCalledOnce())
    expect(saveBundle.mock.calls[0]![0]).toMatchObject({
      kem: { algorithm: "ML-KEM-1024+HQC-256" },
      signing: { algorithm: "SLH-DSA-SHA2-256f" },
    })
  })

  it("encrypts to an OCM3 payload", async () => {
    const user = userEvent.setup()
    await renderApp("/encrypt")
    await chooseSelectOption(
      user,
      "Cryptographic algorithm",
      en(`algorithm.${PQ_ALGORITHM}`),
    )
    expect(blockedNotice()).toBeNull()
    await chooseSelectOption(user, en("encrypt.recipientLabel"), /確認済みの相手/)
    await chooseSelectOption(user, en("encrypt.senderLabel"), "自分のPQ ID")
    await user.type(screen.getByLabelText("Plaintext"), "v3 message")
    await user.click(screen.getByRole("button", { name: "Encrypt" }))

    const result = await screen.findByRole("dialog", { name: "Encryption complete" })
    expect(within(result).getByText(/^OCM3:/)).toBeInTheDocument()
    expect(encryptPq).toHaveBeenCalledOnce()
    await waitFor(() =>
      expect(splitIntoFrames).toHaveBeenLastCalledWith(
        expect.objectContaining({ artifactType: "pq-message-v3" }),
      ),
    )
  })

  it("decrypts a pasted OCM3 payload", async () => {
    const user = userEvent.setup()
    await renderApp("/decrypt")
    expect(blockedNotice()).toBeNull()
    fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:addressed-to-a-stored-identity" },
    })
    const decrypt = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decrypt).toBeEnabled())
    await user.click(decrypt)
    const decrypted = await screen.findByRole("dialog", { name: "Decryption complete" })
    expect(within(decrypted).getByText("署名済みPQ復号結果")).toBeInTheDocument()
    expect(decryptPqMessage).toHaveBeenCalledOnce()
  })

  it("lets Settings choose the v3 suite as the default", async () => {
    const user = userEvent.setup()
    await renderApp("/settings")
    await user.click(await screen.findByLabelText("Default cryptographic algorithm"))
    expect(blockedNotice()).toBeNull()
    await user.click(
      screen.getByRole("option", { name: en(`algorithm.${PQ_ALGORITHM}`) }),
    )
    await waitFor(() =>
      expect(updatePreferences).toHaveBeenCalledWith({ defaultAlgorithm: PQ_ALGORITHM }),
    )
  })
})

// A probe that passed cannot vouch for the engine: a failed hqc5.wasm fetch or
// startup KAT latches WORKER_UNAVAILABLE in the Worker until the app reloads.
describe("post-quantum engine failure after a passing probe", () => {
  beforeEach(() => {
    resetUi()
    setWebAssemblyRuntime(true)
  })
  afterEach(resetUi)

  async function expectEngineReload(user: UserEvent): Promise<void> {
    const message = await screen.findByText(messageFor("WORKER_UNAVAILABLE", "en"))
    const alert = message.closest<HTMLElement>('[role="alert"]')
    if (alert === null) throw new Error("WORKER_UNAVAILABLE is not inside an alert")
    await user.click(within(alert).getByRole("button", { name: en("pqEngine.reload") }))
    expect(reloadApplication).toHaveBeenCalledOnce()
    expect(blockedNotice()).toBeNull()
  }

  it("offers a reload when identity creation fails", async () => {
    createIdentity.mockRejectedValueOnce(new AppError("WORKER_UNAVAILABLE"))
    const user = userEvent.setup()
    await renderApp("/keys")
    await user.click(await screen.findByRole("button", { name: "Create a key" }))
    await screen.findByRole("dialog", { name: "Create" })
    await user.click(screen.getByRole("combobox", { name: "Key type" }))
    await user.click(
      screen.getByRole("option", { name: en("keys.create.kind.pqIdentity") }),
    )
    await user.type(await screen.findByLabelText("Public-key name"), "engine failure")
    await user.click(screen.getByRole("button", { name: "Create a public key" }))
    await expectEngineReload(user)
  })

  it("offers a reload when rotation fails", async () => {
    rotateIdentity.mockRejectedValueOnce(new AppError("WORKER_UNAVAILABLE"))
    const user = userEvent.setup()
    const dialog = await openIdentityDetail(user)
    await user.click(within(dialog).getByRole("button", { name: "Rotate" }))
    await expectEngineReload(user)
    expect(saveRotation).not.toHaveBeenCalled()
  })

  it("offers a reload when encryption fails", async () => {
    encryptPq.mockRejectedValueOnce(new AppError("WORKER_UNAVAILABLE"))
    const user = userEvent.setup()
    await renderApp("/encrypt")
    await chooseSelectOption(
      user,
      "Cryptographic algorithm",
      en(`algorithm.${PQ_ALGORITHM}`),
    )
    await chooseSelectOption(user, en("encrypt.recipientLabel"), /確認済みの相手/)
    await chooseSelectOption(user, en("encrypt.senderLabel"), "自分のPQ ID")
    await user.type(screen.getByLabelText("Plaintext"), "engine failure")
    await user.click(screen.getByRole("button", { name: "Encrypt" }))
    await expectEngineReload(user)
  })

  it("offers a reload when decryption fails", async () => {
    decryptPqMessage.mockRejectedValueOnce(new AppError("WORKER_UNAVAILABLE"))
    const user = userEvent.setup()
    await renderApp("/decrypt")
    fireEvent.change(await screen.findByLabelText("Ciphertext payload"), {
      target: { value: "OCM3:addressed-to-a-stored-identity" },
    })
    const decrypt = screen.getByRole("button", { name: "Decrypt" })
    await waitFor(() => expect(decrypt).toBeEnabled())
    await user.click(decrypt)
    await expectEngineReload(user)
  })
})
