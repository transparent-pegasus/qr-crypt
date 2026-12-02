// The archive's INSTALL.txt must stay reproducible from versioned source: it is
// the only member a verifier cannot otherwise byte-compare, and its text is what
// tells them how to verify everything else.
import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { DISPLAYED_SOURCE_SHA, rebuildFixture } from "../fixtures/release-rebuild"

const run = promisify(execFile)
const REPO_ROOT = path.resolve(__dirname, "../..")
const GENERATOR = path.join(REPO_ROOT, "scripts/generate-install-txt.mjs")
const WORKFLOW = path.join(REPO_ROOT, ".github/workflows/github-release.yml")
const PACKAGE_SCRIPT = path.join(REPO_ROOT, "scripts/release/package-static-pwa.sh")
const SOURCE_SHA = "1234567890abcdef1234567890abcdef12345678"

const generate = (sourceSha: string | undefined) =>
  run("node", [GENERATOR], {
    cwd: REPO_ROOT,
    env: { ...process.env, QR_CRYPT_SOURCE_SHA: sourceSha ?? "" },
  })

describe("INSTALL.txt generation", () => {
  it("renders the release identity the workflow derives from the same sources", async () => {
    const { stdout } = await generate(SOURCE_SHA)
    const { version } = JSON.parse(
      await readFile(path.join(REPO_ROOT, "package.json"), "utf8"),
    )
    const tag = `v${version}-main.g${SOURCE_SHA}`
    const root = `qr-crypt-${tag}-static-install`

    expect(stdout).toContain(`Version: ${version}\n`)
    expect(stdout).toContain(`Source commit: ${SOURCE_SHA}\n`)
    expect(stdout).toContain(`Release tag: ${tag}\n`)
    expect(stdout).toContain(`"${root}.zip"`)
    expect(stdout).toContain(`"${root}.zip.sigstore.json"`)
    expect(stdout).toContain(root)
    expect(stdout).not.toContain("{{")
  })

  it("names the Cosign version pinned by the release workflow", async () => {
    const workflow = await readFile(WORKFLOW, "utf8")
    const pins = [...workflow.matchAll(/^ {2}COSIGN_VERSION: (v[\d.]+)$/gm)]
    expect(pins).toHaveLength(1)
    const { stdout } = await generate(SOURCE_SHA)
    expect(stdout).toContain(`Cosign ${pins[0]![1]} `)
  })

  it("is deterministic", async () => {
    const [first, second] = await Promise.all([
      generate(SOURCE_SHA),
      generate(SOURCE_SHA),
    ])
    expect(first.stdout).toBe(second.stdout)
  })

  it.each([undefined, "nope", SOURCE_SHA.toUpperCase(), `${SOURCE_SHA}0`])(
    "refuses the source commit %s instead of emitting text",
    async (sourceSha) => {
      await expect(generate(sourceSha)).rejects.toMatchObject({ stdout: "" })
    },
  )

  it("stays the release workflow's only source of that text", async () => {
    const workflow = await readFile(WORKFLOW, "utf8")
    expect(await readFile(PACKAGE_SCRIPT, "utf8")).toContain(
      "node scripts/generate-install-txt.mjs",
    )
    expect(workflow).not.toContain('INSTALL.txt" <<')
  })

  // Two clean checkouts of one commit must render identical bytes, or the
  // mandatory diff in Route A §5 reports tampering on an honest release.
  it("renders LF only, and the repository pins that", async () => {
    const { stdout } = await generate(SOURCE_SHA)
    expect(stdout).not.toContain("\r")
    expect(await readFile(path.join(REPO_ROOT, ".gitattributes"), "utf8")).toMatch(
      /^\* text=auto eol=lf$/m,
    )
  })
})

// INSTALL.txt is the copy that reaches the offline device. Route A §5 requires
// the archive copy to state every operational requirement the repository
// document states; a weaker archive copy is the divergence that procedure
// treats as a tampering signal.
describe("INSTALL.txt as the self-contained procedure", () => {
  const template = () =>
    readFile(
      path.join(REPO_ROOT, "docs/develop/install-route-a/INSTALL.template.txt"),
      "utf8",
    )

  it("validates the container before anything is extracted", async () => {
    const text = await template()
    const validation = text.indexOf("VALIDATE THE CONTAINER BEFORE EXTRACTION")
    const extraction = text.indexOf("Only after all checks pass, extract")
    const sectionEnd = text.indexOf("REBUILD AND COMPARE")
    expect(validation).toBeGreaterThan(-1)
    expect(extraction).toBeGreaterThan(validation)
    expect(sectionEnd).toBeGreaterThan(extraction)
    // Every later mention of extraction points back at the validated root.
    expect(text.indexOf("Extract this ZIP")).toBe(-1)
    expect(text).toContain("Use the validated, safely extracted root")
    const section = text.slice(validation, sectionEnd)
    for (const requirement of [
      "symbolic links",
      "Unicode normalization",
      "compression ratios",
      "no-link, traversal-safe",
    ]) {
      expect(section).toContain(requirement)
    }
  })

  it("regenerates the manifest and compares the complete roots", async () => {
    const text = await template()
    expect(text).toContain('> "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files"')
    expect(text).toContain('diff -u "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files"')
    expect(text).toContain('diff -qr "$QR_CRYPT_REBUILT_ROOT" "$QR_CRYPT_ARCHIVE_ROOT"')
  })
})

// The release workflow deletes dist/about before staging, so a rebuild that
// compares it against the archive must drop the same tree. Documents that tell a
// verifier otherwise turn every honest release into a tampering signal.
describe("Route A rebuild comparison", () => {
  const documents = [
    "docs/develop/install-route-a/INSTALL.template.txt",
    "docs/develop/install-route-a/README.md",
    "docs/locales/ja/develop/install-route-a/README.md",
  ]

  it.each(documents)("%s excludes the online-only about/ tree", async (file) => {
    const text = await readFile(path.join(REPO_ROOT, file), "utf8")
    expect(text).toContain("! -path './about/*'")
  })

  it("is what the release workflow does", async () => {
    expect(await readFile(PACKAGE_SCRIPT, "utf8")).toContain("rm -rf -- dist/about")
  })

  describe.each(documents)("%s executable source authentication", (file) => {
    const fixture = async () => {
      const template = file.endsWith(".txt")
      const text = template
        ? (await generate(DISPLAYED_SOURCE_SHA)).stdout
        : await readFile(path.join(REPO_ROOT, file), "utf8")
      return rebuildFixture(text, template)
    }

    it("stops an independently expected SHA that disagrees with the archive before git or build tools", async () => {
      const expected = "b".repeat(40)
      const outcome = (await fixture()).execute(expected, expected)
      expect(outcome.status, outcome.stderr).not.toBe(0)
      expect(outcome.calls).toEqual([])
    })

    it.each([
      undefined,
      "",
      "not-a-commit",
      DISPLAYED_SOURCE_SHA.toUpperCase(),
      "a".repeat(39),
      "a".repeat(41),
      `${DISPLAYED_SOURCE_SHA}\n`,
    ])(
      "rejects independently supplied source SHA %j before git or build tools",
      async (expected) => {
        const outcome = (await fixture()).execute(expected)
        expect(outcome.status, outcome.stderr).not.toBe(0)
        expect(outcome.calls).toEqual([])
      },
    )

    it("uses only the matching independent SHA for checkout verification and build identity", async () => {
      const outcome = (await fixture()).execute(DISPLAYED_SOURCE_SHA)
      expect(outcome.status, outcome.stderr).toBe(0)
      expect(
        outcome.calls
          .filter((call) => call.command === "git")
          .map((call) => call.args.slice(2)),
      ).toEqual([
        ["rev-parse", "HEAD"],
        ["status", "--porcelain", "--untracked-files=all"],
      ])
      expect(
        outcome.calls.filter((call) => call.command === "aube").map((call) => call.args),
      ).toEqual([["ci"], ["run", "check:hqc-wasm"], ["run", "build:prod"]])
      const build = outcome.calls.find(
        (call) => call.command === "aube" && call.args[1] === "build:prod",
      )
      expect(build).toMatchObject({
        sourceSha: DISPLAYED_SOURCE_SHA,
        buildSha: DISPLAYED_SOURCE_SHA,
      })
    })

    // CI's validate and release build jobs run the same two steps; hqc5.wasm is
    // committed, so only this rebuild ties the shipped module to vendor/hqc-5.
    it("installs the scoped Zig and reproduces hqc5.wasm before the production build", async () => {
      const outcome = (await fixture()).execute(DISPLAYED_SOURCE_SHA)
      expect(outcome.status, outcome.stderr).toBe(0)
      expect(
        outcome.calls.filter((call) => call.command === "mise").map((call) => call.args),
      ).toEqual([
        ["install"],
        ["exec", "--", "aube", "ci"],
        ["-C", "native/hqc5-wasm", "install"],
        ["exec", "--", "aube", "run", "check:hqc-wasm"],
        ["exec", "--", "aube", "run", "build:prod"],
      ])
    })

    it("stops before the production build when hqc5.wasm does not reproduce", async () => {
      const outcome = (await fixture()).execute(
        DISPLAYED_SOURCE_SHA,
        undefined,
        undefined,
        "run check:hqc-wasm",
      )
      expect(outcome.status, outcome.stderr).not.toBe(0)
      expect(
        outcome.calls.filter((call) => call.command === "aube").map((call) => call.args),
      ).toEqual([["ci"], ["run", "check:hqc-wasm"]])
    })

    it("refuses a checkout that differs from the authenticated SHA before installing or building", async () => {
      const outcome = (await fixture()).execute(DISPLAYED_SOURCE_SHA, "c".repeat(40))
      expect(outcome.status, outcome.stderr).not.toBe(0)
      expect(outcome.calls.some((call) => call.command === "git")).toBe(true)
      expect(
        outcome.calls.filter(
          (call) => call.command === "mise" || call.command === "aube",
        ),
      ).toEqual([])
    })
  })
})
