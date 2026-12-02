import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OCM1_MESSAGE_33, OCM1_MESSAGE_44 } from "../fixtures/relay-legacy"
import { deferred, type Deferred } from "../helpers/deferred"

const scanStart = vi.hoisted(() => vi.fn())
const scanStop = vi.hoisted(() => vi.fn())
const copyText = vi.hoisted(() =>
  vi.fn<(text: string) => Promise<void>>(async () => undefined),
)
const copyImage = vi.hoisted(() =>
  vi.fn<(pngDataUrl: string) => Promise<void>>(async () => undefined),
)
const renderQr = vi.hoisted(() => vi.fn())
const probeWebAssemblyRuntime = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
const readerModuleState = vi.hoisted(() =>
  vi.fn<() => "idle" | "preparing" | "ready" | "failed">(),
)
const warmQrReader = vi.hoisted(() => vi.fn<() => Promise<void>>())

vi.mock("@/qr/camera-scan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/qr/camera-scan")>()),
  readerModuleState,
  startQrScan: scanStart,
  warmQrReader,
}))

vi.mock("@/lib/clipboard", () => ({
  copyTextToClipboard: copyText,
  copyImageToClipboard: copyImage,
}))

vi.mock("@/qr/encode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/qr/encode")>()),
  renderQrDataUrl: renderQr,
}))

vi.mock("@/lib/feature-detect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feature-detect")>()),
  probeWebAssemblyRuntime,
}))

vi.mock("@/hooks/use-register-sw", () => ({
  useDefaultRegisterSW: () => ({ offlineReady: false }),
}))

import { FeatureSupportProvider } from "@/app/feature-support"
import { OnlineRelay } from "@/components/online-relay"
import { AppError } from "@/crypto/errors"
import {
  encodeCanonicalCbor,
  encodePqEnvelopeV3,
  encodeSymMessageEnvelopeV2,
  type CanonicalCborValue,
} from "@/crypto/pq/canonical-cbor"
import { LanguageProvider } from "@/i18n"
import { translate } from "@/i18n/messages"
import { toBase64Url } from "@/lib/base64url"
import { FRAME_BYTES_MAX, TRANSFER_TIMEOUT_MINUTES_DEFAULT } from "@/lib/limits"
import { decodeFramePayload, encodeFrameToPayload, QR_PREFIX_V2 } from "@/qr/wire-codec"
import type {
  PqMessageEnvelopeV3,
  QrFrameV2,
  SymMessageEnvelopeV2,
} from "@/schemas/domain"
import { env } from "@/schemas/env-schema"
import * as relayPlayback from "@/qr/relay-playback"
import {
  acquireRelayLease,
  withSensitiveWriteLock,
  type RelayLease,
} from "@/storage/database"

const TRANSFER_ID = new Uint8Array(16).fill(0x11)
const KEY_ID = "AAECAwQFBgcICQoLDA0ODw"

function pqMessageEnvelope(): PqMessageEnvelopeV3 {
  return {
    version: 3,
    type: "pq-message-v3",
    suite: "ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM",
    recipientKemKeyId: KEY_ID,
    kemCiphertext: new Uint8Array(15_989).fill(0x31),
    iv: new Uint8Array(12).fill(0x33),
    ciphertext: new Uint8Array(16).fill(0x34),
  }
}

function symMessageEnvelope(): SymMessageEnvelopeV2 {
  return {
    version: 2,
    type: "sym-message",
    suite: "HKDF-SHA256+A256GCM",
    keyId: KEY_ID,
    createdAt: 1_700_000_000_000,
    iv: new Uint8Array(12).fill(0x42),
    ciphertext: new Uint8Array(16).fill(0x43),
  }
}

function artifactFrames(
  artifactType: "pq-message-v3" | "sym-message",
  artifactBytes: Uint8Array,
  options: { frameBytes?: number; transferId?: Uint8Array } = {},
): QrFrameV2[] {
  const frameBytes = options.frameBytes ?? FRAME_BYTES_MAX
  const frameCount = Math.ceil(artifactBytes.byteLength / frameBytes)
  const transferId = options.transferId ?? TRANSFER_ID
  return Array.from({ length: frameCount }, (_, frameIndex) => ({
    version: 2,
    type: "qr-frame",
    transferId: Uint8Array.from(transferId),
    artifactType,
    frameIndex,
    frameCount,
    totalByteLength: artifactBytes.byteLength,
    chunk: artifactBytes.slice(
      frameIndex * frameBytes,
      Math.min((frameIndex + 1) * frameBytes, artifactBytes.byteLength),
    ),
  }))
}

const PQ_FRAMES = artifactFrames("pq-message-v3", encodePqEnvelopeV3(pqMessageEnvelope()))
const SYM_FRAMES = artifactFrames(
  "sym-message",
  encodeSymMessageEnvelopeV2(symMessageEnvelope()),
)

function frame(frameIndex: number, overrides: Partial<QrFrameV2> = {}): QrFrameV2 {
  const source = PQ_FRAMES[frameIndex]
  if (source === undefined) throw new Error(`missing PQ frame ${frameIndex}`)
  return {
    ...source,
    transferId: Uint8Array.from(source.transferId),
    chunk: Uint8Array.from(source.chunk),
    ...overrides,
  }
}

function payload(frameIndex: number, overrides: Partial<QrFrameV2> = {}): string {
  return encodeFrameToPayload(frame(frameIndex, overrides))
}

function pqPayloads(overrides: Partial<QrFrameV2> = {}): string[] {
  return PQ_FRAMES.map((_, frameIndex) => payload(frameIndex, overrides))
}

function symPayload(overrides: Partial<QrFrameV2> = {}): string {
  const source = SYM_FRAMES[0]
  if (source === undefined) throw new Error("missing symmetric frame")
  return encodeFrameToPayload({
    ...source,
    transferId: Uint8Array.from(source.transferId),
    chunk: Uint8Array.from(source.chunk),
    ...overrides,
  })
}

// Adversarial fixtures must not be built with the production encoder: it runs
// guardQrFrameV2, which rejects forbidden shapes. These bytes are canonical
// wire bytes, so decode — not encode — stays the subject under test.
function permissiveFramePayload(frame: QrFrameV2): string {
  return `${QR_PREFIX_V2.frame}${toBase64Url(
    encodeCanonicalCbor({ ...frame } as unknown as CanonicalCborValue),
  )}`
}

function invalidMessagePayloads(artifactType: "pq-message-v3" | "sym-message"): string[] {
  const bytes = encodeCanonicalCbor({ version: 2, type: artifactType })
  return artifactFrames(artifactType, bytes, {
    frameBytes:
      artifactType === "sym-message" ? bytes.byteLength : Math.ceil(bytes.byteLength / 2),
    transferId: new Uint8Array(16).fill(artifactType === "pq-message-v3" ? 0x51 : 0x52),
  }).map(encodeFrameToPayload)
}

function wrongOuterPayload(artifactType: string): string {
  const bytes = encodeCanonicalCbor({
    version: 2,
    type: "qr-frame",
    transferId: new Uint8Array(16).fill(0x61),
    artifactType,
    frameIndex: 0,
    frameCount: 1,
    totalByteLength: 1,
    chunk: Uint8Array.of(1),
  })
  return `${QR_PREFIX_V2.frame}${toBase64Url(bytes)}`
}

async function startCapture(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: translate("en", "relay.capture.open") }),
  )
  await user.click(
    await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    }),
  )
  await waitFor(() => expect(scanText).not.toBeNull())
}

async function startImageCapture(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: translate("en", "relay.image.open") }),
  )
  await user.click(
    await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    }),
  )
  await waitFor(() => expect(scanText).not.toBeNull())
}

// userEvent's async wrapper waits on its own timer under Vitest fake timers.
async function clickRelayButton(name: string): Promise<void> {
  await act(async () => {
    screen.getByRole("button", { name }).click()
  })
}

// The first frame, which preflight gates key on, and the remaining frames' lines,
// so `${first}\n${rest}` is the complete set.
function playbackPayloads(marker: number): readonly [first: string, rest: string] {
  const [first, ...rest] = pqPayloads({ transferId: new Uint8Array(16).fill(marker) })
  return [first!, rest.join("\n")]
}

function dataUrl(value: string): string {
  return `data:image/png;base64,${btoa(value)}`
}

const preflightGates = new Map<string, Deferred<string>>()

function deferPreflight(render: Deferred<string>, firstPayload: string): void {
  preflightGates.set(firstPayload, render)
}

// Relay payloads are up to ~1,500 characters each. Typing them keystroke by keystroke
// costs one React render per character and pushed the slowest cases past the
// 5s default timeout on CI runners; a paste is one event and is also how relay
// text actually arrives.
async function enterRelayText(
  user: ReturnType<typeof userEvent.setup>,
  input: HTMLElement,
  text: string,
): Promise<void> {
  await user.click(input)
  await user.paste(text)
}

function relayElement(
  props: Partial<React.ComponentProps<typeof OnlineRelay>> = {},
  authorize = true,
) {
  return (
    <LanguageProvider initialLanguage="en">
      <FeatureSupportProvider
        features={{
          webCrypto: true,
          indexedDb: true,
          camera: true,
          serviceWorker: true,
        }}
      >
        <OnlineRelay
          eligible
          {...(authorize ? { onSessionAcquire: acquireRelayLease } : {})}
          {...props}
        />
      </FeatureSupportProvider>
    </LanguageProvider>
  )
}

function renderRelay(props: Partial<React.ComponentProps<typeof OnlineRelay>> = {}) {
  return render(relayElement(props))
}

let scanText: ((text: string) => void) | null
let scanFailure: ((error: import("@/crypto/errors").AppError) => void) | null
let scanSignal: AbortSignal | undefined

beforeEach(() => {
  preflightGates.clear()
  scanText = null
  scanFailure = null
  scanSignal = undefined
  probeWebAssemblyRuntime.mockResolvedValue(true)
  readerModuleState.mockReturnValue("ready")
  warmQrReader.mockImplementation(() => Promise.resolve())
  renderQr.mockImplementation(async (value: string) => {
    const gate = preflightGates.get(value)
    preflightGates.delete(value)
    return gate ? gate.promise : dataUrl(value)
  })
  scanStart.mockImplementation(
    async (
      _video: HTMLVideoElement,
      onText: (text: string) => void,
      onError: (error: import("@/crypto/errors").AppError) => void,
      options?: { signal?: AbortSignal },
    ) => {
      scanText = onText
      scanFailure = onError
      scanSignal = options?.signal
      return { stop: scanStop }
    },
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  // reset, not clear: clearAllMocks leaves queued mockImplementationOnce
  // entries behind, so a test that fails mid-flight hands its unconsumed
  // deferred renders to the next test. beforeEach reinstalls both defaults.
  vi.resetAllMocks()
})

describe("online relay UI", () => {
  it.each(["relay-playback-text", "relay-captured-text"] as const)(
    "disables browser text assistance hints on %s",
    async (id) => {
      const user = userEvent.setup()
      renderRelay()

      if (id === "relay-playback-text") {
        await user.click(screen.getByRole("button", { name: "Text → QR" }))
      } else {
        await startCapture(user)
        act(() => scanText?.(symPayload()))
      }

      const textarea = await screen.findByRole("textbox", { name: "Relay text" })
      expect(textarea).toHaveAttribute("id", id)
      expect.soft(textarea).toHaveAttribute("spellcheck", "false")
      expect.soft(textarea).toHaveAttribute("autocomplete", "off")
      expect.soft(textarea).toHaveAttribute("autocorrect", "off")
      expect.soft(textarea).toHaveAttribute("autocapitalize", "off")
      expect.soft(textarea).toHaveAttribute("writingsuggestions", "false")
    },
  )

  it("fails closed when eligible is true but the admission callback is missing", async () => {
    render(relayElement({}, false))
    await userEvent.setup().click(screen.getByRole("button", { name: "Text → QR" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("authorizes only through onSessionAcquire and never refreshes eligibility from openDialog", async () => {
    const onEligibilityRefresh = vi.fn(async () => true)
    const onSessionAcquire = vi.fn<(signal: AbortSignal) => Promise<null>>(
      async () => null,
    )
    renderRelay({ onEligibilityRefresh, onSessionAcquire })
    await userEvent.setup().click(screen.getByRole("button", { name: "Text → QR" }))
    expect(onEligibilityRefresh).not.toHaveBeenCalled()
    expect(onSessionAcquire).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it.each(["denied", "rejected"] as const)(
    "does not open after a %s admission",
    async (result) => {
      renderRelay({
        onSessionAcquire: async () => {
          if (result === "rejected") throw new Error("Storage read failed")
          return null
        },
      })
      await userEvent.setup().click(screen.getByRole("button", { name: "Text → QR" }))
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    },
  )

  it.each([
    "hidden",
    "pagehide",
    "unmount",
    "eligibility prop",
    "eligibility boundary",
  ] as const)(
    "aborts a pending admission on %s and releases a stale returned lease",
    async (boundary) => {
      const admission = deferred<RelayLease | null>()
      const lease = await acquireRelayLease()
      expect(lease).not.toBeNull()
      let signal: AbortSignal | undefined
      let endSession:
        | ((reason: import("@/app/boot/boot-controller").RelaySessionEndReason) => void)
        | undefined
      const props: Partial<React.ComponentProps<typeof OnlineRelay>> = {
        onSessionAcquire: (attemptSignal: AbortSignal) => {
          signal = attemptSignal
          return admission.promise
        },
        registerRelaySessionEndHandler(handler) {
          endSession = handler
          return () => {
            endSession = undefined
          }
        },
      }
      const rendered = renderRelay(props)
      const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState")
      try {
        await userEvent.setup().click(screen.getByRole("button", { name: "Text → QR" }))
        expect(signal).toBeDefined()
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        if (boundary === "hidden") {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          })
          act(() => document.dispatchEvent(new Event("visibilitychange")))
        } else if (boundary === "pagehide") {
          act(() => window.dispatchEvent(new Event("pagehide")))
        } else if (boundary === "unmount") rendered.unmount()
        else if (boundary === "eligibility prop")
          rendered.rerender(relayElement({ ...props, eligible: false }))
        else act(() => endSession?.("eligibility-loss"))
        expect(signal?.aborted).toBe(true)

        // Model a late handoff even when the external operation ignored abort.
        // Prompt release during an unresolved decision belongs to the real
        // controller tests, which retain the real read and lease lifecycle.
        await act(async () => {
          admission.resolve(lease)
          await admission.promise
        })
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        let completed = false
        const writer = withSensitiveWriteLock(async () => {
          completed = true
        })
        await waitFor(() => expect(completed).toBe(true), { timeout: 500 })
        await writer
      } finally {
        rendered.unmount()
        lease?.release()
        admission.resolve(null)
        if (visibility) Object.defineProperty(document, "visibilityState", visibility)
        else Reflect.deleteProperty(document, "visibilityState")
      }
    },
  )

  it("cancels a replaced open and ignores its stale completion after the new dialog closes", async () => {
    const first = deferred<RelayLease | null>()
    let firstSignal: AbortSignal | undefined
    const onSessionAcquire = vi
      .fn<(signal: AbortSignal) => Promise<RelayLease | null>>()
      .mockImplementationOnce((signal) => {
        firstSignal = signal
        return first.promise
      })
      .mockImplementationOnce(acquireRelayLease)
    const rendered = renderRelay({ onSessionAcquire })
    const user = userEvent.setup()
    try {
      await user.click(screen.getByRole("button", { name: "QR → Text" }))
      expect(firstSignal).toBeDefined()
      await user.click(screen.getByRole("button", { name: "Text → QR" }))
      expect(firstSignal?.aborted).toBe(true)
      const dialog = await screen.findByRole("dialog", {
        name: "Turn relay text into QR",
      })
      await user.click(within(dialog).getByRole("button", { name: "Close" }))
      const staleLease = await acquireRelayLease()
      expect(staleLease).not.toBeNull()
      try {
        await act(async () => {
          first.resolve(staleLease)
          await first.promise
        })
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        let completed = false
        const writer = withSensitiveWriteLock(async () => {
          completed = true
        })
        await waitFor(() => expect(completed).toBe(true), { timeout: 500 })
        await writer
      } finally {
        staleLease?.release()
      }
    } finally {
      rendered.unmount()
      first.resolve(null)
    }
  })

  it("releases an open lease before requesting a visibility proof lock", async () => {
    const onEligibilityRefresh = vi.fn(async () => {
      await withSensitiveWriteLock(async () => undefined)
      return true
    })
    renderRelay({ onEligibilityRefresh })
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    expect(await screen.findByRole("dialog")).toBeVisible()
    onEligibilityRefresh.mockClear()
    act(() => document.dispatchEvent(new Event("visibilitychange")))
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await waitFor(() => expect(onEligibilityRefresh).toHaveResolvedWith(true), {
      timeout: 500,
    })
  })
  it("describes an OCF2-only pq-message-v3 and sym-message relay boundary", () => {
    renderRelay()

    expect(document.body).toHaveTextContent("OCF2")
    expect(document.body).toHaveTextContent("pq-message-v3")
    expect(document.body).toHaveTextContent("sym-message")
    expect(document.body).not.toHaveTextContent("OCM1")
  })

  it("relay boundary copy states the precise persistence and network claims", () => {
    renderRelay()

    const body = screen.getByText(/no app-managed persistence/i)
    expect(body).toHaveTextContent(/no payload-bearing network request/i)
    expect(body).toHaveTextContent(/clipboard/i)
    expect(screen.queryByText(/never .*stores.*transmits/i)).not.toBeInTheDocument()
  })

  it("does not pull the reader before the user opens capture, then gates the camera on it", async () => {
    readerModuleState.mockReturnValue("idle")
    const preparation = deferred<void>()
    warmQrReader.mockReturnValueOnce(preparation.promise)
    const user = userEvent.setup()
    renderRelay()

    // The online gate must not fetch the reader at runtime until the user asks
    // for the camera; tests/e2e/offline-pwa.spec.ts pins that as a contract.
    expect(warmQrReader).not.toHaveBeenCalled()

    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.capture.open"),
      }),
    )
    expect(warmQrReader).toHaveBeenCalled()

    const startCamera = await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    })
    expect(startCamera).toBeDisabled()
    expect(scanStart).not.toHaveBeenCalled()

    await act(async () => preparation.resolve())

    await waitFor(() => expect(startCamera).toBeEnabled())
    expect(scanStart).not.toHaveBeenCalled()
  })

  it("shows preparation failure and reload inside the open capture dialog", async () => {
    readerModuleState.mockReturnValue("idle")
    const preparation = deferred<void>()
    void preparation.promise.catch(() => undefined)
    warmQrReader.mockReturnValueOnce(preparation.promise)
    const user = userEvent.setup()
    renderRelay()

    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.capture.open"),
      }),
    )
    const dialog = await screen.findByRole("dialog", {
      name: translate("en", "relay.capture.title"),
    })
    expect(
      within(dialog).getByText(translate("en", "scanner.status.readerLoading")),
    ).toBeInTheDocument()

    await act(async () => {
      preparation.reject(new Error("reader preparation failed"))
      await preparation.promise.catch(() => undefined)
    })

    await waitFor(() =>
      expect(
        within(dialog).getByText(translate("en", "scanner.reader.reloadHint")),
      ).toBeInTheDocument(),
    )
    expect(
      within(dialog).getByRole("button", {
        name: translate("en", "scanner.button.reload"),
      }),
    ).toBeEnabled()
    expect(scanStart).not.toHaveBeenCalled()
  })

  it("keeps one trailing close and Escape dismissal in both dialogs", async () => {
    renderRelay()
    const user = userEvent.setup()

    for (const [triggerName, dialogName] of [
      ["QR → Text", translate("en", "relay.capture.title")],
      ["Text → QR", translate("en", "relay.playback.title")],
      ["QR → QR", translate("en", "relay.image.title")],
    ] as const) {
      await user.click(screen.getByRole("button", { name: triggerName }))
      const dialog = await screen.findByRole("dialog", { name: dialogName })
      const closeControls = within(dialog).getAllByRole("button", {
        name: "Close",
      })
      expect(closeControls).toHaveLength(1)
      expect(Array.from(dialog.querySelectorAll("button")).at(-1)).toBe(closeControls[0])

      await user.keyboard("{Escape}")
      await waitFor(() => expect(dialog).not.toBeInTheDocument())
    }
  })

  it("keeps relay playback on its own 1000 millisecond dwell without a compatibility switch", async () => {
    const timeout = vi.spyOn(window, "setTimeout")
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    expect(warmQrReader).not.toHaveBeenCalled()
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      pqPayloads().join("\n"),
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )

    await screen.findByRole("img")
    await waitFor(() =>
      expect(timeout.mock.calls.some(([, delay]) => delay === 1_000)).toBe(true),
    )
    expect(screen.queryByRole("switch", { name: "Compatibility mode" })).toBeNull()
  })

  it("plays one canonical sym-message frame with no export controls", async () => {
    const user = userEvent.setup()
    renderRelay()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.open") }),
    )

    const original = symPayload()
    await enterRelayText(
      user,
      await screen.findByLabelText(translate("en", "relay.playback.input.label")),
      original,
    )
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.show") }),
    )

    await waitFor(() =>
      expect(renderQr).toHaveBeenCalledWith(
        original,
        expect.objectContaining({ ecLevel: "Q" }),
      ),
    )
    const images = await screen.findAllByRole("img")
    expect(images).toHaveLength(1)
    expect(screen.queryByRole("switch", { name: "Compatibility mode" })).toBeNull()
    expect(screen.queryByRole("button", { name: /Download|Export/ })).toBeNull()
    expect(
      screen.getByText(translate("en", "relay.playback.noDownloadControls")),
    ).toBeInTheDocument()
  })

  it("reports mixed pq-message-v3 and sym-message frames as a mismatch", async () => {
    const user = userEvent.setup()
    renderRelay()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.open") }),
    )

    await enterRelayText(
      user,
      await screen.findByLabelText(translate("en", "relay.playback.input.label")),
      `${payload(0)}\n${symPayload()}`,
    )
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.show") }),
    )

    expect(
      await screen.findByText(translate("en", "relay.error.mismatch")),
    ).toBeInTheDocument()
    expect(renderQr).not.toHaveBeenCalled()
  })

  it.each([
    ["retired OCM1", OCM1_MESSAGE_33],
    ["second retired OCM1", OCM1_MESSAGE_44],
    ["bare OCA2", "OCA2:AA"],
    ["bare OCM2", "OCM2:AA"],
    ["bare OCK2", "OCK2:AA"],
    ["retired OCP2", "OCP2:AA"],
    ["retired OCS2", "OCS2:AA"],
    ["bare OCI2", "OCI2:AA"],
  ])("refuses %s at playback and renders nothing", async (_label, hostile) => {
    const user = userEvent.setup()
    renderRelay()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.open") }),
    )
    await enterRelayText(
      user,
      await screen.findByLabelText(translate("en", "relay.playback.input.label")),
      hostile,
    )
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.show") }),
    )

    expect(
      await screen.findByText(translate("en", "relay.error.prefix")),
    ).toBeInTheDocument()
    expect(renderQr).not.toHaveBeenCalled()
    expect(screen.queryByRole("img")).toBeNull()
  })

  it("refuses a multi-frame sym-message at playback and produces no relay output", async () => {
    const user = userEvent.setup()
    renderRelay()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.open") }),
    )

    const bytes = encodeSymMessageEnvelopeV2(symMessageEnvelope())
    const originals = artifactFrames("sym-message", bytes, {
      frameBytes: Math.ceil(bytes.byteLength / 2),
      transferId: new Uint8Array(16).fill(0x53),
    }).map(permissiveFramePayload)
    expect(originals).toHaveLength(2)

    await enterRelayText(
      user,
      await screen.findByLabelText(translate("en", "relay.playback.input.label")),
      originals.join("\n"),
    )
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.playback.show") }),
    )

    expect(
      await screen.findByText(translate("en", "relay.error.invalidFrame")),
    ).toBeInTheDocument()
    expect(renderQr).not.toHaveBeenCalled()
    expect(screen.queryByRole("img")).toBeNull()
    expect(
      screen.queryByRole("button", { name: translate("en", "relay.capture.copy") }),
    ).toBeNull()
  })

  it.each(["pq-message-v3", "sym-message"] as const)(
    "refuses a completed invalid %s at playback and renders nothing",
    async (artifactType) => {
      const user = userEvent.setup()
      renderRelay()
      await user.click(
        screen.getByRole("button", {
          name: translate("en", "relay.playback.open"),
        }),
      )
      await enterRelayText(
        user,
        await screen.findByLabelText(translate("en", "relay.playback.input.label")),
        invalidMessagePayloads(artifactType).join("\n"),
      )
      await user.click(
        screen.getByRole("button", {
          name: translate("en", "relay.playback.show"),
        }),
      )

      expect(
        await screen.findByText(translate("en", "relay.error.invalidFrame")),
      ).toBeInTheDocument()
      expect(renderQr).not.toHaveBeenCalled()
      expect(screen.queryByRole("img")).toBeNull()
    },
  )

  it.each([
    ["symmetric-key", "relay.error.outerType"],
    ["pq-public-identity-v3", "relay.error.outerType"],
    ["pq-message", "relay.error.invalidFrame"],
    ["pq-public-identity", "relay.error.invalidFrame"],
    ["encrypted-seed-backup", "relay.error.invalidFrame"],
  ] as const)(
    "refuses outer type %s at playback and renders nothing",
    async (artifactType, errorKey) => {
      const user = userEvent.setup()
      renderRelay()
      await user.click(
        screen.getByRole("button", {
          name: translate("en", "relay.playback.open"),
        }),
      )
      await enterRelayText(
        user,
        await screen.findByLabelText(translate("en", "relay.playback.input.label")),
        wrongOuterPayload(artifactType),
      )
      await user.click(
        screen.getByRole("button", {
          name: translate("en", "relay.playback.show"),
        }),
      )

      expect(await screen.findByText(translate("en", errorKey))).toBeInTheDocument()
      expect(renderQr).not.toHaveBeenCalled()
      expect(screen.queryByRole("img")).toBeNull()
    },
  )

  it("is absent when ineligible and requests no camera on mount or dialog open", async () => {
    const { rerender } = render(
      <LanguageProvider initialLanguage="en">
        <FeatureSupportProvider
          features={{
            webCrypto: true,
            indexedDb: true,
            camera: true,
            serviceWorker: true,
          }}
        >
          <OnlineRelay eligible={false} />
        </FeatureSupportProvider>
      </LanguageProvider>,
    )
    expect(
      screen.queryByText(translate("en", "relay.card.title")),
    ).not.toBeInTheDocument()
    expect(scanStart).not.toHaveBeenCalled()

    rerender(
      <LanguageProvider initialLanguage="en">
        <FeatureSupportProvider
          features={{
            webCrypto: true,
            indexedDb: true,
            camera: true,
            serviceWorker: true,
          }}
        >
          <OnlineRelay eligible onSessionAcquire={acquireRelayLease} />
        </FeatureSupportProvider>
      </LanguageProvider>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(
      screen.getByLabelText(translate("en", "relay.capture.video.ariaLabel")),
    ).toHaveAttribute("autoplay")
    expect(scanStart).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    expect(scanStart).toHaveBeenCalledOnce()
  })

  it("keeps scanning after a mismatch and emits exact sorted text", async () => {
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    const [first, second, ...later] = pqPayloads()
    const hostile = payload(0, {
      transferId: new Uint8Array(16).fill(0x66),
    })

    act(() => scanText?.(second!))
    act(() => scanText?.(second!))
    act(() => scanText?.(hostile))
    expect(screen.getByText(translate("en", "relay.error.mismatch"))).toBeInTheDocument()
    for (const original of [first!, ...later]) act(() => scanText?.(original))

    const output = screen.getByLabelText("Relay text")
    expect(output).toHaveValue(pqPayloads().join("\n"))
    expect(scanStop).toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Copy relay text" }))
    expect(copyText).toHaveBeenCalledWith(pqPayloads().join("\n"))
  })

  it("completes capture from one sym-message frame and copies exactly that frame", async () => {
    const user = userEvent.setup()
    renderRelay()
    await startCapture(user)

    const original = symPayload()
    act(() => scanText?.(original))

    const output = await screen.findByLabelText(
      translate("en", "relay.capture.output.label"),
    )
    expect(output).toHaveValue(original)
    expect(scanStop).toHaveBeenCalled()

    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.capture.copy") }),
    )
    expect(copyText).toHaveBeenCalledWith(original)
  })

  it.each(["close", "pagehide"] as const)(
    "keeps an old text-copy failure out of the capture session opened after %s",
    async (boundary) => {
      const copy = deferred<void>()
      copyText.mockReturnValueOnce(copy.promise)
      renderRelay()
      const user = userEvent.setup()
      await startCapture(user)
      act(() => scanText?.(symPayload()))
      await user.click(
        await screen.findByRole("button", {
          name: translate("en", "relay.capture.copy"),
        }),
      )
      expect(copyText).toHaveBeenCalledWith(symPayload())

      if (boundary === "close") await user.keyboard("{Escape}")
      else act(() => window.dispatchEvent(new Event("pagehide")))
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
      await startCapture(user)
      const current = screen.getByRole("dialog", {
        name: translate("en", "relay.capture.title"),
      })

      await act(async () => {
        copy.reject(new Error("old clipboard denied"))
        await copy.promise.catch(() => undefined)
      })

      expect(current).toBeInTheDocument()
      expect(
        within(current).queryByText(translate("en", "relay.error.copy")),
      ).not.toBeInTheDocument()
      expect(
        within(current).getByRole("button", {
          name: translate("en", "relay.capture.cameraActive"),
        }),
      ).toBeDisabled()
    },
  )

  it("shows a deferred text-copy failure in its current capture session", async () => {
    const copy = deferred<void>()
    copyText.mockReturnValueOnce(copy.promise)
    renderRelay()
    const user = userEvent.setup()
    await startCapture(user)
    const original = symPayload()
    act(() => scanText?.(original))
    await user.click(
      await screen.findByRole("button", {
        name: translate("en", "relay.capture.copy"),
      }),
    )

    await act(async () => {
      copy.reject(new Error("current clipboard denied"))
      await copy.promise.catch(() => undefined)
    })

    expect(
      await screen.findByText(translate("en", "relay.error.copy")),
    ).toBeInTheDocument()
    expect(screen.getByLabelText("Relay text")).toHaveValue(original)
    expect(document.body).not.toHaveTextContent("current clipboard denied")
  })

  it("refuses a sym-message frame after a PQ frame without discarding progress", async () => {
    const user = userEvent.setup()
    renderRelay()
    await startCapture(user)

    act(() => scanText?.(payload(0)))
    await screen.findByText(
      translate("en", "relay.capture.progress", { collected: 1, total: 17 }),
    )
    act(() => scanText?.(symPayload()))

    expect(
      await screen.findByText(translate("en", "relay.error.mismatch")),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        translate("en", "relay.capture.progress", { collected: 1, total: 17 }),
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText(translate("en", "relay.capture.output.label")),
    ).toBeNull()
  })

  it.each([OCM1_MESSAGE_33, OCM1_MESSAGE_44])(
    "refuses retired OCM1 capture as a foreign prefix and offers no output",
    async (legacy) => {
      const user = userEvent.setup()
      renderRelay()
      await startCapture(user)

      act(() => scanText?.(legacy))

      expect(
        await screen.findByText(translate("en", "relay.error.prefix")),
      ).toBeInTheDocument()
      expect(
        screen.queryByLabelText(translate("en", "relay.capture.output.label")),
      ).toBeNull()
      expect(copyText).not.toHaveBeenCalled()
      expect(scanStop).not.toHaveBeenCalled()
    },
  )

  it.each(["pq-message-v3", "sym-message"] as const)(
    "refuses a completed invalid %s capture and produces no output",
    async (artifactType) => {
      const user = userEvent.setup()
      renderRelay()
      await startCapture(user)

      for (const original of invalidMessagePayloads(artifactType)) {
        act(() => scanText?.(original))
      }

      expect(
        await screen.findByText(translate("en", "relay.error.invalidFrame")),
      ).toBeInTheDocument()
      expect(
        screen.queryByLabelText(translate("en", "relay.capture.output.label")),
      ).toBeNull()
      expect(copyText).not.toHaveBeenCalled()
      expect(scanStop).not.toHaveBeenCalled()
    },
  )

  it("clears captured frame state when the session ends", async () => {
    const user = userEvent.setup()
    renderRelay()
    await startCapture(user)

    act(() => scanText?.(symPayload()))
    await screen.findByLabelText(translate("en", "relay.capture.output.label"))

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"))
    })

    await waitFor(() =>
      expect(
        screen.queryByLabelText(translate("en", "relay.capture.output.label")),
      ).toBeNull(),
    )
  })

  it.each([
    ["OCA2", "OCA2:AA", translate("en", "relay.error.prefix")],
    ["OCM2", "OCM2:AA", translate("en", "relay.error.prefix")],
    ["OCK2", "OCK2:AA", translate("en", "relay.error.prefix")],
    ["retired OCP2", "OCP2:AA", translate("en", "relay.error.prefix")],
    ["retired OCS2", "OCS2:AA", translate("en", "relay.error.prefix")],
    ["OCI2", "OCI2:AA", translate("en", "relay.error.prefix")],
    ["OCM1-after-frames", OCM1_MESSAGE_33, translate("en", "relay.error.prefix")],
    ["sym-message", symPayload(), translate("en", "relay.error.mismatch")],
    ["foreign", "https://example.invalid/", translate("en", "relay.error.prefix")],
    [
      "symmetric-key",
      wrongOuterPayload("symmetric-key"),
      translate("en", "relay.error.outerType"),
    ],
    [
      "pq-public-identity-v3",
      wrongOuterPayload("pq-public-identity-v3"),
      translate("en", "relay.error.outerType"),
    ],
    [
      "retired pq-message",
      wrongOuterPayload("pq-message"),
      translate("en", "relay.error.invalidFrame"),
    ],
    [
      "retired pq-public-identity",
      wrongOuterPayload("pq-public-identity"),
      translate("en", "relay.error.invalidFrame"),
    ],
    [
      "encrypted-seed-backup",
      wrongOuterPayload("encrypted-seed-backup"),
      translate("en", "relay.error.invalidFrame"),
    ],
  ])(
    "shows a fixed %s rejection without changing accepted capture progress",
    async (_label, hostile, expectedError) => {
      renderRelay()
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: "QR → Text" }))
      await user.click(screen.getByRole("button", { name: "Start camera" }))
      act(() => scanText?.(payload(0)))
      act(() => scanText?.(hostile))

      expect(screen.getByText(expectedError)).toBeInTheDocument()
      expect(screen.getByText("1 / 17 frames collected")).toBeInTheDocument()
      expect(scanStop).not.toHaveBeenCalled()
      expect(
        screen.queryByLabelText(translate("en", "relay.capture.output.label")),
      ).toBeNull()
      expect(copyText).not.toHaveBeenCalled()

      for (const original of pqPayloads().slice(1)) act(() => scanText?.(original))
      expect(
        await screen.findByLabelText(translate("en", "relay.capture.output.label")),
      ).toHaveValue(pqPayloads().join("\n"))
    },
  )

  it.each(["close", "pagehide", "hidden", "unmount"] as const)(
    "aborts startup and stops a live camera on %s",
    async (event) => {
      const rendered = renderRelay()
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: "QR → Text" }))
      await user.click(screen.getByRole("button", { name: "Start camera" }))
      await waitFor(() => expect(scanStart).toHaveBeenCalledOnce())
      await waitFor(() => expect(scanStop).not.toHaveBeenCalled())

      if (event === "close") {
        await user.click(screen.getByRole("button", { name: "Close" }))
      } else if (event === "pagehide") {
        act(() => window.dispatchEvent(new Event("pagehide")))
      } else if (event === "hidden") {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        })
        act(() => document.dispatchEvent(new Event("visibilitychange")))
      } else {
        rendered.unmount()
      }

      expect(scanSignal?.aborted).toBe(true)
      expect(scanStop).toHaveBeenCalled()
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      })
    },
  )

  it("aborts a pending camera acquisition on close", async () => {
    scanStart.mockImplementationOnce(
      (
        _video: HTMLVideoElement,
        _onText: (text: string) => void,
        _onError: (error: import("@/crypto/errors").AppError) => void,
        options?: { signal?: AbortSignal },
      ) => {
        scanSignal = options?.signal
        return new Promise(() => undefined)
      },
    )
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await user.click(screen.getByRole("button", { name: "Close" }))
    expect(scanSignal?.aborted).toBe(true)
    expect(scanStop).not.toHaveBeenCalled()
  })

  it("ends a live session on a terminal camera error", async () => {
    const { AppError } = await import("@/crypto/errors")
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    act(() => scanFailure?.(new AppError("CAMERA_NOT_AVAILABLE")))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByText("The camera is unavailable.")).toBeInTheDocument()
    expect(scanSignal?.aborted).toBe(true)
    expect(scanStop).toHaveBeenCalled()
  })

  it("starts empty after a persisted BFCache pageshow and never reacquires automatically", async () => {
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    const callsBeforePageShow = scanStart.mock.calls.length
    act(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(scanStart).toHaveBeenCalledTimes(callsBeforePageShow)
    expect(scanStop).toHaveBeenCalled()
  })

  it("stops a live camera through the peer boundary before its barrier", async () => {
    let boundary:
      | ((reason: import("@/app/boot/boot-controller").RelaySessionEndReason) => void)
      | undefined
    const order: string[] = []
    scanStop.mockImplementationOnce(() => {
      order.push("camera-stop")
    })
    renderRelay({
      registerRelaySessionEndHandler(handler) {
        boundary = handler
        return () => {
          boundary = undefined
        }
      },
    })
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    act(() => {
      boundary?.("peer-wipe")
      order.push("barrier")
    })
    expect(scanSignal?.aborted).toBe(true)
    expect(scanStop).toHaveBeenCalled()
    expect(order).toEqual(["camera-stop", "barrier"])
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("aborts pending camera startup through the local boundary before its barrier", async () => {
    let boundary:
      | ((reason: import("@/app/boot/boot-controller").RelaySessionEndReason) => void)
      | undefined
    const order: string[] = []
    scanStart.mockImplementationOnce(
      (
        _video: HTMLVideoElement,
        _onText: (text: string) => void,
        _onError: (error: import("@/crypto/errors").AppError) => void,
        options?: { signal?: AbortSignal },
      ) => {
        scanSignal = options?.signal
        scanSignal?.addEventListener("abort", () => order.push("camera-abort"), {
          once: true,
        })
        return new Promise(() => undefined)
      },
    )
    renderRelay({
      registerRelaySessionEndHandler(handler) {
        boundary = handler
        return () => {
          boundary = undefined
        }
      },
    })
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))

    act(() => {
      boundary?.("local-wipe")
      order.push("barrier")
    })

    expect(scanSignal?.aborted).toBe(true)
    expect(order).toEqual(["camera-abort", "barrier"])
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it.each(["local-wipe", "peer-wipe"] as const)(
    "stops the settled scanner handoff through the %s boundary before its barrier",
    async (reason) => {
      let boundary:
        | ((reason: import("@/app/boot/boot-controller").RelaySessionEndReason) => void)
        | undefined
      let settleStartup: (() => void) | undefined
      const order: string[] = []
      scanStart.mockImplementationOnce(
        async (
          _video: HTMLVideoElement,
          _onText: (text: string) => void,
          _onError: (error: import("@/crypto/errors").AppError) => void,
          options?: { signal?: AbortSignal },
        ) => {
          scanSignal = options?.signal
          let stopped = false
          const handle = {
            stop() {
              if (stopped) return
              stopped = true
              scanSignal?.removeEventListener("abort", onAbort)
              scanStop()
              order.push("handle-stop")
            },
          }
          const onAbort = () => handle.stop()
          scanSignal?.addEventListener("abort", onAbort, { once: true })
          await new Promise<void>((resolve) => {
            settleStartup = resolve
          })
          return handle
        },
      )
      renderRelay({
        registerRelaySessionEndHandler(handler) {
          boundary = handler
          return () => {
            boundary = undefined
          }
        },
      })
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: "QR → Text" }))
      await user.click(screen.getByRole("button", { name: "Start camera" }))
      expect(settleStartup).toBeDefined()

      await act(async () => {
        // Resolving the scanner's inner await queues its return. Queuing the boundary
        // next puts it ahead of OnlineRelay's `.then`, which that return queues later.
        settleStartup?.()
        await new Promise<void>((resolve) => {
          queueMicrotask(() => {
            boundary?.(reason)
            order.push("barrier")
            resolve()
          })
        })
      })

      expect(scanSignal?.aborted).toBe(true)
      expect(scanStop).toHaveBeenCalledOnce()
      expect(order).toEqual(["handle-stop", "barrier"])
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    },
  )

  it("stops both camera paths synchronously on eligibility loss", async () => {
    const rendered = renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "QR → Text" }))
    await user.click(screen.getByRole("button", { name: "Start camera" }))

    rendered.rerender(relayElement({ eligible: false }))

    expect(scanSignal?.aborted).toBe(true)
    expect(scanStop).toHaveBeenCalled()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("clears capture state at the fixed transfer timeout", async () => {
    vi.useFakeTimers()
    renderRelay()
    act(() => {
      screen.getByRole("button", { name: "QR → Text" }).click()
    })
    await act(async () => undefined)
    act(() => {
      screen.getByRole("button", { name: "Start camera" }).click()
    })
    await act(async () => undefined)
    act(() => scanText?.(payload(0)))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSFER_TIMEOUT_MINUTES_DEFAULT * 60_000)
    })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByText(translate("en", "relay.error.timeout"))).toBeInTheDocument()
    expect(scanStop).toHaveBeenCalled()
  })

  it.each(["QR → Text", "QR → QR", "Text → QR"] as const)(
    "expires an idle %s session ten minutes after admission and unblocks a sensitive writer",
    async (mode) => {
      vi.useFakeTimers()
      const admission = deferred<RelayLease | null>()
      const lease = await acquireRelayLease()
      expect(lease).not.toBeNull()
      const sensitiveStore = new Map<string, string>()
      const writeSensitiveStore = () =>
        withSensitiveWriteLock(async () => {
          sensitiveStore.set("key", "written")
        })
      let writer: Promise<void> | undefined
      const rendered = renderRelay({ onSessionAcquire: () => admission.promise })
      try {
        await clickRelayButton(mode)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2 * 60_000)
        })
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
        await act(async () => {
          admission.resolve(lease)
          await admission.promise
        })
        expect(screen.getByRole("dialog")).toBeVisible()

        writer = writeSensitiveStore()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(599_999)
        })
        expect(sensitiveStore.has("key")).toBe(false)
        expect(screen.getByRole("dialog")).toBeVisible()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1)
        })
        expect.soft(sensitiveStore.get("key")).toBe("written")
        expect.soft(screen.queryByRole("dialog")).not.toBeInTheDocument()
        expect.soft(screen.queryByText(translate("en", "relay.error.timeout"))).toBeVisible()
      } finally {
        rendered.unmount()
        lease?.release()
        admission.resolve(null)
        await writer
      }
    },
  )

  it.each([
    { mode: "QR → Text", input: OCM1_MESSAGE_33, error: "relay.error.prefix" },
    { mode: "QR → QR", input: payload(0), error: "relay.error.multiFrame" },
    { mode: "Text → QR", input: OCM1_MESSAGE_33, error: "relay.error.prefix" },
  ] as const)(
    "does not extend the admission deadline after rejected input in $mode",
    async ({ mode, input, error }) => {
      vi.useFakeTimers()
      renderRelay()
      await clickRelayButton(mode)
      if (mode !== "Text → QR") {
        await clickRelayButton("Start camera")
        expect(scanText).not.toBeNull()
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9 * 60_000)
      })
      if (mode === "Text → QR") {
        fireEvent.change(screen.getByLabelText("Relay text"), { target: { value: input } })
        await clickRelayButton("Show QR")
      } else act(() => scanText?.(input))
      expect(screen.getByText(translate("en", error))).toBeVisible()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(59_999)
      })
      expect(screen.getByRole("dialog")).toBeVisible()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect.soft(screen.queryByRole("dialog")).not.toBeInTheDocument()
      expect.soft(screen.queryByText(translate("en", "relay.error.timeout"))).toBeVisible()
    },
  )

  it.each(["QR → Text", "QR → QR", "Text → QR"] as const)(
    "does not extend the admission deadline for a late first valid frame in %s",
    async (mode) => {
      vi.useFakeTimers()
      renderRelay()
      await clickRelayButton(mode)
      if (mode !== "Text → QR") {
        await clickRelayButton("Start camera")
        expect(scanText).not.toBeNull()
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9 * 60_000)
      })
      if (mode === "Text → QR") {
        fireEvent.change(screen.getByLabelText("Relay text"), { target: { value: symPayload() } })
        await clickRelayButton("Show QR")
      } else await act(async () => scanText?.(symPayload()))
      if (mode === "QR → Text") {
        expect(screen.getByLabelText("Relay text")).toHaveValue(symPayload())
      } else expect(screen.getByRole("img")).toBeVisible()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(59_999)
      })
      expect(screen.getByRole("dialog")).toBeVisible()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect.soft(screen.queryByRole("dialog")).not.toBeInTheDocument()
      expect.soft(screen.queryByText(translate("en", "relay.error.timeout"))).toBeVisible()
    },
  )

  it("gives a reopened session a fresh deadline without firing the prior timer", async () => {
    vi.useFakeTimers()
    renderRelay()
    await clickRelayButton("QR → Text")
    await clickRelayButton("Start camera")
    expect(scanText).not.toBeNull()
    act(() => scanText?.(payload(0)))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    })
    await clickRelayButton("Close")
    await clickRelayButton("Text → QR")
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    })
    expect(screen.getByRole("dialog")).toBeVisible()
    expect(screen.queryByText(translate("en", "relay.error.timeout"))).not.toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299_999)
    })
    expect(screen.getByRole("dialog")).toBeVisible()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect.soft(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect.soft(screen.queryByText(translate("en", "relay.error.timeout"))).toBeVisible()
  })

  it.each(["resolve", "reject"] as const)(
    "aborts playback preparation at the admission deadline and ignores its late %s",
    async (outcome) => {
      vi.useFakeTimers()
      const pending = deferred<string>()
      const original = symPayload()
      deferPreflight(pending, original)
      const preparation = vi.spyOn(relayPlayback, "prepareRelayPlayback")
      const rendered = renderRelay()
      try {
        await clickRelayButton("Text → QR")
        await act(async () => {
          await vi.advanceTimersByTimeAsync(9 * 60_000)
        })
        fireEvent.change(screen.getByLabelText("Relay text"), { target: { value: original } })
        await clickRelayButton("Show QR")
        const signal = preparation.mock.calls[0]?.[1]
        const completion: ReturnType<typeof relayPlayback.prepareRelayPlayback> =
          preparation.mock.results[0]?.value
        expect(signal?.aborted).toBe(false)
        expect(screen.queryByRole("img")).not.toBeInTheDocument()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(59_999)
        })
        expect(signal?.aborted).toBe(false)
        expect(screen.getByRole("dialog")).toBeVisible()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1)
        })
        expect.soft(signal?.aborted).toBe(true)
        expect.soft(screen.queryByRole("dialog")).not.toBeInTheDocument()
        await act(async () => {
          if (outcome === "resolve") pending.resolve(dataUrl(original))
          else pending.reject(new Error("late playback render failure"))
          await completion
        })
        expect.soft(screen.queryByRole("img")).not.toBeInTheDocument()
        expect.soft(screen.queryByText(translate("en", "errors.QR_TOO_LARGE"))).not.toBeInTheDocument()
        expect.soft(screen.queryByText(translate("en", "relay.error.timeout"))).toBeVisible()
      } finally {
        rendered.unmount()
        pending.resolve(dataUrl(original))
      }
    },
  )

  it("shows the QR → QR usage hint on the relay card", () => {
    renderRelay()
    expect(screen.getByText(translate("en", "relay.image.hint"))).toBeInTheDocument()
  })

  it("keeps the three relay actions in the required responsive grid order", () => {
    renderRelay()
    const capture = screen.getByRole("button", {
      name: translate("en", "relay.capture.open"),
    })
    const playback = screen.getByRole("button", {
      name: translate("en", "relay.playback.open"),
    })
    const image = screen.getByRole("button", {
      name: translate("en", "relay.image.open"),
    })
    const actionGrid = capture.parentElement
    if (actionGrid === null) throw new Error("relay action grid is missing")

    expect(actionGrid).toHaveClass("sm:grid-cols-3")
    expect(within(actionGrid).getAllByRole("button")).toEqual([capture, playback, image])
  })

  it("shows the QR → QR dialog description", async () => {
    renderRelay()
    const user = userEvent.setup()

    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.image.open") }),
    )

    const dialog = await screen.findByRole("dialog", {
      name: translate("en", "relay.image.title"),
    })
    expect(
      within(dialog).getByText(translate("en", "relay.image.description")),
    ).toBeInTheDocument()
  })

  it("rejects a multi-frame message in QR → QR mode and stops the camera", async () => {
    const user = userEvent.setup()
    renderRelay()
    await startImageCapture(user)

    act(() => scanText?.(payload(0)))

    expect(
      screen.getByText(translate("en", "relay.error.multiFrame")),
    ).toBeInTheDocument()
    expect(scanStop).toHaveBeenCalled()
    expect(renderQr).not.toHaveBeenCalled()
  })

  it("renders a copyable QR image from one sym-message frame", async () => {
    const user = userEvent.setup()
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    renderRelay()
    await startImageCapture(user)

    const original = symPayload()
    act(() => scanText?.(original))

    const image = await screen.findByRole("img", {
      name: translate("en", "relay.image.alt"),
    })
    expect(image).toHaveAttribute("src", dataUrl("relay-image"))
    expect(renderQr).toHaveBeenCalledWith(original, {
      ecLevel: "Q",
      size: env.qrRenderSize,
    })
    expect(scanStop).toHaveBeenCalled()
    expect(
      screen.getByText(translate("en", "relay.image.copyWarning")),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.image.copy") }),
    )
    expect(copyImage).toHaveBeenCalledWith(dataUrl("relay-image"))
  })

  it("shows the screen-capture warning beside a rendered QR image", async () => {
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)

    act(() => scanText?.(symPayload()))

    await screen.findByRole("img", {
      name: translate("en", "relay.image.alt"),
    })
    expect(
      screen.getByText(translate("en", "relay.playback.screenCaptureWarning")),
    ).toBeInTheDocument()
  })

  it("surfaces a copy failure as relay.error.copyImage", async () => {
    const user = userEvent.setup()
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    copyImage.mockRejectedValueOnce(new Error("denied"))
    renderRelay()
    await startImageCapture(user)

    act(() => scanText?.(symPayload()))
    await user.click(
      await screen.findByRole("button", {
        name: translate("en", "relay.image.copy"),
      }),
    )

    expect(
      await screen.findByText(translate("en", "relay.error.copyImage")),
    ).toBeInTheDocument()
  })

  it("ends the session with QR_TOO_LARGE when the image render fails", async () => {
    const user = userEvent.setup()
    renderQr.mockRejectedValue(new AppError("QR_TOO_LARGE"))
    renderRelay()
    await startImageCapture(user)

    act(() => scanText?.(symPayload()))

    expect(
      await screen.findByText(translate("en", "errors.QR_TOO_LARGE")),
    ).toBeInTheDocument()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })

  it("warms the idle reader when QR → QR opens and gates the camera on readiness", async () => {
    // Mirror the existing "does not pull the reader before the user opens
    // capture" test body exactly — same deferred warm-up, same assertions —
    // with the opening click on relay.image.open instead of relay.capture.open.
    readerModuleState.mockReturnValue("idle")
    const preparation = deferred<void>()
    warmQrReader.mockReturnValue(preparation.promise)
    renderRelay()
    const user = userEvent.setup()

    expect(warmQrReader).not.toHaveBeenCalled()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.image.open") }),
    )
    expect(warmQrReader).toHaveBeenCalled()
    const start = await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    })
    expect(start).toBeDisabled()

    readerModuleState.mockReturnValue("ready")
    act(() => preparation.resolve())
    await waitFor(() => expect(start).toBeEnabled())
  })

  it("locks a same-turn Start attempt while the image render is in flight", async () => {
    const pending = deferred<string>()
    renderQr.mockReturnValue(pending.promise)
    renderRelay()
    const user = userEvent.setup()
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.image.open") }),
    )

    const start = await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    })
    expect(start).toBeEnabled()
    act(() => {
      start.click()
      scanText?.(symPayload())
      start.click()
    })

    expect(start).toBeDisabled()
    expect(scanStart).toHaveBeenCalledOnce()

    act(() => pending.resolve(dataUrl("relay-image")))
    expect(
      await screen.findByRole("img", { name: translate("en", "relay.image.alt") }),
    ).toHaveAttribute("src", dataUrl("relay-image"))
    expect(renderQr).toHaveBeenCalledOnce()
  })

  it("keeps Start camera disabled after the rendered image commits", async () => {
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)

    act(() => scanText?.(symPayload()))
    await screen.findByRole("img", { name: translate("en", "relay.image.alt") })

    expect(
      screen.getByRole("button", {
        name: translate("en", "relay.capture.startCamera"),
      }),
    ).toBeDisabled()
  })

  it("clears the rendered image when the session ends", async () => {
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)
    act(() => scanText?.(symPayload()))
    await screen.findByRole("img", { name: translate("en", "relay.image.alt") })

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.capture.open") }),
    )
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(
      screen.queryByRole("img", { name: translate("en", "relay.image.alt") }),
    ).not.toBeInTheDocument()
  })

  it("releases the image completion lock when the session ends", async () => {
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)
    act(() => scanText?.(symPayload()))
    await screen.findByRole("img", { name: translate("en", "relay.image.alt") })

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.image.open") }),
    )
    const start = await screen.findByRole("button", {
      name: translate("en", "relay.capture.startCamera"),
    })
    expect(start).toBeEnabled()

    await user.click(start)
    await waitFor(() => expect(scanStart).toHaveBeenCalledTimes(2))
  })

  it("drops a late image render after the session ended", async () => {
    const pending = deferred<string>()
    renderQr.mockReturnValue(pending.promise)
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)
    act(() => scanText?.(symPayload()))

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.capture.open") }),
    )
    expect(
      await screen.findByRole("button", {
        name: translate("en", "relay.capture.startCamera"),
      }),
    ).toBeEnabled()

    await act(async () => {
      pending.resolve(dataUrl("late-image"))
      await pending.promise
    })
    expect(
      screen.queryByRole("img", { name: translate("en", "relay.image.alt") }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("dialog", { name: translate("en", "relay.capture.title") }),
    ).toBeInTheDocument()
  })

  it("drops a late image render rejection after the session ended", async () => {
    const pending = deferred<string>()
    void pending.promise.catch(() => undefined)
    renderQr.mockReturnValue(pending.promise)
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)
    act(() => scanText?.(symPayload()))

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(
      screen.getByRole("button", { name: translate("en", "relay.capture.open") }),
    )
    expect(
      await screen.findByRole("button", {
        name: translate("en", "relay.capture.startCamera"),
      }),
    ).toBeEnabled()

    await act(async () => {
      pending.reject(new Error("late render failure"))
      await pending.promise.catch(() => undefined)
    })
    expect(
      screen.queryByText(translate("en", "errors.QR_TOO_LARGE")),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("dialog", { name: translate("en", "relay.capture.title") }),
    ).toBeInTheDocument()
  })

  it("disables QR → QR without a camera, like QR → Text", () => {
    render(
      <LanguageProvider initialLanguage="en">
        <FeatureSupportProvider
          features={{
            webCrypto: true,
            indexedDb: true,
            camera: false,
            serviceWorker: true,
          }}
        >
          <OnlineRelay eligible />
        </FeatureSupportProvider>
      </LanguageProvider>,
    )
    expect(
      screen.getByRole("button", { name: translate("en", "relay.image.open") }),
    ).toBeDisabled()
    expect(
      screen.getByRole("button", { name: translate("en", "relay.playback.open") }),
    ).toBeEnabled()
  })

  it("keeps the transfer timeout armed after a multi-frame rejection", async () => {
    // Mirrors "clears capture state at the fixed transfer timeout" (fake
    // timers, .click() inside act) — same conventions, image mode.
    vi.useFakeTimers()
    renderRelay()
    act(() => {
      screen.getByRole("button", { name: "QR → QR" }).click()
    })
    await act(async () => undefined)
    act(() => {
      screen.getByRole("button", { name: "Start camera" }).click()
    })
    await act(async () => undefined)
    act(() => scanText?.(payload(0)))
    expect(
      screen.getByText(translate("en", "relay.error.multiFrame")),
    ).toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TRANSFER_TIMEOUT_MINUTES_DEFAULT * 60_000)
    })
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.getByText(translate("en", "relay.error.timeout"))).toBeInTheDocument()
  })

  it("keeps a late copy rejection out of a newer image session", async () => {
    renderQr.mockResolvedValue(dataUrl("relay-image"))
    const copyGate = deferred<void>()
    copyImage.mockReturnValue(copyGate.promise)
    renderRelay()
    const user = userEvent.setup()
    await startImageCapture(user)
    act(() => scanText?.(symPayload()))
    await user.click(
      await screen.findByRole("button", {
        name: translate("en", "relay.image.copy"),
      }),
    )

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    await startImageCapture(user)
    const newerDialog = screen.getByRole("dialog", {
      name: translate("en", "relay.image.title"),
    })
    expect(
      within(newerDialog).getByRole("button", {
        name: translate("en", "relay.capture.cameraActive"),
      }),
    ).toBeDisabled()

    await act(async () => {
      copyGate.reject(new Error("denied"))
      await copyGate.promise.catch(() => undefined)
    })
    expect(
      screen.queryByText(translate("en", "relay.error.copyImage")),
    ).not.toBeInTheDocument()
  })

  it("keeps a newer playback when an older render succeeds afterward", async () => {
    const olderRender = deferred<string>()
    const newerRender = deferred<string>()
    const [olderFirst, olderRest] = playbackPayloads(0x31)
    const [newerFirst, newerRest] = playbackPayloads(0x32)
    deferPreflight(olderRender, olderFirst)
    deferPreflight(newerRender, newerFirst)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    const input = screen.getByLabelText("Relay text")

    await enterRelayText(user, input, `${olderFirst}\n${olderRest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    expect(renderQr).toHaveBeenCalledWith(olderFirst, expect.anything())
    await user.clear(input)
    await enterRelayText(user, input, `${newerFirst}\n${newerRest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    expect(renderQr).toHaveBeenCalledWith(newerFirst, expect.anything())

    await act(async () => {
      newerRender.resolve("newer-preflight")
      await newerRender.promise
    })
    expect(await screen.findByRole("img")).toHaveAttribute("src", dataUrl(newerFirst))

    await act(async () => {
      olderRender.resolve("older-preflight")
      await olderRender.promise
    })
    expect(screen.getByRole("img")).toHaveAttribute("src", dataUrl(newerFirst))
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })

  it("keeps a newer playback when an older render rejects afterward", async () => {
    const olderRender = deferred<string>()
    const newerRender = deferred<string>()
    const [olderFirst, olderRest] = playbackPayloads(0x41)
    const [newerFirst, newerRest] = playbackPayloads(0x42)
    deferPreflight(olderRender, olderFirst)
    deferPreflight(newerRender, newerFirst)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    const input = screen.getByLabelText("Relay text")

    await enterRelayText(user, input, `${olderFirst}\n${olderRest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    await user.clear(input)
    await enterRelayText(user, input, `${newerFirst}\n${newerRest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )

    await act(async () => {
      newerRender.resolve("newer-preflight")
      await newerRender.promise
    })
    expect(await screen.findByRole("img")).toHaveAttribute("src", dataUrl(newerFirst))

    await act(async () => {
      olderRender.reject(new Error("stale render failure"))
      await olderRender.promise.catch(() => undefined)
    })
    expect(screen.getByRole("img")).toHaveAttribute("src", dataUrl(newerFirst))
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(
      screen.queryByText(
        "There is too much data to generate a QR code at this error-correction level.",
      ),
    ).not.toBeInTheDocument()
  })

  it("invalidates a pending playback render when the textarea is replaced", async () => {
    const pendingRender = deferred<string>()
    const [first, rest] = playbackPayloads(0x51)
    deferPreflight(pendingRender, first)
    const [replacementFirst, replacementRest] = playbackPayloads(0x52)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    const input = screen.getByLabelText("Relay text")

    await enterRelayText(user, input, `${first}\n${rest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    await user.clear(input)
    await enterRelayText(user, input, `${replacementFirst}\n${replacementRest}`)
    await act(async () => {
      pendingRender.resolve("stale-preflight")
      await pendingRender.promise
    })

    expect(screen.queryByRole("img")).not.toBeInTheDocument()
    expect(
      screen.queryByText("This relay provides no app file-download controls."),
    ).not.toBeInTheDocument()
    expect(screen.getByRole("dialog")).toBeInTheDocument()
  })

  it("ignores an old render rejection after closing and reopening playback", async () => {
    const closingRender = deferred<string>()
    const reopenedRender = deferred<string>()
    const [closingFirst, closingRest] = playbackPayloads(0x61)
    const [reopenedFirst, reopenedRest] = playbackPayloads(0x62)
    deferPreflight(closingRender, closingFirst)
    deferPreflight(reopenedRender, reopenedFirst)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      `${closingFirst}\n${closingRest}`,
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    await user.click(screen.getByRole("button", { name: "Close" }))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      `${reopenedFirst}\n${reopenedRest}`,
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    await act(async () => {
      reopenedRender.resolve("reopened-preflight")
      await reopenedRender.promise
    })
    expect(await screen.findByRole("img")).toHaveAttribute("src", dataUrl(reopenedFirst))

    await act(async () => {
      closingRender.reject(new Error("closed render failure"))
      await closingRender.promise.catch(() => undefined)
    })
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("img")).toHaveAttribute("src", dataUrl(reopenedFirst))
    expect(
      screen.queryByText(
        "There is too much data to generate a QR code at this error-correction level.",
      ),
    ).not.toBeInTheDocument()
  })

  it("ignores a deferred render rejection after pagehide", async () => {
    const pendingRender = deferred<string>()
    const [first, rest] = playbackPayloads(0x71)
    deferPreflight(pendingRender, first)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(user, screen.getByLabelText("Relay text"), `${first}\n${rest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )

    act(() => window.dispatchEvent(new Event("pagehide")))
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    await act(async () => {
      pendingRender.reject(new Error("pagehide render failure"))
      await pendingRender.promise.catch(() => undefined)
    })

    expect(
      screen.queryByText(
        "There is too much data to generate a QR code at this error-correction level.",
      ),
    ).not.toBeInTheDocument()
    expect(screen.getByText(translate("en", "relay.card.title"))).toBeInTheDocument()
  })

  it("ignores a deferred render rejection after eligibility loss", async () => {
    const pendingRender = deferred<string>()
    const [first, rest] = playbackPayloads(0x81)
    deferPreflight(pendingRender, first)
    const rendered = renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(user, screen.getByLabelText("Relay text"), `${first}\n${rest}`)
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )

    rendered.rerender(relayElement({ eligible: false }))
    expect(
      screen.queryByText(translate("en", "relay.card.title")),
    ).not.toBeInTheDocument()
    await act(async () => {
      pendingRender.reject(new Error("ineligible render failure"))
      await pendingRender.promise.catch(() => undefined)
    })
    rendered.rerender(relayElement({ eligible: true }))

    expect(screen.getByText(translate("en", "relay.card.title"))).toBeInTheDocument()
    expect(
      screen.queryByText(
        "There is too much data to generate a QR code at this error-correction level.",
      ),
    ).not.toBeInTheDocument()
  })

  it.each([
    "input replacement",
    "close",
    "pagehide",
    "hidden",
    "unmount",
    "eligibility loss",
    "session-end boundary",
  ] as const)(
    "aborts playback preparation on %s and publishes no late output",
    async (boundary) => {
      const pending = deferred<string>()
      const [first, rest] = playbackPayloads(0x91)
      deferPreflight(pending, first)
      const preparation = vi.spyOn(relayPlayback, "prepareRelayPlayback")
      let endSession: (() => void) | undefined
      const rendered = renderRelay({
        registerRelaySessionEndHandler(handler) {
          endSession = () => handler("eligibility-loss")
          return () => {
            endSession = undefined
          }
        },
      })
      const user = userEvent.setup()
      await user.click(screen.getByRole("button", { name: "Text → QR" }))
      const input = screen.getByLabelText("Relay text")
      await enterRelayText(user, input, `${first}\n${rest}`)
      await user.click(screen.getByRole("button", { name: "Show QR" }))
      const args = preparation.mock.calls[0]
      const completion: ReturnType<typeof relayPlayback.prepareRelayPlayback> =
        preparation.mock.results[0]?.value
      const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState")
      try {
        if (boundary === "input replacement") await user.clear(input)
        else if (boundary === "close") await user.keyboard("{Escape}")
        else if (boundary === "pagehide")
          act(() => window.dispatchEvent(new Event("pagehide")))
        else if (boundary === "hidden") {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          })
          act(() => document.dispatchEvent(new Event("visibilitychange")))
        } else if (boundary === "unmount") rendered.unmount()
        else if (boundary === "eligibility loss")
          rendered.rerender(relayElement({ eligible: false }))
        else act(() => endSession?.())

        expect(args?.[1]?.aborted).toBe(true)
      } finally {
        await act(async () => {
          pending.resolve(dataUrl(first))
          await completion
        })
        if (visibility) Object.defineProperty(document, "visibilityState", visibility)
        else Reflect.deleteProperty(document, "visibilityState")
      }

      expect(screen.queryByRole("img")).not.toBeInTheDocument()
      expect(
        screen.queryByText(translate("en", "errors.QR_TOO_LARGE")),
      ).not.toBeInTheDocument()
    },
  )

  it("aborts an older preparation when Show QR is pressed again without changing input", async () => {
    const pending = deferred<string>()
    const [first, rest] = playbackPayloads(0x92)
    deferPreflight(pending, first)
    const preparation = vi.spyOn(relayPlayback, "prepareRelayPlayback")
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(user, screen.getByLabelText("Relay text"), `${first}\n${rest}`)
    await user.click(screen.getByRole("button", { name: "Show QR" }))
    const olderArgs = preparation.mock.calls[0]
    const olderCompletion: ReturnType<typeof relayPlayback.prepareRelayPlayback> =
      preparation.mock.results[0]?.value
    try {
      await user.click(screen.getByRole("button", { name: "Show QR" }))
      const newerArgs = preparation.mock.calls[1]
      expect(olderArgs?.[1]?.aborted).toBe(true)
      expect(newerArgs?.[1]?.aborted).toBe(false)
      expect(newerArgs?.[1]).not.toBe(olderArgs?.[1])
      expect(await screen.findByRole("img")).toHaveAttribute("src", dataUrl(first))
    } finally {
      await act(async () => {
        pending.reject(new Error("superseded render detail"))
        await olderCompletion
      })
    }
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("img")).toHaveAttribute("src", dataUrl(first))
    expect(
      screen.queryByText(translate("en", "errors.QR_TOO_LARGE")),
    ).not.toBeInTheDocument()
  })

  it("shows no frame before a later preflight render rejects the whole set", async () => {
    const [first, rest] = playbackPayloads(0x93)
    const later = deferred<string>()
    renderQr.mockResolvedValueOnce(dataUrl(first)).mockReturnValueOnce(later.promise)
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(user, screen.getByLabelText("Relay text"), `${first}\n${rest}`)
    await user.click(screen.getByRole("button", { name: "Show QR" }))
    await waitFor(() => expect(renderQr).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole("img")).not.toBeInTheDocument()

    await act(async () => {
      later.reject(new Error("unrenderable later frame detail"))
      await later.promise.catch(() => undefined)
    })

    expect(
      await screen.findByText(translate("en", "errors.QR_TOO_LARGE")),
    ).toBeInTheDocument()
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(screen.queryByRole("img")).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent("unrenderable later frame detail")
  })

  it("accepts CRLF playback without exposing app file-download controls", async () => {
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    const originals = pqPayloads()
    const first = originals[0]!
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      `${[...originals].reverse().join("\r\n")}\r\n`,
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    expect(
      await screen.findByText("This relay provides no app file-download controls."),
    ).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull()
    expect(screen.queryByRole("button", { name: /SVG/i })).toBeNull()
    expect(decodeFramePayload(first).frameIndex).toBe(0)
  })

  it("reports missing playback indexes without changing the fixed rejection", async () => {
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      pqPayloads().slice(1).join("\n"),
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )

    expect(
      screen.getByText(
        "The frame set is incomplete. Add every missing frame before playback.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByText("Missing frames: frame 1")).toBeInTheDocument()
  })

  it("treats QR render failure as terminal and clears playback state", async () => {
    renderQr.mockRejectedValueOnce(new Error("hostile render detail"))
    renderRelay()
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "Text → QR" }))
    await enterRelayText(
      user,
      screen.getByLabelText("Relay text"),
      pqPayloads().join("\n"),
    )
    await user.click(
      screen.getByRole("button", {
        name: translate("en", "relay.playback.show"),
      }),
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(
      screen.getByText(
        "There is too much data to generate a QR code at this error-correction level.",
      ),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent("hostile render detail")
  })
})
