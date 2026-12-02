import { expect, test } from "@playwright/test"
import { META_UNSUPPORTED_DIRECTIVES } from "../../scripts/csp-from-headers.mjs"
import {
  PQ_ALGORITHM_LABEL,
  chooseOption,
  createPqIdentity,
  createSymmetricKey,
  encryptSignedPq,
  encryptWithStoredKey,
  expectNoQrArtifactStore,
  goToOfflinePage,
  loadOnlineGate,
  mainNavigation,
  openOfflineApp,
  seedSelfPublicBundle,
  switchToOfflineApp,
} from "./helpers"
import { inspectPersistentSurfaces } from "./persistence-inspector"

test("the cryptographic flow sends nothing externally, leaves no secrets or message artifacts, and preserves CSP", async ({
  context,
  page,
}) => {
  const requestUrls: string[] = []
  const consoleMessages: string[] = []
  page.on("request", (request) => requestUrls.push(request.url()))
  page.on("console", (message) => consoleMessages.push(message.text()))

  await loadOnlineGate(page, "/keys")
  const navigation = await page.goto("/keys", { waitUntil: "domcontentloaded" })
  const servedCsp = navigation?.headers()["content-security-policy"]
  expect(servedCsp, "the origin must serve a Content-Security-Policy header").toBeTruthy()

  const directives = new Map(
    (servedCsp ?? "")
      .split(";")
      .map((directive) => directive.trim())
      .filter((directive) => directive !== "")
      .map((directive) => {
        const tokens = directive.split(/\s+/)
        return [tokens[0]!, tokens.slice(1)] as const
      }),
  )
  expect(directives.get("default-src")).toEqual(["'self'"])
  expect(directives.get("connect-src")).toEqual(["'self'"])
  expect(directives.get("object-src")).toEqual(["'none'"])
  expect(directives.get("base-uri")).toEqual(["'none'"])
  expect(directives.get("form-action")).toEqual(["'none'"])
  expect(directives.get("frame-ancestors")).toEqual(["'none'"])
  expect(directives.get("worker-src")).toEqual(["'self'", "blob:"])
  expect(directives.get("script-src")).toContain("'wasm-unsafe-eval'")
  expect(directives.get("script-src")).not.toContain("'unsafe-eval'")

  // The self-hosted release ZIP is served by hosts that ignore _headers, so the
  // built page must carry the same policy as a meta tag, minus the directives a
  // meta CSP cannot express.
  const metaCsp = await page.getAttribute(
    'meta[http-equiv="Content-Security-Policy"]',
    "content",
  )
  expect(metaCsp, "the built index.html must carry a meta CSP fallback").toBeTruthy()
  const expectedMeta = (servedCsp ?? "")
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive !== "")
    .filter(
      (directive) =>
        !META_UNSUPPORTED_DIRECTIVES.includes(
          directive.split(/\s+/)[0]?.toLowerCase() ?? "",
        ),
    )
    .join("; ")
  expect(metaCsp).toBe(expectedMeta)

  // The six non-CSP headers have no meta equivalent except Referrer-Policy, so
  // a regression that drops one from _headers is invisible in the page itself.
  // Pin them on the response the reference server produces.
  const headers = navigation?.headers() ?? {}
  expect(headers["referrer-policy"]).toBe("no-referrer")
  expect(headers["x-content-type-options"]).toBe("nosniff")
  expect(headers["x-frame-options"]).toBe("DENY")
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin")
  expect(headers["cross-origin-resource-policy"]).toBe("same-origin")
  expect(headers["permissions-policy"]).toContain("camera=(self)")

  // Referrer-Policy is the only one of the six a meta tag can restore, and a
  // Route A install is served by a static server that most likely ignores
  // _headers entirely.
  expect(
    await page.getAttribute('meta[name="referrer"]', "content"),
    "the built index.html must carry a referrer meta fallback",
  ).toBe("no-referrer")

  await switchToOfflineApp(page, context)

  const keyName = "セキュリティ確認鍵"
  const plaintext = "絶対にログへ出してはいけない日本語平文-SECURITY-E2E"
  await createSymmetricKey(page, keyName)
  const keyMaterial = await page.evaluate(async () => {
    const records = await new Promise<Array<{ symmetricKey?: CryptoKey }>>(
      (resolve, reject) => {
        const open = indexedDB.open("qr-crypt")
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const database = open.result
          const get = database.transaction("keys").objectStore("keys").getAll()
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            database.close()
            resolve(get.result as Array<{ symmetricKey?: CryptoKey }>)
          }
        }
      },
    )
    const key = records.find((record) => record.symmetricKey)?.symmetricKey
    if (key === undefined) throw new Error("Stored symmetric CryptoKey was not found")
    const bytes = new Uint8Array(await crypto.subtle.exportKey("raw", key))
    return {
      hex: Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join(""),
      base64: btoa(String.fromCharCode(...bytes)),
    }
  })

  const { payload } = await encryptWithStoredKey(page, { keyName, plaintext })
  await expectNoQrArtifactStore(page)
  const report = await inspectPersistentSurfaces(page, [
    { marker: "ciphertext-payload", text: payload },
  ])
  expect(report.matches).toEqual([])

  const appOrigin = new URL(page.url()).origin
  const externalRequests = requestUrls.filter((url) => {
    const parsed = new URL(url)
    return parsed.protocol.startsWith("http") && parsed.origin !== appOrigin
  })
  expect(externalRequests).toEqual([])

  const output = consoleMessages.join("\n")
  for (const secret of [plaintext, payload, keyMaterial.hex, keyMaterial.base64]) {
    expect(output).not.toContain(secret)
  }
  const localStorageEntries = await page.evaluate(() =>
    Object.entries(window.localStorage).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  )
  expect(
    localStorageEntries.every(
      ([key]) => key === "oc-lang" || key === "oc-theme",
    ),
  ).toBe(true)
  const localStorageValues = Object.fromEntries(localStorageEntries)
  expect(localStorageValues["oc-lang"]).toMatch(/^(?:en|ja)$/)
  expect(localStorageValues["oc-theme"]).toMatch(/^(?:light|dark|system)$/)
  for (const [, value] of localStorageEntries) {
    for (const secret of [plaintext, payload, keyMaterial.hex, keyMaterial.base64]) {
      expect(value).not.toContain(secret)
    }
  }
})

test("pending acknowledgement localStorage permits only the theme and the non-sensitive marker value 1", async ({
  page,
}) => {
  await loadOnlineGate(page)
  const entries = await page.evaluate(() =>
    Object.fromEntries(
      Object.entries(window.localStorage).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    ),
  )

  expect(entries).toEqual({
    "oc-offline-ack-pending": "1",
    "oc-lang": "en",
    "oc-theme": "system",
  })
})

test("a browser that refuses WebAssembly gates every public-key entry point while pasted shared-key decryption still works", async ({
  context,
  page,
}) => {
  test.setTimeout(180_000)
  const requestUrls: string[] = []
  context.on("request", (request) => requestUrls.push(request.url()))
  const identityName = "WASM遮断PQ-ID"
  const keyName = "WASM遮断共通鍵"
  const plaintext = "WebAssemblyなしでも貼り付けで復号できる共通鍵の本文"

  // Prepare public-key material while WebAssembly still runs, as on a device
  // whose browser later starts refusing it (for example in a lockdown mode).
  await openOfflineApp(page, context, "/keys")
  await createPqIdentity(page, identityName)
  await seedSelfPublicBundle(page, identityName)
  await createSymmetricKey(page, keyName)
  const { payload: pqPayload, result } = await encryptSignedPq(page, {
    identityName,
    plaintext: "公開鍵モードの暗号文",
  })
  await result.getByRole("button", { name: "Close" }).click()
  await goToOfflinePage(page, "/decrypt")
  const payloadInput = page.getByLabel("Ciphertext payload")
  const decrypt = page.getByRole("button", { name: "Decrypt", exact: true })
  await payloadInput.fill(pqPayload)
  await expect(decrypt).toBeEnabled()
  await goToOfflinePage(page, "/settings")
  const defaultAlgorithm = page.getByLabel("Default cryptographic algorithm", {
    exact: true,
  })
  await chooseOption(page, "Default cryptographic algorithm", PQ_ALGORITHM_LABEL)
  await expect(defaultAlgorithm).toContainText("SLH-DSA-SHA2-256f")

  // Serve the precached app shell without 'wasm-unsafe-eval', so the browser
  // itself refuses to compile WebAssembly in the document.
  const patchedShells = await page.evaluate(async () => {
    const strip = (policy: string) =>
      policy.replace(/\s*(?:'|&#39;)wasm-unsafe-eval(?:'|&#39;)/g, "")
    let count = 0
    for (const cacheName of await caches.keys()) {
      const cache = await caches.open(cacheName)
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname !== "/index.html") continue
        const response = await cache.match(request)
        const html = (await response?.text()) ?? ""
        const headers = new Headers(response?.headers)
        const policy = headers.get("Content-Security-Policy") ?? ""
        if (!policy.includes("'wasm-unsafe-eval'") || strip(html) === html) {
          throw new Error("The precached shell does not permit WebAssembly")
        }
        headers.set("Content-Security-Policy", strip(policy))
        await cache.put(request, new Response(strip(html), { headers }))
        count += 1
      }
    }
    return count
  })
  expect(patchedShells).toBe(1)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(mainNavigation(page)).toBeVisible()
  expect(
    await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', "content"),
  ).not.toContain("wasm-unsafe-eval")
  expect(
    await page.evaluate(() =>
      WebAssembly.instantiate(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)).then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false)

  const notice = page.getByRole("status", { name: "Public-key mode needs WebAssembly" })
  const pqOption = page.getByRole("option", { name: PQ_ALGORITHM_LABEL })

  // Encryption falls back to the shared key, which still encrypts.
  await goToOfflinePage(page, "/encrypt")
  await expect(notice).toBeVisible()
  await expect(notice.getByRole("button", { name: "Reload the app" })).toBeVisible()
  const algorithm = page.getByLabel("Cryptographic algorithm", { exact: true })
  await expect(algorithm).toContainText("Shared-key AES-256-GCM")
  await algorithm.click()
  await expect(pqOption).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  const { payload } = await encryptWithStoredKey(page, { keyName, plaintext })
  await page
    .getByRole("dialog", { name: "Encryption complete" })
    .getByRole("button", { name: "Close" })
    .click()

  // Settings still holds the public-key default that fallback left unrewritten,
  // but no longer offers it.
  await goToOfflinePage(page, "/settings")
  await expect(notice).toBeVisible()
  await expect(defaultAlgorithm).toContainText("SLH-DSA-SHA2-256f")
  await defaultAlgorithm.click()
  await expect(pqOption).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")

  // Key creation offers only the shared key, and the identity cannot rotate.
  await goToOfflinePage(page, "/keys")
  await page.getByRole("button", { name: "Create a key", exact: true }).click()
  const create = page.getByRole("dialog", { name: "Create" })
  await expect(
    create.getByRole("status", { name: "Public-key mode needs WebAssembly" }),
  ).toBeVisible()
  await expect(create.getByLabel("Shared-key name", { exact: true })).toBeVisible()
  await create.getByLabel("Key type", { exact: true }).click()
  await expect(pqOption).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  await create.getByRole("button", { name: "Close", exact: true }).click()
  await expect(create).toBeHidden()
  await page.getByRole("button", { name: new RegExp(identityName) }).click()
  const identity = page.getByRole("dialog", { name: identityName })
  await expect(
    identity.getByRole("button", { name: "Rotate", exact: true }),
  ).toBeDisabled()
  await expect(
    identity.getByRole("status", { name: "Public-key mode needs WebAssembly" }),
  ).toBeVisible()
  await identity.getByRole("button", { name: "Close", exact: true }).click()

  // A public-key message is refused up front; a pasted shared-key one decrypts.
  await goToOfflinePage(page, "/decrypt")
  await expect(notice).toBeVisible()
  await payloadInput.fill(pqPayload)
  await expect(decrypt).toBeDisabled()
  await payloadInput.fill(payload)
  await expect(decrypt).toBeEnabled()
  await decrypt.click()
  await expect(page.getByText(plaintext, { exact: true })).toBeVisible()

  const appOrigin = new URL(page.url()).origin
  expect(
    requestUrls.filter((url) => {
      const parsed = new URL(url)
      return parsed.protocol.startsWith("http") && parsed.origin !== appOrigin
    }),
  ).toEqual([])
})
