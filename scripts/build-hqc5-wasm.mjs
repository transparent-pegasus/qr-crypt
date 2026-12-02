// Build src/crypto/pq/wasm/hqc5.wasm from the byte-identical HQC-5 v5.1.0 sources in
// vendor/hqc-5 plus native/hqc5-wasm, and record its SHA-256. With --check, rebuild
// into a temporary directory instead and require the committed binary and its record
// to match bit for bit, so CI and Route A verifiers prove the binary is the source.

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const VENDOR = "vendor/hqc-5"
const NATIVE = "native/hqc5-wasm"
const WASM = "src/crypto/pq/wasm/hqc5.wasm"
const WASM_SHA256 = `${NATIVE}/hqc5.wasm.sha256`
const ZIG_VERSION = "0.16.0"
const INCLUDE_DIRS = [
  `${NATIVE}/include`, // portability shims, searched before the upstream headers
  `${VENDOR}/lib/fips202`,
  `${VENDOR}/src/common`,
  `${VENDOR}/src/common/hqc-5`,
  `${VENDOR}/src/ref`,
  `${VENDOR}/src/ref/hqc-5`,
]
const EXPORTS = [
  "hqc5_ek_ptr",
  "hqc5_dk_ptr",
  "hqc5_ct_ptr",
  "hqc5_ss_ptr",
  "hqc5_seed_ptr",
  "hqc5_stack_low",
  "hqc5_stack_high",
  "hqc5_keygen",
  "hqc5_encaps",
  "hqc5_decaps",
  "hqc5_wipe",
]

const abs = (file) => path.join(ROOT, file)
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

function fail(message) {
  throw new Error(`hqc5.wasm build failed: ${message}`)
}

// Every vendored file must match SHA256SUMS, and nothing unlisted may sit beside them.
function verifiedSources() {
  const entries = readFileSync(abs(`${VENDOR}/SHA256SUMS`), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line)
      if (!match) fail(`malformed SHA256SUMS line: ${line}`)
      return { digest: match[1], file: match[2] }
    })
  for (const { digest, file } of entries) {
    if (sha256(readFileSync(abs(`${VENDOR}/${file}`))) !== digest) {
      fail(`${VENDOR}/${file} does not match SHA256SUMS`)
    }
  }
  const listed = new Set([
    ...entries.map(({ file }) => file),
    "PROVENANCE.md",
    "SHA256SUMS",
  ])
  const unlisted = readdirSync(abs(VENDOR), { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      path
        .relative(abs(VENDOR), path.join(entry.parentPath, entry.name))
        .replaceAll("\\", "/"),
    )
    .filter((file) => !listed.has(file))
  if (unlisted.length > 0) fail(`unlisted files in ${VENDOR}: ${unlisted.join(", ")}`)
  return entries
    .filter(({ file }) => file.endsWith(".c"))
    .map(({ file }) => `${VENDOR}/${file}`)
}

// native/hqc5-wasm/mise.toml pins zig; plain PATH serves hosts without mise.
function zig(args, env) {
  try {
    return execFileSync("mise", ["exec", "-C", abs(NATIVE), "--", "zig", ...args], {
      encoding: "utf8",
      env,
    })
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    return execFileSync("zig", args, { encoding: "utf8", env })
  }
}

const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
  fail("usage: node scripts/build-hqc5-wasm.mjs [--check]")
}
const check = args[0] === "--check"

const sources = verifiedSources()
const temp = mkdtempSync(path.join(tmpdir(), "hqc5-wasm-"))
try {
  // Fresh caches keep artifacts from another zig or checkout out of the binary.
  const env = {
    ...process.env,
    ZIG_LOCAL_CACHE_DIR: path.join(temp, "local-cache"),
    ZIG_GLOBAL_CACHE_DIR: path.join(temp, "global-cache"),
  }
  const version = zig(["version"], env).trim()
  if (version !== ZIG_VERSION) fail(`zig ${ZIG_VERSION} required, found ${version}`)

  const output = path.join(temp, "hqc5.wasm")
  // Zig's wasm32 linker already places the 1 MiB stack first and rejects --stack-first.
  zig(
    [
      "cc",
      "-target",
      "wasm32-freestanding",
      "-mcpu=mvp",
      "-std=c11",
      "-O2",
      "-DNDEBUG",
      "-Werror=shift-count-overflow",
      "-ffunction-sections",
      "-fdata-sections",
      ...INCLUDE_DIRS.flatMap((dir) => ["-I", abs(dir)]),
      "-nostdlib",
      "-Wl,--no-entry",
      "-Wl,--gc-sections",
      "-Wl,-z,stack-size=1048576",
      "-Wl,--initial-memory=2097152",
      "-Wl,--max-memory=2097152",
      "-Wl,--strip-all",
      "-Wl,--build-id=none",
      ...EXPORTS.map((name) => `-Wl,--export=${name}`),
      "-o",
      output,
      abs(`${NATIVE}/bridge.c`),
      ...sources.map(abs),
    ],
    env,
  )

  const built = readFileSync(output)
  const digest = sha256(built)
  const record = `${digest}  ${WASM}\n`
  if (check) {
    if (sha256(readFileSync(abs(WASM))) !== digest) {
      fail(`${WASM} differs from a fresh build`)
    }
    if (readFileSync(abs(WASM_SHA256), "utf8") !== record) {
      fail(`${WASM_SHA256} differs from a fresh build`)
    }
  } else {
    writeFileSync(abs(WASM), built)
    writeFileSync(abs(WASM_SHA256), record)
  }
  console.log(
    `${WASM}: ${built.length} bytes, sha256 ${digest}${check ? ", reproduced" : ""}`,
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
