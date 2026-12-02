import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { decodePng } from "../e2e/helpers"
import { loadRelayMessages, type RelayMessages } from "../fixtures/relay-messages"

// tests/e2e/helpers.ts registers a Playwright hook on import; only decodePng runs here.
vi.mock("@playwright/test", () => ({
  expect: { configure: () => undefined },
  test: { beforeAll: () => undefined },
}))

interface ManifestFile {
  name: string
  bytes: number
  sha256: string
}

interface Manifest {
  fixture: string
  fixtureSha256: string
  decoderSource: string
  decoderFunctionSha256: string
  synthetic: boolean
  containsRealKeysOrPlaintext: boolean
  cryptographicallyValid: boolean
  pngDecodedRoundTrips: number
  files: ManifestFile[]
}

const KIT = "tests/manual/native-relay"
const read = (name: string) => readFileSync(join(KIT, name))
const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex")
const crlfLines = (lines: readonly string[]) =>
  lines.map((line) => `${line}\r\n`).join("")
const manifest = JSON.parse(read("manifest.json").toString("utf8")) as Manifest

// Mirrors check-manual-kit.mjs in .github/workflows/native-relay.yml, so drift
// fails locally before the Windows job stages the kit beside the original EXE.
describe("native relay manual kit identity", () => {
  it("binds the synthetic fixture by path and SHA-256", () => {
    expect(manifest.fixture).toBe("tests/fixtures/relay-messages.ts")
    expect(sha256(readFileSync(manifest.fixture))).toBe(manifest.fixtureSha256)
    expect(manifest.synthetic).toBe(true)
    expect(manifest.containsRealKeysOrPlaintext).toBe(false)
    expect(manifest.cryptographicallyValid).toBe(false)
  })

  it("lists each flat sample file once with its exact bytes and SHA-256", () => {
    const names = ["README-ja.md", "manifest.json"]
    for (const file of manifest.files) {
      expect(file.name).toMatch(/^[a-z0-9-]+\.(?:txt|png|html)$/)
      expect(names, "duplicate sample").not.toContain(file.name)
      names.push(file.name)
      const bytes = read(file.name)
      expect(bytes.length, file.name).toBe(file.bytes)
      expect(sha256(bytes), file.name).toBe(file.sha256)
    }
    const entries = readdirSync(KIT, { withFileTypes: true })
    expect(entries.filter((entry) => !entry.isFile())).toEqual([])
    expect(entries.map((entry) => entry.name).sort()).toEqual(names.sort())
  })

  it("names the E2E decoder by the SHA-256 of its exact function text", () => {
    expect(manifest.decoderSource).toBe("tests/e2e/helpers.ts#decodePng")
    const source = readFileSync("tests/e2e/helpers.ts", "utf8")
    const start = source.indexOf("export function decodePng(")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = source.indexOf("\n}\n", start) + "\n}".length
    expect(sha256(source.slice(start, end))).toBe(manifest.decoderFunctionSha256)
  })
})

describe("native relay manual kit samples", () => {
  let messages: RelayMessages

  beforeAll(async () => {
    messages = await loadRelayMessages()
  }, 60_000)

  it("keeps every TXT sample as the fixture's exact CRLF lines", () => {
    expect(messages.sym).toHaveLength(1)
    expect(messages.pq).toHaveLength(17)
    expect(read("sym-message.txt").toString("latin1")).toBe(crlfLines(messages.sym))
    expect(read("pq-message.txt").toString("latin1")).toBe(crlfLines(messages.pq))
    expect(read("rejected-non-message.txt").toString("latin1")).toBe(
      crlfLines([messages.nonMessage]),
    )
  })

  it("decodes all 18 PNG samples back to their frames with the E2E decoder", () => {
    const frames: [string, string][] = [
      ["sym-frame-1.png", messages.sym[0]!],
      ...messages.pq.map((payload, index): [string, string] => [
        `pq-frame-${index + 1}.png`,
        payload,
      ]),
    ]
    for (const [name, payload] of frames) {
      expect(decodePng(read(name)), name).toBe(payload)
    }
    expect(manifest.pngDecodedRoundTrips).toBe(18)
    expect(frames).toHaveLength(manifest.pngDecodedRoundTrips)
    expect(
      manifest.files.filter(({ name }) => name.endsWith(".png")).map(({ name }) => name),
    ).toEqual(frames.map(([name]) => name))
  }, 120_000)
})
