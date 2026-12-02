import "./helpers/module-mocks/qr-codec"
import "./helpers/module-mocks/qr-scanner"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QrScannerPanel } from "@/components/qr-scanner-panel"
import { AppError, messageFor } from "@/crypto/errors"
import { MultipartScanSession } from "@/features/multipart-scan-session"
import { LanguageProvider } from "@/i18n"
import { translate } from "@/i18n/messages"
import type { TransferState } from "@/qr/multipart/transfer-state"
import { deferred } from "../helpers/deferred"
import { multipartPayload } from "./helpers/fakes/qr-codec"
import {
  emitScannedPayload,
  scannerStop,
  startQrScan,
} from "./helpers/fakes/qr-scanner"
import { resetUi } from "./helpers/render-app"

function scanner(
  session: MultipartScanSession,
  onComplete = vi.fn(),
  language: "en" | "ja" = "en",
) {
  return (
    <QrScannerPanel
      cameraAvailable
      title={translate(language, "scanner.defaultTitle")}
      stopHint={translate(language, "scanner.stopHint.multipart")}
      multipart={{ session, onComplete }}
    />
  )
}

describe("QrScannerPanel multipart scan", () => {
  beforeEach(resetUi)
  afterEach(() => {
    vi.useRealTimers()
    resetUi()
  })

  it("uses discard as the only stop action and preserves progress across remount", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    const onComplete = vi.fn()
    const view = render(scanner(session, onComplete))
    expect(startQrScan).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())
    expect(startQrScan.mock.calls[0]?.[3]).toMatchObject({ once: false })
    expect(
      screen.queryByRole("button", { name: "Stop camera" }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Discard scan state" }),
    ).toHaveClass("w-full")
    expect(
      screen.getByText(
        "Camera images are not stored. Scanning stops when you close the dialog, discard the scan state, or leave the screen.",
      ),
    ).toBeInTheDocument()

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 2, 3)),
    )
    expect(await screen.findByText("Received 1 / 3")).toBeInTheDocument()
    expect(
      screen.getByText("Missing frames: frame 1, frame 2"),
    ).toBeInTheDocument()

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 2, 3)),
    )
    expect(screen.getByText("Received 1 / 3")).toBeInTheDocument()
    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 0, 3)),
    )
    expect(await screen.findByText("Received 2 / 3")).toBeInTheDocument()
    expect(screen.getByText("Missing frames: frame 2")).toBeInTheDocument()

    view.unmount()
    expect(scannerStop).toHaveBeenCalledOnce()
    render(scanner(session, onComplete))
    expect(screen.getByText("Received 2 / 3")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledTimes(2))
    expect(screen.getByText("Received 2 / 3")).toBeInTheDocument()

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 1, 3)),
    )
    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce())
    expect(onComplete).toHaveBeenCalledWith({
      artifactType: "pq-public-identity-v3",
      artifactBytes: Uint8Array.of(3),
    })
    expect(
      screen.getByText(
        "All required frames were received. Frame metadata, frame indexes, total length, and format are consistent.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 1, 3)),
    )
    expect(onComplete).toHaveBeenCalledOnce()
  })

  it("delivers an unclaimed complete session without starting the camera", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    vi.spyOn(session, "state").mockReturnValue({
      kind: "complete",
      transferId: Uint8Array.of(1),
      artifactType: "pq-message-v3",
      artifactBytes: Uint8Array.of(2),
    })
    const onComplete = vi.fn()
    render(scanner(session, onComplete))

    await user.click(screen.getByRole("button", { name: "Start camera" }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce())
    expect(onComplete).toHaveBeenCalledWith({
      artifactType: "pq-message-v3",
      artifactBytes: Uint8Array.of(2),
    })
    expect(startQrScan).not.toHaveBeenCalled()
    expect(scannerStop).not.toHaveBeenCalled()
  })

  it("rejects a competing bare payload while collecting frames", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    render(scanner(session))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    act(() => emitScannedPayload(multipartPayload("transfer-a", 0, 2)))
    act(() => emitScannedPayload("OCM1:single"))

    expect(
      await screen.findByText(
        "This QR code is not accepted (Not from this app). This screen can scan multi-frame QR.",
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText("Received 1 / 2")).toBeInTheDocument()
    expect(scannerStop).not.toHaveBeenCalled()
  })

  it("keeps the camera running on transfer error, then discards to idle", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    render(scanner(session))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await screen.findByText("QR codes can be read in any order")

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 0, 2)),
    )
    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-b", 1, 2)),
    )
    expect(
      await screen.findByText(messageFor("FRAME_MISMATCH", "en")),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Stop camera" }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Discard scan state" }),
    ).toBeEnabled()
    expect(scannerStop).not.toHaveBeenCalled()

    await user.click(screen.getByRole("button", { name: "Discard scan state" }))
    expect(scannerStop).toHaveBeenCalledOnce()
    expect(
      screen.queryByLabelText("Multi-frame QR scan progress"),
    ).not.toBeInTheDocument()
    expect(startQrScan).toHaveBeenCalledOnce()
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()

    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledTimes(2))
  })

  it("suppresses completion from a pending add after discard", async () => {
    const pending = deferred<TransferState>()
    const session = new MultipartScanSession(5)
    vi.spyOn(session, "add").mockReturnValueOnce(pending.promise)
    const onComplete = vi.fn()
    render(scanner(session, onComplete))
    fireEvent.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    act(() => emitScannedPayload("OCF2:pending"))
    fireEvent.click(screen.getByRole("button", { name: "Discard scan state" }))
    await act(async () =>
      pending.resolve({
        kind: "complete",
        transferId: Uint8Array.of(1),
        artifactType: "pq-message-v3",
        artifactBytes: Uint8Array.of(2),
      }),
    )

    expect(onComplete).not.toHaveBeenCalled()
    expect(
      screen.queryByText(
        "All required frames were received. Frame metadata, frame indexes, total length, and format are consistent.",
      ),
    ).not.toBeInTheDocument()
  })

  it("shows an AppError from the one-time completion callback", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    const onComplete = vi.fn(() => {
      throw new AppError("UNSUPPORTED_ALGORITHM")
    })
    render(scanner(session, onComplete))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 0, 1)),
    )

    expect(onComplete).toHaveBeenCalledOnce()
    expect(
      await screen.findByText(messageFor("UNSUPPORTED_ALGORITHM", "en")),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        "All required frames were received. Frame metadata, frame indexes, total length, and format are consistent.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()
  })

  it("re-delivers the completed artifact when Start is pressed after a failed delivery", async () => {
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    const onComplete = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new AppError("UNSUPPORTED_ALGORITHM")
      })
      .mockResolvedValueOnce(undefined)
    render(scanner(session, onComplete))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 0, 1)),
    )
    expect(onComplete).toHaveBeenCalledOnce()

    const start = screen.getByRole("button", { name: "Start camera" })
    await waitFor(() => expect(start).toBeEnabled())
    await user.click(start)

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(2))
    expect(onComplete.mock.calls[1]?.[0]).toEqual(onComplete.mock.calls[0]?.[0])
  })

  it("locks restart and discard while completion delivery is pending", async () => {
    const delivery = deferred<void>()
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    const onComplete = vi.fn(() => delivery.promise)
    render(scanner(session, onComplete))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    act(() => emitScannedPayload(multipartPayload("transfer-a", 0, 1)))
    expect(await screen.findByText("Importing…")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Start camera" }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Discard scan state" }),
    ).toBeDisabled()

    act(() => emitScannedPayload(multipartPayload("transfer-a", 0, 1)))
    expect(onComplete).toHaveBeenCalledOnce()
    expect(startQrScan).toHaveBeenCalledOnce()

    await act(async () => delivery.resolve())
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()
    expect(
      screen.getByRole("button", { name: "Discard scan state" }),
    ).toBeEnabled()
  })

  it("hands the claim back when the panel is gone before delivery settles", async () => {
    const delivery = deferred<void>()
    const user = userEvent.setup()
    const session = new MultipartScanSession(5)
    const onComplete = vi.fn(() => delivery.promise)
    const view = render(scanner(session, onComplete))
    await user.click(screen.getByRole("button", { name: "Start camera" }))
    await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

    await act(async () =>
      emitScannedPayload(multipartPayload("transfer-a", 0, 1)),
    )
    await waitFor(() => expect(onComplete).toHaveBeenCalledOnce())

    // The panel is unmounted while the delivery is still in flight, so the publish
    // guard in settleDelivery short-circuits. The session releases on the rejection
    // itself; a release owned by the panel would strand the claim on a session the
    // next mount can never deliver.
    view.unmount()
    await act(async () => {
      delivery.reject(new AppError("STORAGE_FAILED"))
      await delivery.promise.catch(() => undefined)
    })

    const reclaimed = session.deliverOnce(() => undefined)
    expect(reclaimed).not.toBeNull()
    await reclaimed
  })

  it("detects timeout, stops, and returns to idle", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-02T03:04:05Z"))
    const session = new MultipartScanSession(1)
    render(scanner(session))
    fireEvent.click(screen.getByRole("button", { name: "Start camera" }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    act(() => emitScannedPayload(multipartPayload("transfer-a", 0, 2)))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText("Received 1 / 2")).toBeInTheDocument()

    await act(async () => vi.advanceTimersByTimeAsync(61_000))

    expect(
      screen.getByText("The temporary scan state expired and was discarded."),
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText("Multi-frame QR scan progress"),
    ).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()
    expect(scannerStop).toHaveBeenCalled()
  })

  it("reflects an external discard and stops the current run", async () => {
    vi.useFakeTimers()
    const session = new MultipartScanSession(5)
    render(scanner(session))
    fireEvent.click(screen.getByRole("button", { name: "Start camera" }))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    act(() => emitScannedPayload(multipartPayload("transfer-a", 0, 2)))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText("Received 1 / 2")).toBeInTheDocument()

    session.discard()
    await act(async () => vi.advanceTimersByTimeAsync(1_000))

    expect(
      screen.queryByLabelText("Multi-frame QR scan progress"),
    ).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Start camera" })).toBeEnabled()
    expect(scannerStop).toHaveBeenCalled()
  })

  // Pinned verbatim, not through translate(): the assembler checks frame
  // bookkeeping and nothing else, so any reword that widens the claim — in
  // either locale — has to fail here.
  it.each([
    [
      "en" as const,
      "Start camera",
      "All required frames were received. Frame metadata, frame indexes, total length, and format are consistent.",
      "These checks detect frames that are missing, duplicated, or mixed in from another transfer. They do not verify the artifact's contents and do not prove the sender's authenticity.",
    ],
    [
      "ja" as const,
      "カメラを起動",
      "必要な全フレームを受信しました。フレームのメタデータ・フレーム番号・合計長・形式の整合性を確認しました。",
      "この確認は転送中の欠損・重複・他転送の混在を検出するものです。成果物の内容は検証せず、送信者の真正性も証明しません。",
    ],
  ])(
    "claims only frame bookkeeping on completion (%s)",
    async (language, startLabel, completion, caveat) => {
      const user = userEvent.setup()
      const session = new MultipartScanSession(5)
      render(
        <LanguageProvider initialLanguage={language}>
          {scanner(session, undefined, language)}
        </LanguageProvider>,
      )
      await user.click(screen.getByRole("button", { name: startLabel }))
      await waitFor(() => expect(startQrScan).toHaveBeenCalledOnce())

      await act(async () =>
        emitScannedPayload(multipartPayload("transfer-a", 0, 1)),
      )

      expect(screen.getByText(completion)).toBeInTheDocument()
      expect(screen.getByText(caveat)).toBeInTheDocument()
      // The exact false claim that used to ship here.
      expect(screen.queryByText(/SHA-256/i)).not.toBeInTheDocument()
    },
  )
})
