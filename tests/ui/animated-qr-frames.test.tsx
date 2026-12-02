import "./helpers/module-mocks/qr-codec"
import "./helpers/module-mocks/browser-effects"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AnimatedQrFrames } from "@/components/animated-qr-frames"
import { encodeFrameToPayload } from "@/qr/wire-codec"
import type { QrFrameV2 } from "@/schemas/domain"
import { env } from "@/schemas/env-schema"
import { deferred } from "../helpers/deferred"
import { renderQrDataUrl } from "./helpers/fakes/qr-codec"
import {
  qrPngBlob,
  triggerDownload,
} from "./helpers/fakes/browser-effects"
import { resetUi } from "./helpers/render-app"

const defaultQrMaxFrames = env.qrMaxFrames

function frame(
  frameIndex: number,
  frameCount: number,
  {
    transfer = 0,
  }: { transfer?: number } = {},
): QrFrameV2 {
  return {
    version: 2,
    type: "qr-frame",
    transferId: new Uint8Array(16).fill(transfer),
    artifactType: "pq-message-v3",
    frameIndex,
    frameCount,
    totalByteLength: frameCount,
    chunk: Uint8Array.of(frameIndex),
  }
}

describe("AnimatedQrFrames", () => {
  beforeEach(resetUi)
  afterEach(() => {
    vi.useRealTimers()
    env.qrMaxFrames = defaultQrMaxFrames
    resetUi()
  })

  it("shows one-based English missing-frame positions", () => {
    render(
      <AnimatedQrFrames
        frames={[frame(0, 3), frame(2, 3)]}
        frameIntervalMs={1_000}
        outputName="test"
      />,
    )

    expect(
      screen.getByText(
        "Missing frames: frame 2. Recovery is not possible while frames are missing.",
      ),
    ).toBeInTheDocument()
  })

  it("shows the density-clamp notice only when compatible density is raised", () => {
    const { rerender } = render(
      <AnimatedQrFrames
        frames={[frame(0, 2), frame(1, 2)]}
        frameIntervalMs={2_000}
        outputName="test"
      />,
    )

    expect(
      screen.queryByText(
        "Frame density could not be lowered further because this transfer must stay within the frame limit.",
      ),
    ).toBeNull()
    rerender(
      <AnimatedQrFrames
        frames={[frame(0, 2), frame(1, 2)]}
        frameIntervalMs={2_000}
        densityRaised
        outputName="test"
      />,
    )
    expect(
      screen.getByText(
        "Frame density could not be lowered further because this transfer must stay within the frame limit.",
      ),
    ).toHaveAttribute("role", "status")
  })

  it("shows only a left-aligned fullscreen trigger for a single frame", async () => {
    render(
      <AnimatedQrFrames
        frames={[frame(0, 1)]}
        frameIntervalMs={1_000}
        outputName="single"
      />,
    )

    await screen.findByRole("img")
    expect(
      document.querySelector('[data-transport-controls="inline"]'),
    ).toBeNull()
    expect(screen.queryByText(/^\d+ \/ \d+$/)).toBeNull()
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull()
    expect(screen.queryByText(/screen brightness/i)).toBeNull()

    const trigger = screen.getByRole("button", { name: "View full screen" })
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).toHaveTextContent("")
    expect(trigger.parentElement).toHaveClass("justify-start")
    fireEvent.click(trigger)

    const fullscreen = screen.getByRole("dialog", {
      name: "View Multi-frame QR 1 / 1 full screen",
    })
    const buttons = within(fullscreen).getAllByRole("button")
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toHaveAccessibleName("Close")
    expect(buttons[0]).toHaveClass("border-slate-300")
    expect(fullscreen.querySelector("[data-fullscreen-close-row]")).toContainElement(
      buttons[0]!,
    )
  })

  it("orders one icon-only control row after the counter for multiple frames", async () => {
    render(
      <AnimatedQrFrames
        frames={[frame(0, 2), frame(1, 2)]}
        frameIntervalMs={1_000}
        compatibilityControl={{
          enabled: false,
          onEnabledChange: vi.fn(),
        }}
        outputName="multi"
      />,
    )

    const image = await screen.findByRole("img")
    const counter = screen.getByText("1 / 2")
    const row = document.querySelector<HTMLElement>(
      '[data-transport-controls="inline"]',
    )
    expect(row).not.toBeNull()
    expect(
      image.compareDocumentPosition(counter) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      counter.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()

    const buttons = within(row!).getAllByRole("button")
    expect(buttons).toHaveLength(4)
    for (const [button, name] of buttons.slice(0, 3).map((button, index) => [
      button,
      ["Previous", "Pause", "Next"][index]!,
    ] as const)) {
      expect(button).toHaveAccessibleName(name)
      expect(button.querySelector(".sr-only")).toHaveTextContent(name)
    }
    const compatibility = within(row!).getByRole("switch", {
      name: "Compatibility mode",
    })
    const trigger = buttons[3]!
    expect(trigger).toHaveAccessibleName("View full screen")
    expect(trigger).toHaveTextContent("")
    expect(row!.children[3]).toContainElement(compatibility)
    expect(row!.children[4]).toBe(trigger)

    await waitFor(() => expect(trigger).toBeEnabled())
    fireEvent.click(trigger)
    const fullscreen = screen.getByRole("dialog", {
      name: "View Multi-frame QR 1 / 2 full screen",
    })
    for (const name of ["Previous", "Pause", "Next", "Close"]) {
      expect(within(fullscreen).getByRole("button", { name })).toHaveClass(
        "border",
        "border-slate-300",
      )
    }
    expect(
      fullscreen.querySelector('[data-compatibility-control="fullscreen"]'),
    ).toHaveClass("border", "border-slate-300")
  })

  it("keeps the fullscreen trigger disabled until the current generation commits", async () => {
    const initialFrames = [frame(0, 2), frame(1, 2)]
    const { rerender } = render(
      <AnimatedQrFrames
        frames={initialFrames}
        frameIntervalMs={60_000}
        outputName="generation"
      />,
    )
    const trigger = screen.getByRole("button", { name: "View full screen" })
    await waitFor(() => expect(trigger).toBeEnabled())

    const replacementRender = deferred<string>()
    renderQrDataUrl.mockImplementationOnce(() => replacementRender.promise)
    const replacementFrames = [
      frame(0, 2, { transfer: 1 }),
      frame(1, 2, { transfer: 1 }),
    ]
    rerender(
      <AnimatedQrFrames
        frames={replacementFrames}
        frameIntervalMs={60_000}
        outputName="generation"
      />,
    )

    await waitFor(() =>
      expect(renderQrDataUrl).toHaveBeenLastCalledWith(
        encodeFrameToPayload(replacementFrames[0]!),
        expect.any(Object),
      ),
    )
    expect(trigger).toBeDisabled()

    await act(async () => {
      replacementRender.resolve("data:image/png;base64,cmVwbGFjZW1lbnQ=")
      await replacementRender.promise
    })
    await waitFor(() => expect(trigger).toBeEnabled())
  })

  it("presents every slow-rendered frame in order without blanking or skipping", async () => {
    vi.useFakeTimers()
    const slowRenders = [
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
    ]
    for (const slowRender of slowRenders) {
      renderQrDataUrl.mockImplementationOnce(() => slowRender.promise)
    }
    const frames = [frame(0, 3), frame(1, 3), frame(2, 3)]
    const payloads = frames.map(encodeFrameToPayload)
    render(
      <AnimatedQrFrames
        frames={frames}
        frameIntervalMs={200}
        outputName="slow-render"
      />,
    )

    expect(renderQrDataUrl).toHaveBeenCalledOnce()
    expect(renderQrDataUrl).toHaveBeenLastCalledWith(
      payloads[0],
      expect.any(Object),
    )

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(renderQrDataUrl).toHaveBeenCalledOnce()

    const firstDataUrl = "data:image/png;base64,Zmlyc3Q="
    await act(async () => {
      slowRenders[0]!.resolve(firstDataUrl)
      await slowRenders[0]!.promise
      await Promise.resolve()
    })
    expect(screen.getByRole("img")).toHaveAttribute("src", firstDataUrl)
    expect(screen.queryByText("Generating the QR code…")).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(200)
      await Promise.resolve()
    })
    expect(renderQrDataUrl).toHaveBeenCalledTimes(2)
    expect(renderQrDataUrl).toHaveBeenLastCalledWith(
      payloads[1],
      expect.any(Object),
    )
    expect(screen.getByText("2 / 3")).toBeInTheDocument()
    expect(screen.getByRole("img")).toHaveAttribute("src", firstDataUrl)
    expect(screen.queryByText("Generating the QR code…")).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(renderQrDataUrl).toHaveBeenCalledTimes(2)

    const secondDataUrl = "data:image/png;base64,c2Vjb25k"
    await act(async () => {
      slowRenders[1]!.resolve(secondDataUrl)
      await slowRenders[1]!.promise
      await Promise.resolve()
    })
    expect(screen.getByRole("img")).toHaveAttribute("src", secondDataUrl)

    await act(async () => {
      vi.advanceTimersByTime(200)
      await Promise.resolve()
    })
    expect(renderQrDataUrl).toHaveBeenCalledTimes(3)
    expect(renderQrDataUrl).toHaveBeenLastCalledWith(
      payloads[2],
      expect.any(Object),
    )
    expect(screen.getByRole("img")).toHaveAttribute("src", secondDataUrl)
    expect(screen.queryByText("Generating the QR code…")).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(renderQrDataUrl).toHaveBeenCalledTimes(3)

    const thirdDataUrl = "data:image/png;base64,dGhpcmQ="
    await act(async () => {
      slowRenders[2]!.resolve(thirdDataUrl)
      await slowRenders[2]!.promise
      await Promise.resolve()
    })
    expect(screen.getByRole("img")).toHaveAttribute("src", thirdDataUrl)

    await act(async () => {
      vi.advanceTimersByTime(200)
      await Promise.resolve()
    })
    expect(renderQrDataUrl.mock.calls.slice(0, 4).map(([payload]) => payload)).toEqual(
      [payloads[0], payloads[1], payloads[2], payloads[0]],
    )
    expect(screen.getByRole("img")).toHaveAttribute("src", thirdDataUrl)
    expect(screen.queryByText("Generating the QR code…")).toBeNull()
  })

  it("keeps fullscreen mounted through a split gap and resets the new transfer to frame one", async () => {
    const initialFrames = [frame(0, 2), frame(1, 2)]
    const { rerender } = render(
      <AnimatedQrFrames
        frames={initialFrames}
        frameIntervalMs={1_000}
        outputName="test"
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByText("2 / 2")).toBeInTheDocument()
    const trigger = screen.getByRole("button", { name: "View full screen" })
    await waitFor(() => expect(trigger).toBeEnabled())
    fireEvent.click(trigger)
    const dialog = screen.getByRole("dialog", {
      name: /View Multi-frame QR 2 \/ 2 full screen/,
    })

    rerender(
      <AnimatedQrFrames
        frames={[]}
        frameIntervalMs={1_000}
        outputName="test"
        splitting
      />,
    )
    expect(
      screen.getByRole("dialog", {
        name: /View Multi-frame QR 2 \/ 2 full screen/,
      }),
    ).toBe(dialog)
    expect(within(dialog).getByRole("img")).toBeInTheDocument()

    rerender(
      <AnimatedQrFrames
        frames={[
          frame(0, 3, { transfer: 1 }),
          frame(1, 3, { transfer: 1 }),
          frame(2, 3, { transfer: 1 }),
        ]}
        frameIntervalMs={1_000}
        outputName="test"
      />,
    )
    await waitFor(() => expect(within(dialog).getByText("1 / 3")).toBeInTheDocument())
    expect(
      screen.getByRole("dialog", {
        name: /View Multi-frame QR 1 \/ 3 full screen/,
      }),
    ).toBe(dialog)
  })

  it("downloads one complete frame as one PNG and has no SVG affordance", async () => {
    const png = new Blob(["single-png"], { type: "image/png" })
    qrPngBlob.mockResolvedValueOnce(png)
    render(
      <AnimatedQrFrames
        frames={[frame(0, 1)]}
        frameIntervalMs={1_000}
        outputName="single"
      />,
    )

    const download = screen.getByRole("button", { name: "Download" })
    expect(screen.getAllByRole("button", { name: "Download" })).toHaveLength(1)
    expect(screen.queryByRole("button", { name: /SVG/i })).toBeNull()
    fireEvent.click(download)

    await waitFor(() =>
      expect(triggerDownload).toHaveBeenCalledWith(png, "single.png"),
    )
    expect(qrPngBlob).toHaveBeenCalledOnce()
  })

  it("renders ZIP entries serially and includes every multi-frame PNG", async () => {
    const firstBytes = deferred<ArrayBuffer>()
    const firstArrayBuffer = vi.fn(() => firstBytes.promise)
    const firstBlob = { arrayBuffer: firstArrayBuffer } as unknown as Blob
    const secondBlob = new Blob([Uint8Array.of(2)], { type: "image/png" })
    qrPngBlob
      .mockResolvedValueOnce(firstBlob)
      .mockResolvedValueOnce(secondBlob)
    render(
      <AnimatedQrFrames
        frames={[frame(0, 2), frame(1, 2)]}
        frameIntervalMs={1_000}
        outputName="multi/ple"
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Download" }))
    await waitFor(() => expect(firstArrayBuffer).toHaveBeenCalledOnce())
    expect(qrPngBlob).toHaveBeenCalledOnce()
    expect(triggerDownload).not.toHaveBeenCalled()

    firstBytes.resolve(Uint8Array.of(1).buffer)
    await waitFor(() => expect(qrPngBlob).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledOnce())

    const [archive, name] = triggerDownload.mock.calls[0]!
    expect(name).toBe("multiple-frames.zip")
    expect(archive).toBeInstanceOf(Blob)
    expect((archive as Blob).type).toBe("application/zip")
    const archiveText = new TextDecoder().decode(
      await (archive as Blob).arrayBuffer(),
    )
    expect(archiveText).toContain("frame-01.png")
    expect(archiveText).toContain("frame-02.png")
  })

  // The export call shape is no longer worth its own test: the exporter runs
  // for real here, so the ZIP test above observes the output name and the
  // entry names it produces. A gapped frame set cannot be exercised from this
  // layer at all — Download stays disabled while any frame is missing — so
  // "protocol frame index, not array position" is pinned where a gap can
  // actually be built, in tests/unit/qr-frame-export.test.ts.

  it("stays parent-controlled until fullscreenOpen is rerendered", async () => {
    const onFullscreenOpenChange = vi.fn()
    const props = {
      frames: [frame(0, 2), frame(1, 2)],
      frameIntervalMs: 1_000,
      outputName: "controlled",
      onFullscreenOpenChange,
    } as const
    const { rerender } = render(
      <AnimatedQrFrames {...props} fullscreenOpen={false} />,
    )
    const trigger = screen.getByRole("button", { name: "View full screen" })
    await waitFor(() => expect(trigger).toBeEnabled())

    fireEvent.click(trigger)
    expect(onFullscreenOpenChange).toHaveBeenLastCalledWith(true)
    expect(
      screen.queryByRole("dialog", {
        name: /View Multi-frame QR 1 \/ 2 full screen/,
      }),
    ).not.toBeInTheDocument()

    rerender(<AnimatedQrFrames {...props} fullscreenOpen />)
    const dialog = screen.getByRole("dialog", {
      name: /View Multi-frame QR 1 \/ 2 full screen/,
    })
    const close = within(dialog).getAllByRole("button", { name: "Close" })
    expect(close).toHaveLength(1)
    fireEvent.click(close[0]!)
    expect(onFullscreenOpenChange).toHaveBeenLastCalledWith(false)
    expect(dialog).toHaveAttribute("data-state", "open")

    rerender(<AnimatedQrFrames {...props} fullscreenOpen={false} />)
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: /View Multi-frame QR 1 \/ 2 full screen/,
        }),
      ).not.toBeInTheDocument(),
    )
  })

  it("omits every export control and never calls export helpers when disabled", () => {
    render(
      <AnimatedQrFrames
        frames={[frame(0, 2), frame(1, 2)]}
        frameIntervalMs={1_000}
        outputName="test"
        exportsEnabled={false}
      />,
    )

    expect(screen.queryByRole("button", { name: "Download" })).toBeNull()
    expect(qrPngBlob).not.toHaveBeenCalled()
    expect(triggerDownload).not.toHaveBeenCalled()
  })
})
