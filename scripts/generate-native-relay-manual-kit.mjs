// Regenerate the synthetic samples of the Windows manual relay kit from the shared
// relay fixture. Every PNG is decoded with the E2E decoder before any file is
// written, and the manifest binds the exact fixture and decoder text it was
// checked against. sym-message.txt, sym-frame-1.png and rejected-non-message.txt
// are verified, never rewritten: their bytes stay as first published.
// tests/unit/native-relay-manifest.test.ts checks the result as the Windows CI does.

import { createHash } from "node:crypto"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import QRCode from "qrcode"
import { createServer } from "vite"

const KIT = "tests/manual/native-relay"
const FIXTURE = "tests/fixtures/relay-messages.ts"
const DECODER = "tests/e2e/helpers.ts"
const PNG_WIDTH = 1024
const PLAYWRIGHT_STUB = "\0playwright-test-stub"

function fail(message) {
  throw new Error(`Manual relay kit generation failed: ${message}`)
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const kitPath = (name) => join(KIT, name)
const crlfLines = (lines) => lines.map((line) => `${line}\r\n`).join("")
const pqFrameName = (index) => `pq-frame-${index + 1}.png`

// tests/e2e/helpers.ts registers a Playwright hook on import; only decodePng runs here.
function playwrightStub() {
  return {
    name: "playwright-test-stub",
    enforce: "pre",
    resolveId(id) {
      return id === "@playwright/test" ? PLAYWRIGHT_STUB : undefined
    },
    load(id) {
      return id === PLAYWRIGHT_STUB
        ? "export const test = { beforeAll() {} }\nexport const expect = { configure() {} }\n"
        : undefined
    },
  }
}

// The manifest hashes decodePng's exact text, from "export function" through its
// closing brace, so a decoder change is visible as a manifest change.
function decoderFunctionText() {
  const source = readFileSync(DECODER, "utf8")
  const start = source.indexOf("export function decodePng(")
  const end = source.indexOf("\n}\n", start)
  if (start < 0 || end < 0) fail(`${DECODER} no longer defines decodePng`)
  return source.slice(start, end + "\n}".length)
}

function samplesHtml(frameCount) {
  const section = (title, src) =>
    `<section><h2>${title}</h2><img src="${src}" alt="${title}の検証用QR"></section>`
  const pqSections = Array.from({ length: frameCount }, (_, index) =>
    section(`複数フレーム ${index + 1} / ${frameCount}`, pqFrameName(index)),
  )
  return (
    '<!doctype html>\n<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>QR Crypt Relay 検証用サンプル</title><style>body{font-family:system-ui;max-width:64rem;margin:2rem auto;padding:0 1rem}img{display:block;width:min(100%,1024px);height:auto}section{margin:3rem 0}</style><h1>QR Crypt Relay 検証用サンプル</h1><p>秘密情報を含まない人工データです。暗号化・復号・署名の検証用ではありません。別の画面に表示して Windows のカメラで読み取れます。</p>' +
    section("単一フレーム", "sym-frame-1.png") +
    pqSections.join("") +
    "</html>\n"
  )
}

async function generate() {
  // loadRelayMessages resolves src/ from the working directory.
  process.chdir(fileURLToPath(new URL("../", import.meta.url)))
  const server = await createServer({
    configFile: false,
    envDir: false,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    plugins: [playwrightStub()],
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
    // Vite SSR imports bare packages directly, skipping plugins; inlining this
    // one lets the stub replace it.
    ssr: { noExternal: ["@playwright/test"] },
  })
  let messages, decodePng, renderStyle
  try {
    ;({ decodePng } = await server.ssrLoadModule(`/${DECODER}`))
    ;({ QR_RENDER_STYLE: renderStyle } = await server.ssrLoadModule("/src/qr/encode.ts"))
    messages = await (await server.ssrLoadModule(`/${FIXTURE}`)).loadRelayMessages()
  } finally {
    await server.close()
  }

  if (messages.sym.length !== 1) fail("the symmetric sample must stay one frame")
  for (const [name, text] of [
    ["sym-message.txt", crlfLines(messages.sym)],
    ["rejected-non-message.txt", crlfLines([messages.nonMessage])],
  ]) {
    if (!readFileSync(kitPath(name)).equals(Buffer.from(text, "ascii"))) {
      fail(`${name} no longer matches ${FIXTURE}`)
    }
  }

  // The relay renders OCF2 frames at error-correction level Q in this style.
  const pqPngs = await Promise.all(
    messages.pq.map((payload) =>
      QRCode.toBuffer(payload, {
        errorCorrectionLevel: "Q",
        width: PNG_WIDTH,
        ...renderStyle,
      }),
    ),
  )
  const pngs = [
    ["sym-frame-1.png", messages.sym[0], readFileSync(kitPath("sym-frame-1.png"))],
    ...messages.pq.map((payload, index) => [pqFrameName(index), payload, pqPngs[index]]),
  ]
  for (const [name, payload, png] of pngs) {
    if (decodePng(png) !== payload) fail(`${name} does not decode to its frame`)
  }

  for (const name of readdirSync(KIT)) {
    if (/^pq-frame-\d+\.png$/.test(name)) rmSync(kitPath(name))
  }
  writeFileSync(kitPath("pq-message.txt"), crlfLines(messages.pq), "ascii")
  pqPngs.forEach((png, index) => writeFileSync(kitPath(pqFrameName(index)), png))
  writeFileSync(kitPath("qr-samples.html"), samplesHtml(messages.pq.length))

  const files = [
    "sym-message.txt",
    "sym-frame-1.png",
    "pq-message.txt",
    ...messages.pq.map((_, index) => pqFrameName(index)),
    "rejected-non-message.txt",
    "qr-samples.html",
  ].map((name) => {
    const bytes = readFileSync(kitPath(name))
    return { name, bytes: bytes.length, sha256: sha256(bytes) }
  })
  const manifest = {
    fixture: FIXTURE,
    fixtureSha256: sha256(readFileSync(FIXTURE)),
    decoderSource: `${DECODER}#decodePng`,
    decoderFunctionSha256: sha256(decoderFunctionText()),
    synthetic: true,
    containsRealKeysOrPlaintext: false,
    cryptographicallyValid: false,
    acceptanceScope: "Relay framing, camera, display and clipboard only",
    pngDecodedRoundTrips: pngs.length,
    files,
  }
  writeFileSync(kitPath("manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  process.stdout.write(
    `Wrote ${KIT}: ${messages.pq.length} PQ frames, ${pngs.length} PNGs decoded\n`,
  )
}

await generate()
