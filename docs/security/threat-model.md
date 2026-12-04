# QR Crypt Threat Model

## 1. Protected assets

| Asset                                              | Storage location                                                          | Sensitivity                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Plaintext / decrypted message body                 | App-managed plaintext: React memory only (persistence forbidden). Outside app control and wipe, the OS may retain app-switcher snapshots and the software keyboard may retain learned text in its dictionary; Web APIs cannot prevent either copy | Highest                                                        |
| AES symmetric key                                  | IndexedDB (CryptoKey, extractable — required by the QR exchange spec); lineage fields `status` / `rotatedFromId` / `rotatedAt` travel with the record | Highest                                                        |
| Symmetric-key QR (`OCK2`)                           | No in-app persistence (on-screen display + explicit user export only); OCK2 view zeroizes artifact bytes on exit | Highest                                                        |
| Ciphertext QR / relay payload strings              | No frame- or assembled-artifact-derived value in app-managed IndexedDB, localStorage, or CacheStorage. One loaded app window's JavaScript realm may hold canonical `OCF2:` strings, untrusted outer-header metadata, assembled `pq-message-v3` / `sym-message` artifact bytes during validation, rendered QR data URLs, and receipt subjects (authenticated message ID when present, recipient / symmetric key ID, sender fingerprint when signed, ciphertext hash); the receipt map is not shared with other tabs or windows, and reload, transient clear, or wipe releases its entries best-effort. Clipboard contents copied from or pasted into the app may remain or sync outside the app and outside any wipe; this applies to plaintext as well as ciphertext / relay payload strings | Message text is encrypted; kind, stable shared-key or recipient KEM key ID, symmetric-message createdAt, size, and frame counts remain visible and can link transfers (qr-protocol-v3.md §4; qr-protocol-v2.md §§3.1/6). OCF2 outer-header fields are attacker-controlled until assembled-artifact validation succeeds |
| Public-key QR                                      | Same as above                                                             | Public                                                         |
| Settings (scheme, generated-display pair, transfer timeout, wipe policy, etc.) | IndexedDB / theme `oc-theme`, language `oc-lang`, and last online tab `oc-online-tab` in localStorage | Low                                                            |
| Offline acknowledgement pending state              | localStorage `oc-offline-ack-pending="1"`                                 | Low (non-sensitive; contains no keys, plaintext, or ciphertext) |

## 2. Scope of guarantees

What this app guarantees extends only to: **the application does not intentionally transmit plaintext, private keys, or symmetric keys off the device**. This guarantee assumes that the installed code is authentic. Implementation-level supports:

- Zero external API communication as an app feature (no third-party or cross-origin clients). Permitted network traffic is fetching the PWA itself and its static assets (including service-worker static revalidation), the same-origin `GET /reachability-sentinel.txt` probe that gates wipe-on-online (see T18), and the recurring same-origin display probe `HEAD /manifest.webmanifest?reach=…` (every 4 s while reachable, every 15 s otherwise). None of these requests is user-data-bearing or relay-payload-bearing
- CSP `connect-src 'self'` and related directives are delivered as response
  headers from `public/_headers`; production builds also inject the supported
  directives as a meta CSP fallback. `frame-ancestors` remains response-header
  only because browsers ignore it in a meta CSP. `script-src` is
  `'self' 'wasm-unsafe-eval'`; the WebAssembly token was added 2026-07-26 for
  the zxing-wasm camera reader and lets any script that already executes
  compile arbitrary WebAssembly at this origin. Since 2026-12-02 the
  post-quantum Worker also compiles the same-origin, zero-import `hqc5.wasm`.
  A dedicated Worker takes its policy from its own script response; the meta
  CSP fallback covers only the document. The token does not enable
  `'unsafe-eval'`, JavaScript string evaluation, or cross-origin fetches
- **`_headers` is a host construct, and a Route A install is not served by that
  host.** `public/_headers` is applied by Cloudflare Pages and by this
  repository's own `scripts/serve-dist.mjs`; an arbitrary static server on the
  offline device most likely ignores it. What survives that: the meta CSP
  fallback, and `Referrer-Policy` via `<meta name="referrer">` in
  `index.html`. What does **not** survive, because no meta equivalent exists:
  `Permissions-Policy` (T12), `X-Content-Type-Options`, `X-Frame-Options`,
  `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, and CSP
  `frame-ancestors`. Boot checks these headers on the sentinel response and
  requires a passing deployment verdict before publishing `offline-confirmed`
  (T18). This detects an honest server that ignores `_headers`; it cannot prove
  that the top-level navigation response carries the same headers. An
  independently provisioned deployment checker remains required. On a
  loopback origin that is never networked and frames nothing, the practical
  exposure is low — but the threat model must not credit a control that the
  serving environment silently dropped
- No analytics, logging, or error-reporting SDKs; no external fonts or CDNs
- Production builds never write plaintext, keys, or QR contents to the console
- Plaintext persistence is forbidden (in both localStorage and IndexedDB). An auto-clear timer runs when the app is left in the background

## 3. Out of scope (explicit non-goals — full text shown in the in-app "About security" settings section)

1. Compromise of the OS, browser, or firmware
2. Keyloggers, screen recording, screenshots
3. Malware that captures camera frames
4. Supply-chain compromise at initial PWA installation or reinstallation
5. Physical theft of the device
6. The user themselves accidentally sharing a secret QR
7. Loss of keys through browser data deletion

Out of scope is not the same as unexamined. Physical and operational environment
techniques — optical capture of a displayed QR, screen emanation, acoustic
keyboard emanation, device custody, removable media, air-gap covert channels,
operator conditions — are catalogued with their evidence and control class in
[environment-threat-catalog.md](environment-threat-catalog.md). That catalog
mints no `T` identifier and claims no countermeasure this application has; it
records what the deployment, not the code, has to answer for.

The "offline" indicator is auxiliary information about network state; it is never treated or presented as proof of safety (§4 OnlineGate note).
The explanatory screen and acknowledgement checkbox shown when the device returns to offline do not verify or restore the safety of the device.

## 4. Attacker model and countermeasures

> **Status note (v3) — what is active, what is removed.**
> **Active:** symmetric HKDF-AES (`A256GCM` UI / wire suite
> `HKDF-SHA256+A256GCM`, prefixes `OCA2` / `OCK2`, the shipped product default —
> see `.env.prod`) and the single post-quantum suite
> `ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` (prefixes `OCM3` /
> `OCI3`; every PQ message is signed; [qr-protocol-v3.md](../spec/qr-protocol-v3.md)).
> **Removed from every active union, write path, and crypto/wire boundary:** the
> v2 post-quantum format (`OCM2` / `OCI2`, OCF2 `pq-message` /
> `pq-public-identity`, `ML-DSA-87`, the suite
> `ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM`, and the UI id
> `MLKEM1024_MLDSA87_A256GCM`), the v1 wire family (`OCM1` / `OCK1` /
> `OCP1` / `OCB1`, cbor-x envelopes), RSA vocabulary (`RSA-OAEP-3072`,
> `rsa-key-pair`, `KeyKind`), unsigned ML-KEM suites, `ML-KEM-768`, `ML-DSA-65`,
> the `balanced` profile, `MLKEM1024_A256GCM`, and the `requireSignature` /
> `defaultPqProfile` preferences. The sole safety exception is boot's read-only
> acceptance of a stored `defaultAlgorithm` of `"RSA-HYBRID"` or
> `"MLKEM1024_MLDSA87_A256GCM"`: the repository normalizes either to the
> `A256GCM` default, but boot must preserve `wipeOnOnline:false` rather than turn
> an obsolete preference into a future wipe trigger. It guards same-version rows
> only: `DB_VERSION = 5` deletes all five stores when an older database opens, so
> no v4 row survives. No RSA or v2 post-quantum key, cryptographic, write, or
> wire path remains.

| #   | Threat                              | Vector                                                          | Countermeasures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Residual risk                                                                                                    |
| --- | ----------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| T1  | Interception of a ciphertext QR     | Photographing / relaying the QR                                 | `OCM3` envelope: AES-256-GCM under an HKDF-SHA-512 key derived from both an ML-KEM-1024 and an HQC-256 shared secret plus a transcript of both public keys and ciphertexts, around an SLH-DSA-SHA2-256f-signed body; or HKDF-SHA256 + AES-256-GCM for a shared symmetric key (`sym-message`). Cannot be decrypted without the key; a captured `OCM3` stays confidential while either KEM holds (T14).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Decryptable if the key leaks. An `OCM3` also falls if both ML-KEM-1024 and HQC-256 are broken, or through a flaw both paths share (the Worker's CSPRNG, HKDF/AES-GCM, or the device) |
| T2  | Ciphertext tampering / substitution | QR replacement                                                  | GCM authentication tag + AAD verification. Symmetric AAD binds version/type/suite/key ID/createdAt; PQ AAD binds version/type/suite/recipient key ID and the received KEM-ciphertext hash, and the PQ HKDF `info` binds both component public keys and ciphertexts through the KEM transcript, while the PQ `createdAt` is signed inside the encrypted body. On failure, nothing is displayed. Window-memory receipt identity and verdict rules: §5 | Detection is confined to that app window's JavaScript realm and is not shared with other tabs or windows (§5); entries evicted past the bounded `MAX_SESSION_RECEIPTS` map become undetectable again. A signature-bearing substitution still requires the recipient to treat an unconfirmed signer as untrusted (T6 / T15) |
| T3  | Exposure of a symmetric-key QR      | Photographing, screen sharing, cloud sync, clipboard sync       | The shared-key QR description identifies the displayed content as a secret key. Copy and Download are direct, explicit actions without a checkbox ceremony; copying shows a clipboard-sync warning. Export filenames contain no key material. | Optical duplication at the moment of display cannot be prevented (non-goal 6)                                    |
| T4  | Extraction of a PQ identity seed / Vault key | XSS, browser extensions, shared devices | Seeds stored only under the non-extractable Vault key (T13); zero external scripts. The CSP that backs this row is current and is stated once in §2. Symmetric AES keys remain extractable by design (T3 / §5) | OS/browser compromise (non-goal 1); Vault-key use by same-origin malicious code (T13) |
| T5  | Scanning a malicious QR             | Spoofed QR                                                      | Prefix + CBOR + Zod strict validation, fixed byte-length validation, consistency check against the pre-selected type, decryption reached only through a user action — the scan the user started or the paste-and-decrypt press — never as background work, and every failure stays an inline alert that opens no result, explicit rejection of out-of-scope payloads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Decoding runs a C++/Emscripten WebAssembly parser on attacker-controlled camera pixels (zxing-wasm, added 2026-07-26): hostile imagery can cost main-thread CPU and memory. `maxFrameLongEdge` bounds the downscaled long edge to 1,280px, only one decode may be in flight, and `FRAME_INTERVAL_MS_MIN` sets a 200ms minimum scheduled start interval; actual cadence remains device-dependent. The WebAssembly sandbox does not remove browser-engine risk. A post-quantum decrypt also hands the attacker-chosen 14,421-byte HQC ciphertext to unmasked reference C compiled to WebAssembly (`hqc5.wasm`), only after envelope validation and Vault public-key regeneration, inside the Worker, on the user's own decrypt action. With zero imports and a fixed 2 MiB memory, a memory-safety flaw there stays in that module's linear memory unless the engine itself is flawed; it could still corrupt the decapsulation result or deny service |
| T6  | Public-key substitution (MitM)      | Fake public-key QR                                              | The complete composite identity SHA-256 digest is the authoritative comparison: all 64 lowercase hexadecimal digits, grouped in fours in one display. Import and saved-bundle confirmation require acknowledging a full comparison with the intended person through an independent channel. Complete KEM/signing hashes are supplementary and cannot replace it. An imported bundle remains `unverified` until the user records a match; the recipient list excludes it, and `encryptPq` independently refuses it before KEM encapsulation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | The app cannot establish that the user compared against the intended person: the user can record confirmation after no comparison or after using an attacker-controlled channel. Signature verification is deliberately not gated on fingerprint confirmation; a valid signature under an unconfirmed stored key is still checked and is labelled `unverified`                                                                                 |
| T7  | Supply chain (build/distribution)   | Dependency tampering, Pages tampering                           | Committed aube-lock.yaml; CI `validate` runs `aube ci` against the frozen lockfile and then an unconditional `aube audit`; registry advisory checks and a provenance no-downgrade policy; least-privilege API token; no supported in-app upgrade (devices that hold or have held protected material stay permanently offline; browser service-worker replacement remains possible on origin reachability, §5). The audit gate detects known advisories on the next triggered run: every push, or a pull request targeting `main` or `dev`. The approved 2026-09-07 external maintenance contract adds scheduled/manual read-only audit and exact-pin/latest-upstream comparison, failing on unassessed releases or fetch errors; local verification is recorded in deployment.md; hosted execution is separate evidence. It supplies no offline updater. Artifact-producing jobs disable reusable mise caches, install browser tooling before packaging, and bind the immediately recorded package digest through browser testing, signing and publication. These controls do not secure a compromised runner. The freshness review maintains the written advisory record | Compromise at initial installation or reinstallation is non-goal 4                                               |
| T8  | Plaintext lingering in the browser  | Tab left open, device lending                                   | Auto-clear after encryption ON by default, background auto-clear also ON by default with a 60-second primary delay while the WebAssembly-runtime probe is pending or succeeds and a 300-second fallback delay when it fails, "Clear all plaintext" action, no restore on reload. Both the QR reader and v3 post-quantum cryptography need that runtime; when the probe fails, the app keeps symmetric manual paste and disables every post-quantum entry point with a notice and a reload button (deviations.md), so a WebAssembly-blocked device is the manual-paste case the longer fallback exists for. Sensitive plaintext/import/decrypt fields request spellcheck="false", autocomplete="off", autocorrect="off", autocapitalize="off", and writingsuggestions="false"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Memory forensics (non-goals 1/5). Outside application control and wipe, the OS may retain app-switcher snapshots and the software keyboard may retain learned text in its dictionary; Web APIs cannot prevent either path |
| T9  | GCM failure via IV reuse            | Implementation bug                                              | 12-byte CSPRNG IV per encryption. Reuse-detection tests, fresh generation per key. No counter scheme — no state is kept. Since the `hkdfSalt` removal (T21) the message key is derived from a fixed protocol salt with `iv` bound into the HKDF `info`, so on the symmetric path an IV collision is also a derived-key collision — that is, real AES-GCM nonce reuse rather than merely a repeated nonce under a different key                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Symmetric: for `q` encryptions under one key the collision probability is about `q(q-1)/2^97`; `2^-96` is the figure for one specified pair, not for a whole run. Negligible at this app's message volume, and it is the price of deleting 256 bits of covert capacity. PQ is unaffected: every message draws fresh ML-KEM-1024 and HQC-256 encapsulations, so the 64-byte HKDF input and the KEM transcript in `info` change, and an IV collision alone does not repeat the key |
| T10 | Downgrade / confusion attacks       | Rewriting alg/type                                              | algorithm/type/v sealed into the AAD (rewriting fails tag verification); unknown versions/schemes rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                                                                                                                |
| T11 | Information leakage via storage     | localStorage misuse, IndexedDB residue, export destinations, clipboard residue | No frame- or assembled-artifact-derived value is written to app-managed IndexedDB, localStorage, or CacheStorage (distinct from "zero storage writes": the online shell still writes `{oc-theme, oc-lang, oc-offline-ack-pending, oc-online-tab}`, and boot may open IndexedDB). There is no saved-QR feature and no `qrArtifacts` store. The loaded relay realm may hold canonical OCF2 strings, assembled `pq-message-v3` / `sym-message` bytes during validation, and rendered QR data URLs; teardown releases those references best-effort without app persistence. `oc-lang` holds only the UI language (`en`/`ja`); the acknowledgement marker's value is fixed to `"1"`; `oc-online-tab` holds only the last online tab the user tapped (`top`/`relay`); it is written solely by that tap on the online gate's navigation, which the gate shows only while relay is eligible (a confirmed clean origin) or while relay is the tab already chosen in this session, and a stored `relay` is restored only after eligibility is confirmed. An origin that becomes key-bearing after such a tap keeps the value until the next `oc-*` deletion, which is the same coexistence the theme and language keys already have and carries no key, plaintext, or frame-/artifact-derived data. All keys are deleted on `oc-*` initialization (the UI language therefore reverts to the English default, and the online tab reverts to the install screen). Marker re-set after `online-detected` wipe: [boot-and-reset-v2.md](../spec/boot-and-reset-v2.md) §4 step 6. Verified by plaintext-non-persistence tests and store-absence tests. The single download control emits PNG for one QR and ZIP for several OCF2 frames; those user-explicit downloads may remain in the OS, browser, or sync destinations and are outside the scope of wipe; clipboard residual: §1. That download control is also a second egress path, not only a residue risk: files carried to the online device on removable media never pass the relay's OCF2 allowlist or assembled-artifact validation (T19), and it is reachable for ordinary message frames, not only for the `OCK2` key QR | Device theft + profile extraction (non-goal 5). Residue at explicit export destinations is outside the wipe scope. Removable-media export bypasses every relay-side check; under T21 those checks were already ineffective against a compromised sender, so the confidentiality residual is unchanged, but T19's guarantee must not be read as covering this path |
| T12 | Unauthorized camera use             | Always-on camera; ambient capture during intentional scan       | getUserMedia only on explicit user action while a scan UI is shown; tracks and session state stopped/cleared on close, unmount, `pagehide`, hidden visibility, display/eligibility loss, local or peer destructive transition, timeout, and terminal camera/render error (`Permissions-Policy camera=(self)`, subject to the delivery caveat in §2). Ambient surroundings in the camera field of view cannot be prevented | Camera malware (non-goal 3); ambient capture while the user-initiated scan is open (non-goal 2/3). `Permissions-Policy` is delivered only as a response header and has no meta fallback, so on a Route A install served by a static server that ignores `_headers` this row's parenthetical is absent and only the in-app `getUserMedia` gating remains |

The visible dismissal policy keeps ordinary modal and fullscreen close
controls at bottom right in normal flow, after the content, rather than
overlaying a top-right ×. Alert dialogs keep Cancel as their single dismissal
and add no ×. The fingerprint confirmation is an explicit security exception:
it has no close control and blocks Escape and outside dismissal, so the user
must complete one of its documented save decisions; it must not be
dismissible without a decision.

Input-hint evidence checked 2026-10-29: WHATWG HTML defines
[spellchecking, writing suggestions, capitalization, and correction](https://html.spec.whatwg.org/multipage/interaction.html#editing)
and [autocomplete](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofilling-form-controls:-the-autocomplete-attribute).
Browser preferences can override spellchecking/autofill requests. These hints
provide no OS/IME control or evidence that learned text or app snapshots are
absent; that remains a deployment/platform limitation (T8).

As a cross-cutting countermeasure for T8/T11, OnlineGate fail-closes encryption, decryption, key management (`/keys`), and settings while online. The online optical-relay allowlist and hop boundary are owned by T19. clipboard residual: §1; the camera sees ambient pixels; displayed QR images can be captured by the browser or OS. The offline endpoint performs authoritative completion and cryptographic validation. Clean-origin eligibility is a current logical-absence check under a completed scan — it does not prove historical non-use or physical erasure. The scan and publication of eligibility are taken under an origin-wide exclusive Web Lock that every sensitive writer holds shared, so a write racing the proof itself cannot publish a stale `eligible`. `refreshRelayEligibility` updates display eligibility only. Session admission calls `BootController.acquireRelaySession(signal)`: acquire the exclusive lease first, read the actual key/PQ-identity/Vault stores under it, validate the current lifecycle after each await, and retain that same lease until `endSession`. A completed cooperating write before admission is seen by this new read; a writer already holding the lock denies admission. Missing callback or Web Locks, cancellation, read failure, sensitive stores, or a stale lifecycle deny admission and release any acquired hold. Cancellation also releases the hold if the read never settles. This closes the accepted check-to-lock window; no database-exfiltration attack was demonstrated. Visibility refresh ends the held session before taking a separate display proof. Imported public bundles, deletes, renames, and usage stamps take no such lock; none is counted by the clean-origin proof. Devices that still hold keys, PQ identity rows, or a Vault key take the block-and-wipe path, so the feature never creates an incentive to bring a key-holding device online. The offline→online transition fires TransientClear, which immediately clears plaintext, decryption results, and result payloads. A displayed-online recommit restarts boot's sentinel probe at most once, but the displayed edge itself is never grounds for, nor a direct trigger of, a wipe. While the display probe is in a false-negative state, there is residual risk that InstallScreen does not block.

## 5. Design trade-offs (explicit)

- **The symmetric key is extractable**: generating the `OCK2` symmetric-key QR is a spec requirement. The exposure surface is reduced by T3's UI countermeasures. Stronger non-extractable protection belongs to a PQ identity, whose seeds are stored only under the non-extractable Vault key (T13). Symmetric keys support active/rotated lineage; encryption and OCK2 share use the active head only, while decrypt resolves any generation by `keyId`.
- **Symmetric-key import has no persisted person-binding state**: the sender detail and import surfaces show the same key fingerprint. Saving an imported `OCK2` requires an acknowledgment that the user compared all 64 hexadecimal digits with the intended person through an independent channel, but the application records neither the comparison nor a trust state. This is deliberately lighter than PQ bundle confirmation and leaves the user-verification residual in T23.
- **Symmetric messages authenticate the envelope, not the sender**: `sym-message` AAD binds `version` / `type` / `suite` / `keyId` / `createdAt`. Sender authentication for the post-quantum path is SLH-DSA-SHA2-256f on every PQ message (T15).
- **createdAt is metadata; window-memory receipts cover re-presentation**: one loaded app window's JavaScript realm keeps a module-local receipt map (`src/features/receipt-cache.ts`), bounded at `MAX_SESSION_RECEIPTS` with oldest-first eviction. A matching ciphertext hash is flagged before plaintext is shown; an authenticated message ID seen with a different ciphertext is refused within the same receipt identity. The map is not shared with another tab or window of the same app. Reload/restart, transient clear, or wipe resets it, and evicted entries become undetectable again. PQ receipts use sender fingerprint, recipient KEM key ID, and the authenticated `messageId` as identity and compare the ciphertext hash for the verdict. Symmetric (`sym-message`) receipts use the symmetric key ID plus ciphertext hash (no inner `messageId`). Neither case authenticates a sender by itself. `createdAt` remains sender-asserted and is never a freshness source. Nothing frame- or assembled-artifact-derived is persisted, so the asset table at §1, T11, T19, and the clean-origin boot gate are unchanged by this work.
- **PQ private identities have no backup/restore feature.**
- **No supported in-app upgrade**: devices that hold or have held protected material (keys, PQ identities, Vault key, or plaintext-bearing session state) operate permanently offline; a new version is installed fresh only after the device has been sanitized. This is a deployment policy, not a browser code-freeze property. If the installed origin becomes reachable, the browser can fetch and activate a replacement service worker. The current app's sentinel-confirmed wipe cannot guarantee that it runs before malicious replacement code. A dedicated clean-origin relay device may stay online for the optical relay only. A simple full format alone does not guarantee erasure on flash/SSD media — use a media-appropriate sanitization procedure (e.g. NIST SP 800-88) or destroy the media when assurance matters.

  Browser-lifecycle evidence checked 2026-10-29: the W3C Service Workers draft's
  [Soft Update](https://w3c.github.io/ServiceWorker/#soft-update) permits browser
  update checks, and
  [skipWaiting](https://w3c.github.io/ServiceWorker/#service-worker-global-scope-skipwaiting)
  permits activation while clients are still using the registration. Google's
  [service-worker lifecycle documentation](https://web.dev/articles/service-worker-lifecycle)
  describes the corresponding replacement lifecycle. Neither
  the lack of upgrade UI nor this repository's no-compatibility policy prevents
  that browser behavior. No service-worker event is a destructive wipe trigger;
  T17/T18 retain sentinel-only evidence.

### Native relay boundary (2026-11-03)

The [native relay host contract](../spec/native-relay.md) is separate from the
web boot/wipe contract. Its bundle excludes key storage, plaintext cryptography,
boot and service workers; structural ciphertext checks retain T19/T21's limits.
It must never be deployed to the full web application's origin.

Do not install a native relay on a key- or plaintext-bearing device, including a
device with a Route A PWA browser profile. Separate identifiers are not protection
from a full-trust process under the same OS user. This is **DEPLOYMENT_ENFORCED**,
as is managing the camera's view of the surroundings. The bundle/UI constraints
are **REPOSITORY_IMPLEMENTABLE**; they cannot establish that the device meets those
requirements.

Store updates are allowed only for the relay. A compromised update, native core,
WebView or OS is an **ARCHITECTURAL_RESIDUAL** whose access is not bounded by the
legitimate relay's behavior. Tauri IPC capabilities do not remove native networking
or OS privileges. Missing web response policies are not restored by one window or
a camera prompt. Actual package permissions, fixed-offline-release interoperability,
runtime/physical-device measurements and independent review are **EXTERNAL_ASSURANCE**.
G0r's feasibility observations do not establish those gates. Offline installations
remain permanently offline and are replaced only after sanitization.

## 5.1 Supply-chain incidents actually detected and handled during initial build-out (2026-07-21)

| Incident                                                                                                                                                                                       | Assessment                                                | Action                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Malware advisory on some versions of `react-hook-form` (MAL-2026-2853: 7.73.0)                                                                                                                  | Bare range rejected based on the registry advisory        | Pinned to safe version `7.82.0` at the time; the package was removed from the dependency graph on 2026-07-30 (never imported) |
| Compromised versions of `eslint-config-prettier` (MAL-2025-6022: 8.10.1/9.1.1/10.1.6/10.1.7)                                                                                                    | Same as above                                             | Pinned to clean version `10.1.8`                                                                          |
| `workbox-build@7.4.1` switched its default `@surma/rollup-plugin-off-main-thread` to a personal fork `@trickfilm400/...@3.0.0-pre1` (matches upstream GitHub v7.4.1 = intentional upstream change) | Judged a reduction of the trust surface (trust downgrade) | Previously aliased to `@surma/...@2.2.3` via `aube.overrides` and verified build behavior; path and alias removed with `vite-plugin-pwa` on 2026-11-02 |
| Only `radix-ui@1.6.4` (the umbrella package) lacked provenance (the adjacent 1.6.3 / 1.7.0-rc are attested)                                                                                     | Not adopted due to a possible supply-chain incident       | Removed the umbrella package; using the provenance-preserving scoped `@radix-ui/react-*` packages         |
| `cbor-extract` install script                                                                                                                                                                   | Unreviewed build scripts are not executed (aube default)  | Operating on the pure-JS path without native acceleration (browsers use the JS path anyway)               |

### Recorded re-check (2026-08-02; advisory status later found stale)

| Target | Status | Notes |
| --- | --- | --- |
| `@noble/post-quantum` exact pin `0.6.1` | Latest; no advisories (repo / GHSA / OSV clean) | Not independently audited (self-audit only). Pin kept |
| `eslint-config-prettier@10.1.8` | Re-checked clean | Supply-chain pin maintained. `react-hook-form` removed 2026-07-30 (incident table above) |
| `sharp@0.35.2` via `wrangler@4.114.0` → `miniflare@4.20260722.0` (exact pin) | **RESOLVED** `GHSA-f88m-g3jw-g9cj` (CVE-2026-33327 / CVE-2026-33328 / CVE-2026-35590 / CVE-2026-35591, GHSA published 2026-07-21); affected versions below 0.35.0 | Current lock contains the fixed version |
| `react-router@8.3.0` (exact; replaced the 7.x-only `react-router-dom` wrapper) | **RESOLVED** `GHSA-qwww-vcr4-c8h2` (published 2026-07-24, high): RSC Mode CSRF bypass; vulnerable `>=7.12.0 <8.3.0` | The vulnerable path (RSC mode with server-executed actions) was never used by this client-only PWA; upgraded to the fixed 8.3.0 regardless |
| `brace-expansion` forced to `5.0.8` via `aube.overrides` (both major lines) | **HISTORICAL CLAIM, STALE WHEN WRITTEN:** recorded as resolving `GHSA-mh99-v99m-4gvg` | Version `5.0.8` was itself vulnerable under `GHSA-rgw5-rvv9-x895`, published 2026-08-03, which bypassed the mitigation this pin existed for. This table's assertion that `aube audit` exited 0 was already stale on 2026-08-02 |
| Routine in-range updates | Applied | `react@19.2.8`, radix-family minors, `wrangler@4.114.0` |
| Toolchain | `node@26.5.0` / `aube@1.32.0` pinned | `mise.toml` |
| FIPS 203 / 204 errata | Prospective corrections; no new technical requirements | NIST workbooks checked 2026-08-02; FIPS 204 workbook updated 2026-07-31. No active API / size impact |

### Remediation re-check (2026-08-08)

The known-advisory set grew from seven findings to eight during remediation.
That growth, and the stale 2026-08-02 audit assertion above, are the incident
history the new CI gate answers; neither is erased by the now-clean result.

| Target | Status | Notes |
| --- | --- | --- |
| `brace-expansion` forced to `5.0.9` for both the `@5` and `@2` selectors | **RESOLVED** `GHSA-mh99-v99m-4gvg` and `GHSA-rgw5-rvv9-x895` | `2.1.4` is also patched; using `5.0.9` for both selectors is a deliberate one-version-in-the-graph decision. Build tooling only; absent from the browser bundle |
| `fast-uri@3.1.5`, `nanoid@3.3.18`, and `undici@7.29.0` forced via `aube.overrides` | **RESOLVED** known advisories; patched versions installed | Build, test, and deploy tooling only; absent from the browser bundle. The `nanoid` pin moved from `3.3.17` on 2026-08-14; see the re-check below |
| Full locked dependency graph | `aube audit` reports no known vulnerabilities on 2026-08-08 | The result is dated; it is not a continuing claim about advisories published later |
| Cosign signer/image v3.1.3 (2026-08-08); installer bootstrap follow-up (2026-10-30) | **REPOSITORY FIXED** high-severity `GHSA-fx35-mq7g-6g98`, published 2026-08-06; affected v3 versions are `<=3.1.2` | The earlier signer/image fix left the installer's embedded v3.0.6 exposed. Merged upstream #252 at `af595e623eec1ede52d6322f53b635d5def0a95a` now embeds the requested v3.1.3 and its vetted hardcoded bootstrap digest (security-review.md §1.6); installer v4.1.2 retains the affected bootstrap. Route A still requires independently authenticated Cosign v3.1.3 or later; recipient provisioning is external. `aube audit` cannot detect this non-npm advisory, and independent rebuild remains mandatory |

### Noble pin-move re-check (2026-08-13)

| Target | Status | Notes |
| --- | --- | --- |
| `@noble/post-quantum` exact pin `0.7.0` | Latest inspected; no advisories for the installed package (repository / GHSA / OSV clean) | Moved from `0.6.1` through the `crypto-noble` unit under owner approval; `aube audit` reported no known vulnerabilities. Independent-audit status remains self-audit only |

### `nanoid` advisory re-check (2026-08-14)

| Target | Status | Notes |
| --- | --- | --- |
| `nanoid` override moved `3.3.17` → `3.3.18` | **RESOLVED** high-severity `GHSA-2v37-7h3g-55p8` (custom generators can loop indefinitely when size is zero); every version below `3.3.18` is affected | The advisory published after the 2026-08-08 sweep recorded above, so the `3.3.17` row was accurate when written and stale by 2026-08-14. Reached only through `postcss` in the build toolchain; absent from the browser bundle. Found by CI `validate`, which runs `aube audit` on every push; scheduled checks were not yet adopted at that time. `aube audit` now reports no known vulnerabilities. This was a targeted remediation, not a full `deps` sweep |

### Build-tool advisory re-check (2026-09-06)

The initial `aube audit` reported six high-severity findings. GitHub Advisory
Database publication dates are 2026-09-01 for browserslist and 2026-09-02 for
fast-uri; these are distinct from the patched npm release dates,
2026-07-21 (`browserslist@4.28.7`) and 2026-08-23 (`fast-uri@3.1.6`).

| Target | Resolved advisory | Affected locked line / issue |
| --- | --- | --- |
| `browserslist@4.28.7` override | [GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx) | `<=4.28.6`; unbounded query-cache growth |
| `browserslist@4.28.7` override | [GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g) | `<=4.28.6`; untrusted custom-statistics crash / prototype write |
| `fast-uri@3.1.6` override | [GHSA-jqff-g426-hqxp](https://github.com/advisories/GHSA-jqff-g426-hqxp) | `>=3.0.0 <3.1.6`; percent-encoded scheme host confusion |
| `fast-uri@3.1.6` override | [GHSA-5jgf-p345-68v8](https://github.com/advisories/GHSA-5jgf-p345-68v8) | `>=3.1.3 <3.1.6`; scheme-relative IDN host confusion |
| `fast-uri@3.1.6` override | [GHSA-f65p-4m7j-42xc](https://github.com/advisories/GHSA-f65p-4m7j-42xc) | `>=3.0.0 <3.1.6`; malformed IPv6 normalization |
| `fast-uri@3.1.6` override | [GHSA-fph4-wmhf-6fwf](https://github.com/advisories/GHSA-fph4-wmhf-6fwf) | `>=3.1.2 <3.1.6`; repeated hostname percent-decoding |

Both paths start at `vite-plugin-pwa@1.3.0` → `workbox-build@7.4.1`:
browserslist is reached through Babel's `@babel/helper-compilation-targets`
and `core-js-compat`; fast-uri through `ajv@8.20.0`, directly and via
`@apideck/better-ajv-errors`. No direct application import was found in `src/`.
These findings concern build-tool inputs; the URI-parser advisories do not
establish application SSRF exposure in this offline PWA.

The two patch versions satisfy their parents' dependency ranges. Lockfile
regeneration preserved all other package versions, integrity values, direct
pins, and overrides. `aube ci` passed and `aube audit` reported no known
vulnerabilities on 2026-09-06. `aube outdated` was reviewed; broader upgrades
were outside this bounded remediation.

### External-security advisory re-check (2026-09-12)

| Affected locked path | Resolution | Build / test / deploy reachability |
| --- | --- | --- |
| `wrangler@4.114.0` → `miniflare@4.20260722.0` → `sharp@0.35.2` | **RESOLVED** [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c); affected `<0.35.4`, exact override `sharp@0.35.4` | Native image code was installed with development/deploy tooling. The application does not import `sharp`, and no repository workflow was found that gives it untrusted HEIF/AVIF; this is not deployed-browser exposure. |
| direct `vitest@4.1.10` → exact `@vitest/mocker@4.1.10` | **RESOLVED** [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9); affected `>=2.1.0 <4.1.11`, Vitest family updated to `4.1.11` | Test-host exposure only. The repository uses Node/jsdom projects, with no browser-mode project or public host binding found; the affected redirect-mock path is not part of the deployed application. |
| `browserslist@4.28.7` → `baseline-browser-mapping@2.10.44` | **RESOLVED** [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv); affected `>=2.0.0 <2.11.0`, exact override `baseline-browser-mapping@2.11.0` | Invalid/conflicting inputs could terminate build/test tooling, whose inputs are repository-controlled. This availability finding does not change browser support or runtime behavior. |

The targeted transaction retained Wrangler, Miniflare, workerd, the exact
`@noble/post-quantum@0.7.1` pin, and the other recorded security pins. It
changes no application protocol, cryptographic suite, runtime network policy,
or user workflow. These are T7 supply-chain remediations, not evidence that the
development environment or dependency ecosystem is benign.

At source commit `118f2172822040ac9c9db5dfc2eb8d82cc7d96a1`, the frozen
install resolved 662 packages and `aube audit --json` exited 0 with
`advisories: {}`, zero findings at every severity, and 779 total dependencies.
This is a dated known-advisory result, not proof that the dependencies are
benign or that unpublished vulnerabilities do not exist.

### External-security advisory re-check (2026-10-12)

| Affected locked path | Resolution | Build / test / deploy reachability |
| --- | --- | --- |
| `vite-plugin-pwa@1.3.0` → `workbox-build@7.4.1` → `@trickfilm400/rollup-plugin-off-main-thread` (aliased to `@surma/rollup-plugin-off-main-thread@2.2.3`) → `ejs` → `jake` → `filelist@1.0.6` → `minimatch@5.1.9`, and `minimatch@10.2.5` (eslint toolchain, `typescript-eslint`, and `workbox-build` → `glob@11.1.0`) → `brace-expansion@5.0.9` | **RESOLVED** [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) (`>=4.0.0 <5.0.10`, first patched `5.0.10`; 2.x `<2.1.5`), [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) (`>=4.0.0 <5.0.11`, first patched `5.0.11`; 2.x `<2.1.6`), [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) (`>=4.0.0 <5.0.12`, first patched `5.0.12`; 2.x `<2.1.7`); exact override `brace-expansion@5.0.12` for both the `@5` and `@2` selectors, keeping the one-version-in-the-graph decision | Build and lint tooling. `aube why` lists `workbox-build@7.4.1` under the importer's `dependencies`: `autoInstallPeers` installs it as a peer of the devDependency `vite-plugin-pwa`, and `package.json` does not declare it. The `devDependencies` roots are `vite-plugin-pwa` and the lint toolchain. No import in `src/`. |
| `workbox-build@7.4.1` → `ajv@8.20.0`, directly and via `@apideck/better-ajv-errors@0.3.7` → `fast-uri@3.1.6` | **RESOLVED** [GHSA-qw65-cvwx-89v3](https://github.com/advisories/GHSA-qw65-cvwx-89v3) (`>=3.0.0 <3.1.7`, first patched `3.1.7`), [GHSA-58mr-gqgx-xq4g](https://github.com/advisories/GHSA-58mr-gqgx-xq4g) (`=3.1.6`, first patched `3.1.7`), [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) (`>=3.0.0 <3.1.8`, first patched `3.1.8`); exact override `fast-uri@3.1.8` | Build tooling: `workbox-build` runs under `vite-plugin-pwa` during `vite build`, with the same `aube why` split as the row above. No import in `src/`; the URI-parser findings do not establish application exposure in this offline PWA. |
| `wrangler@4.114.0` → `miniflare@4.20260722.0` → `sharp@0.35.4` | **RESOLVED** [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) (`<0.35.5`, first patched `0.35.5`): a librsvg flaw reached when sharp decodes SVG can lead to remote code execution on glibc Linux; exact override `sharp@0.35.5`, which ships librsvg 2.63.2 | Development tooling only: `aube why` lists only the devDependency `wrangler`. No repository script invokes Wrangler, and the deploy job downloads `dist` and installs no project dependencies. The application does not import `sharp`. |
| `vite@8.2.1` → `postcss@8.5.25`, `@tailwindcss/vite@4.3.3` → `@tailwindcss/node@4.3.3`, and `jsdom@29.1.1` → `css-tree@3.2.1`, each → `source-map-js@1.2.1` | **RESOLVED** [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) (`>=1.0.0 <1.2.2`, first patched `1.2.2`); new exact override `source-map-js@1.2.2`. The parents' `^1.2.1` already admitted it, but aube refreshes direct dependencies only | Build and test tooling: PostCSS and Tailwind in `vite build`, css-tree inside the jsdom test environment. `aube why` lists only devDependency roots. No import in `src/`. |
| `jsdom@29.1.1` (direct devDependency, also via `vitest`) and `wrangler@4.114.0` → `miniflare@4.20260722.0` → `undici@7.29.0` | **RESOLVED** [GHSA-rfgv-xxqx-mfg5](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5) (`>=7.0.0 <7.29.1`), [GHSA-w293-vg96-wgc3](https://github.com/advisories/GHSA-w293-vg96-wgc3) (`>=7.24.1 <7.29.1`), [GHSA-rx4f-c7p8-82vq](https://github.com/advisories/GHSA-rx4f-c7p8-82vq) (`>=7.0.0 <7.29.1`), [GHSA-pmjh-fq2x-6v4x](https://github.com/advisories/GHSA-pmjh-fq2x-6v4x) (`>=7.11.0 <7.29.1`), [GHSA-3xpg-4rpp-hhhm](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm) (`>=7.15.0 <7.29.1`), [GHSA-3wwx-pv8p-q78v](https://github.com/advisories/GHSA-3wwx-pv8p-q78v) (`>=7.28.0 <7.29.1`), [GHSA-2jfj-6hjv-fm6j](https://github.com/advisories/GHSA-2jfj-6hjv-fm6j) (`>=7.0.0 <7.29.1`), [GHSA-8436-99hf-9mmv](https://github.com/advisories/GHSA-8436-99hf-9mmv) (`>=7.0.0 <7.29.1`), [GHSA-r53p-7pc4-xj5r](https://github.com/advisories/GHSA-r53p-7pc4-xj5r) (`>=7.0.0 <7.29.1`), [GHSA-2gqq-gqf2-x968](https://github.com/advisories/GHSA-2gqq-gqf2-x968) (`>=7.1.0 <7.29.1`), each first patched in `7.29.1`; exact override `undici@7.29.1` | Test and development tooling: jsdom is the Vitest UI environment, and nothing in the repository starts Miniflare. `aube why` lists only devDependency roots. No import in `src/`. |

Scheduled external-security maintenance first failed on 2026-09-29 with three
findings and reported eighteen by 2026-10-11 (8 high, 7 moderate, 3 low); the
2026-09-28 run had passed. The workflow produced its failure signal as
designed. That says nothing about remediation timeliness or about
installations already operating offline.

The transaction retained Wrangler, Miniflare, workerd, the exact
`@noble/post-quantum@0.7.1` pin, and every other pin and override. The lock
replaced 31 package records: the five packages above, 16 `@img/sharp-*`
platform packages (`0.35.4` → `0.35.5`), and 10 `@img/sharp-libvips-*`
packages (`1.3.3` → `1.3.4`). The other 748 records stayed byte-identical,
integrity included. Every replaced version kept its npm provenance status,
publisher, and maintainers, and its lock integrity matches the registry. The
new Linux binaries declare `libc`, so a glibc host no longer installs the two
musl-only packages: a frozen install now resolves 660 packages instead of 662.
Loaded through the `wrangler` → `miniflare` resolution, sharp `0.35.5` reports
libvips 8.18.7 and librsvg 2.63.2. No application protocol, cryptographic
suite, runtime network policy, or user workflow changed. This is a targeted T7
remediation, not a full `deps` sweep, and not evidence that the dependency
ecosystem is benign.

At source commit `7f18508e48817f7664303ada52435b4681877441`, the frozen
install resolved 660 packages and `aube audit --json` exited 0 with
`advisories: {}`, zero findings at every severity, and 779 total dependencies.
This is a dated known-advisory result, not proof that the dependencies are
benign or that unpublished vulnerabilities do not exist.

### External-security advisory re-check (2026-10-25)

The 2026-10-24 scheduled [maintenance run](https://github.com/transparent-pegasus/qr-crypt/actions/runs/40089131460)
at `c7c2e5c8f0dc23b112c11c86296518ced5a6ff91` reported 17 findings
(3 high, 10 moderate, 4 low). The same frozen graph reproduced all 17 locally.
This is a targeted, `REPOSITORY_IMPLEMENTABLE` T7 remediation; unlike the
tooling-only 2026-10-12 update, it also changes the application's Zod validator.

| Affected locked path | Resolution | Reachability |
| --- | --- | --- |
| Direct `zod@4.4.3`, also under `eslint-plugin-react-hooks@7.1.1` and its `zod-validation-error` peer | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), affected `<4.6.6`, first patched `4.6.6`; direct range raised to `^4.6.6` and exact override `4.6.6` also replaces the lint copy | Runtime environment, key, and envelope schemas import Zod. The advisory concerns oversized constrained arrays, sets, and maps; these schemas use objects and byte-length refinements, with separate wire/CBOR allocation guards. No exact-stack exploit is established; the vulnerable library is replaced regardless. |
| Direct `vite@8.2.1`, also used by the React/Tailwind/PWA plugins and Vitest | [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm), [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22), [GHSA-vfpm-58rq-9qcg](https://github.com/advisories/GHSA-vfpm-58rq-9qcg), [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw), [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv), [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw); each affects `>=8.2.0 <=8.2.3`, first patched `8.2.4`; direct range raised to `^8.2.4`, locked `8.2.4` | Development/test server and build host. The findings include filesystem-boundary bypasses, editor-launch handling, and middleware script execution. Vite's server is not shipped in the static PWA. |
| Direct `vitest@4.1.11` -> exact `@vitest/mocker@4.1.11` | [GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8) (`>=2.1.0-beta.7 <4.1.12`) and [GHSA-xp26-3454-mjgp](https://github.com/advisories/GHSA-xp26-3454-mjgp) (`>=4.1.11 <4.1.12`), first patched `4.1.12`; direct range raised to `^4.1.12`, sibling family locked together at `4.1.12` | Test-host mock registration/redirect handling. This repository configures Node/jsdom projects, not Vitest browser mode; these packages are not deployed application imports. |
| `workbox-build@7.4.1` -> `ajv@8.20.0`, directly and via `@apideck/better-ajv-errors` -> `fast-uri@3.1.8` | [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) (`>=3.0.0 <3.1.9`), [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr) (`>=3.1.3 <3.1.9`), [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h) and [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) (both `>=3.0.0 <3.1.9`); each first patched `3.1.9`; exact override `3.1.9` | URI parsing/normalization in build tooling. Workbox is an auto-installed peer of the devDependency `vite-plugin-pwa`; no `fast-uri` import in `src/`. |
| `jsdom@29.1.1` and `wrangler@4.114.0` -> `miniflare@4.20260722.0` -> `undici@7.29.1` | [GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c) (`>=7.18.0 <7.30.1`), [GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685) (`>=7.0.0 <7.30.1`), [GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472) (`>=7.15.0 <7.30.1`); each first patched `7.30.1`; exact override `7.30.1` | Test/development HTTP client: content-decoding and EventSource resource exhaustion, and integrity-token handling. No application import; nothing in the repository starts Miniflare. |
| `workbox-build@7.4.1` -> `@rollup/plugin-terser@1.0.0` -> `serialize-javascript@7.0.7` | [GHSA-m5mm-p8h7-m29v](https://github.com/advisories/GHSA-m5mm-p8h7-m29v), affected `<7.1.3`, first patched `7.1.3`; new exact override `7.1.3` | Build-time serialization used by the minifier. The advisory concerns embedding serialized functions in HTML; no application import or demonstrated deployed-browser exploit. |

Vite `8.2.4` also raises its PostCSS/Rolldown dependency floors. Its selected
graph resolves PostCSS `8.5.31`, Rolldown `1.2.15`, matching native bindings,
and `@oxc-project/types@0.155.0`; obsolete Rolldown WASI helpers disappear.
The cryptographic, QR-reader, Wrangler/Miniflare, and remaining override pins
are retained. All 787 package records shared with the old graph remain
byte-identical, including integrity; the 31 new records' integrity values
match the npm registry. Registry metadata advertises no provenance downgrade;
`fast-uri` changes to trusted publishing with provenance, as recorded in its
[official security release](https://github.com/fastify/fast-uri/releases/tag/v3.1.9).

The [Zod `v4.6.6` release](https://github.com/colinhacks/zod/releases/tag/v4.6.6)
reports that six malicious commits pushed with a compromised git credential
were reverted and never published to npm. Its npm provenance statement names
`284243fb0d6532665afdc9239188773bb624f73c`; GitHub reports the same tree
`67baa8ff8a4500af08caea054afafcdbc26266b3` for that commit and the retained
`9c219833c3a3764fa1f1ea9c5ecec8254a63c0b1`, matching the release's
history-rewrite explanation. This checks published metadata and source-tree
identity, not the attestation signatures or independent source-to-package
reproduction; it does not prove benign source or an uncompromised publisher.

The updated frozen graph passes `aube ci`; `aube audit --json` reports
`advisories: {}`, zero findings at every severity, and 774 total dependencies
on 2026-10-25. This targeted remediation does not update offline installations,
change the physical/operational environment catalog, or complete a full
freshness sweep or independent security review.

**2026-09-07 Noble decision.** The exact post-quantum pin is `0.7.1`, with
exact ciphers/curves/hashes `2.4.0`. Active cleanup, option handling,
transitive reachability, provenance limits, errata, and local verification
are recorded in [security-review.md](security-review.md) §1. No unrelated
dependency moved; no application exploit or exact-stack assurance was
demonstrated. The 0.7.0 row above is the dated 2026-08-13 decision.

### Deployment/decoder graph reconciliation (2026-10-29)

Release-track commit `505de894faf1601736d2cacc15c96e88fd1d7186` removes the
unused root Wrangler 4.114.0 dependency, its exclusive Miniflare/workerd/sharp
subtree, and the unreachable sharp override. Both Pages actions explicitly
select separately assessed Wrangler 4.155.0; action-installed tools do not
inherit root overrides. The decoder moves from exact 3.1.2 to 3.1.6, with its
required children only; Noble stays 0.7.1. Package/source evidence is recorded
in [security-review.md](security-review.md) §1.

The release track's before/after `aube audit --json` both exit 1 on the existing
low-severity [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4):
`deepmerge@4.3.1` via `workbox-build`. The advisory, checked 2026-10-29, affects
`>=4.2.0 <=4.3.1` and lists no patched version. This is build-tool dependency
exposure; no application exploit was demonstrated. The dated 2026-10-25
zero-advisory result above is historical. At that assessment, the integrated
audit gate still required resolution or an explicit outstanding blocker; no
audit bypass or successful `deps` freshness stamp followed from that reduction.

### Locked deploy toolchain (2026-11-02)

Wrangler 4.155.0 is now an exact dependency in `deploy/package.json`;
`aube -C deploy ci` installs its reviewed graph from committed
`deploy/aube-lock.yaml`, independently of root overrides. Pinned aube 1.32.0
resolved 35 packages, leaving the `esbuild@0.28.2` and
`workerd@1.20261023.1` build scripts unexecuted by default. The locked CLI's
version smoke prints `4.155.0`; `aube -C deploy audit` prints
"No known vulnerabilities found". `validate` installs, audits, and
version-smoke-tests this graph on every push and pull request targeting
`main` or `dev`; daily/manual security maintenance also installs and audits it.
The deploy job invokes that binary from `${{ runner.temp }}` with
`contents: read` only; Cloudflare credentials are scoped to the upload steps.
GitHub Deployment records are no longer created. This deploy-only audit is
separate from the root graph's audit (the root deepmerge residual below was
resolved by removing the generator chain) and does not establish benign
tooling, runner integrity, or source-to-binary correspondence. See
[security-review.md](security-review.md) §1 for the dated selection evidence;
the 2026-10-29 action-based installation above is historical.

### Deepmerge residual recorded 2026-10-30 (resolved by removal 2026-11-02)

**RESOLVED by removal, 2026-11-02:** the affected build path is gone; see the
service-worker generator removal record below. The following retains the
2026-10-30 assessment and its then-blocked audit result.

The 2026-10-29 advisory assessment found no published fixed dependency path:
`vite-plugin-pwa@1.3.0 -> workbox-build@7.4.1 -> @rollup/plugin-node-resolve@16.0.3 -> deepmerge@4.3.1`.
The assessed PWA 2.0.0 release retains the affected Workbox dependency.

The defect was reproduced as attacker-controlled inherited data on a returned
object. In the reviewed graph, the resolver's sole
[deepmerge call](https://github.com/rollup/plugins/blob/node-resolve-v16.0.3/packages/node-resolve/src/index.js)
clones fixed internal defaults before freezing `DEFAULTS`; ordinary caller
options use object spread. No QR, ciphertext, request, package metadata or
other untrusted operand reaches that merge under the reviewed source and
normally functioning Node assumptions. This bounds observed reachability;
it establishes no application exploit or protection from build-host/supply-chain
compromise.

The assessment's unfiltered `aube audit` still exited 1 with one low-severity
finding. The source bound is not an audit pass or a suppression rationale.
At that assessment, the unchanged audit gate remained blocked and root
integration verification was pending. Closure required a vetted dependency
path that removes the finding, a passing unfiltered audit, and the required
integrated checks.
No new passing freshness stamp is supported by this assessment.

CI `validate` runs `aube audit` unconditionally after `aube ci` on every
push and pull request targeting `main` or `dev`. D5 was superseded by owner
approval on 2026-09-07: external scheduled/manual maintenance must also audit
the lock and compare the exact Noble pin with the latest upstream release.
The 2026-10-29 extension adds the exact decoder pin; both checks run even if
one fails, and an unassessed release or fetch error fails the monitor. The implementation and passing local tests are recorded in
[deployment.md](../develop/deployment.md); hosted execution is separate evidence.
These checks never update an offline installation. The freshness review
remains responsible for the written advisory record.

### Glob/minimatch advisory remediation (2026-10-31)

A fresh audit of the PR #129 graph found two moderate advisories published
on 2026-10-30, in addition to the retained deepmerge finding:

| Advisory | Resolved before | Exact override | Reason |
| --- | --- | --- | --- |
| [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) | `glob@11.1.0` through `workbox-build@7.4.1` | `glob@14.0.3` | AbortSignal cancellation could leave traversal running; patched floor is 14.0.2. |
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) | `minimatch@10.2.5` in lint/type-analysis and glob; `5.1.9` through filelist | `minimatch@11.0.3` | Pattern preprocessing could amplify glob parts and exhaust resources; patched floor is 11.0.1. |

Workbox 7.4.1 still requests glob 11, and the lint/filelist parents still
request affected minimatch majors. Exact overrides close every installed
path while retaining those parent versions. The only newly required children
are `path-scurry@3.0.0` and `@isaacs/nonrecursive-glob-match@1.0.3`; the obsolete
glob CLI subtree is removed. Existing protective overrides remain.

Registry tarball SHA-512 integrity was checked, and the annotated upstream
tags match registry gitHead values: glob
`fc93fd5dab2bd40ea02681e8a1f027dacca216ce`, minimatch
`b0c2aa83161cb6aaa19fa2e612f0b64edffd18ee`. These descend the reviewed fixes
[glob 4682e8c](https://github.com/isaacs/node-glob/commit/4682e8c9babee1b385202ede36389634e12076d7)
and [minimatch 77a0f5c](https://github.com/isaacs/minimatch/commit/77a0f5c4b80bdc641c3c930a1d9edf5ad2db57f8).
The pinned changelogs and actual consumers were checked for the major changes:
Workbox uses `globSync`; ESLint/type-analysis use named `minimatch` or
`Minimatch.match`; filelist uses `minimatch.match`. None uses the removed
glob CLI or minimatch RegExp-building APIs. A production rebuild with the same
source-SHA input produced the same 28 files and SHA-256 hashes as before the
overrides. These checks bound compatibility and package identity; they do
not establish benign upstream source or independent source-to-package reproduction.

On 2026-10-31, the unfiltered audit reported only `deepmerge@4.3.1`
([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)) and
exited 1. Its version, integrity and dependency path were unchanged. Per the
owner's 2026-10-31 instruction, it was left awaiting an upstream fix; that
remediation introduced no removal, replacement, override or audit exception.
Noble 0.7.1 and zxing-wasm 3.1.6 remain exact. Override removal conditions are registered in
[targets.yaml](../../.claude/skills/freshness/targets.yaml); this remediation does not supply a passing audit,
release approval or a new passing freshness stamp.

### Service-worker generator removal (2026-11-02)

The worker now builds from `src/sw/service-worker.ts` using only the four
Workbox runtime dependencies (`workbox-core`, `workbox-precaching`,
`workbox-routing`, `workbox-strategies`, each `^7.4.1`). The precache generator
is `scripts/precache-manifest.mjs`; the static manifest lives in
`public/manifest.webmanifest`. Removing `vite-plugin-pwa`, `workbox-window`
and the auto-installed `workbox-build` chain reduces the locked graph from
713 to 439 package versions (274 removed, measured against integration tip
`8d1199e`).

| Former build path | Status on 2026-11-02 |
| --- | --- |
| `workbox-build` → resolver → `deepmerge@4.3.1` ([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)) | **RESOLVED by removal**; no audit exception |
| `workbox-build` → `glob` (formerly `11.1.0`, [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)) and the OMT/filelist `minimatch@5.1.9` path | Removed, including the glob override; `minimatch@11.0.3` remains overridden for eslint/typescript-eslint |
| `@trickfilm400/rollup-plugin-off-main-thread` alias to `@surma/rollup-plugin-off-main-thread@2.2.3` | Path and override removed |
| `workbox-build` → terser plugin → `serialize-javascript` ([GHSA-m5mm-p8h7-m29v](https://github.com/advisories/GHSA-m5mm-p8h7-m29v)) | Path and override removed |
| `workbox-build` → AJV → `fast-uri` | Path and override removed; the earlier advisory records above remain historical |

The now-unreachable `brace-expansion@2` override is also removed. Eight
overrides remain: `brace-expansion@5`, `minimatch`, `browserslist`, `nanoid`,
`undici`, `zod`, `baseline-browser-mapping`, and `source-map-js`.
Unfiltered `aube audit` exits 0 on 2026-11-02 and prints:

```text
No known vulnerabilities found
```

This closes the recorded deepmerge audit blocker by removing its dependency
path. The result is a dated known-advisory check, not proof of benign source
or independent review. No `last_checked` stamp or release approval follows.
The sentinel remains NetworkOnly and excluded from precache; the browser
replacement residual in §5 and the permanently-offline deployment policy remain.

### Current locked-graph recheck (2026-11-03)

The unchanged locked graph's unfiltered `aube audit --json` exited 0 with no
advisories and zero vulnerabilities in every severity across 439 dependencies.
The exact Noble and decoder pins matched the inspected official latest
releases; exact-version GitHub/OSV queries returned no entries. No package,
lockfile, pin, or override changed in this review. This dated result does not
establish absence of unknown vulnerabilities or release approval. Primary-source
details and local verification: [security-review.md](security-review.md) §§1 / 1.9.

### v3 post-quantum supply chain (2026-12-02)

The v3 cutover adds no npm package and moves no pin. It selects SLH-DSA from the
already pinned Noble package and adds HQC-256 as vendored upstream source that
this repository compiles itself.

| Component | Status on 2026-12-02 | Notes |
| --- | --- | --- |
| `@noble/post-quantum` exact `0.7.1` | Still the official latest release (published 2026-08-27); the exact-version GitHub advisory query and OSV query returned no entries | Now supplies ML-KEM-1024 and SLH-DSA-SHA2-256f; ML-DSA is no longer imported. Not independently audited ([security-review.md](security-review.md) §1) |
| `vendor/hqc-5/` | 27 C/H files and `LICENSE` from `gitlab.com/pqc-hqc/hqc` tag `v5.1.0` (commit `06567ccbad10580d78dd7863b15d23f41076d57f`, Public Domain), byte-identical and locked by `vendor/hqc-5/SHA256SUMS`; `.gitattributes` exempts them from line-ending conversion | Trust rests on that upstream tag. The reference C is not independently audited and is unmasked |
| `native/hqc5-wasm/` | In-repository bridge and `wasm32` portability headers | `parameters.h` redefines upstream `BITMASK` with a 64-bit shift, removing a 32-bit shift-count undefined behavior on `wasm32`; `-Werror=shift-count-overflow` guards it. Not independently audited |
| `zig 0.16.0` | Scoped pin in `native/hqc5-wasm/mise.toml`, installed by mise only in CI `validate`, the release `build` job, Route A rebuilds, and deliberate developer rebuilds | Reproduction shows the committed module equals what this compiler emits from these sources. It cannot detect a compiler that every rebuilder obtained in the same compromised form |
| `src/crypto/pq/wasm/hqc5.wasm` | 32,081 B, SHA-256 `1563aa54fae744bfdd931c850c6aea8bbacad9095a7a7d9b77c10c44be2320ab`, zero imports; `aube run check:hqc-wasm` rebuilt it bit-for-bit on Linux x86-64 | Cross-OS reproduction is unmeasured |
| Locked graphs | Root `aube audit --json` exited 0 with no advisories and zero vulnerabilities at every severity across 440 dependencies; `aube -C deploy audit` printed "No known vulnerabilities found" | The lockfiles did not change for v3. A dated known-advisory result only |
| `zxing-wasm` exact `3.1.6` | The official latest release is `v3.1.8` (published 2026-11-24); `scripts/check-assessed-releases.sh` fails as designed | Not assessed or moved by the v3 change. The `deps` unit owns the release, advisory, provenance, and WASM assessment before any pin move |

### Native yanked-crate fix (2026-12-04)

`cargo deny --locked check` failed the Native relay `dependencies` job on `dev`
([run 47114659595](https://github.com/transparent-pegasus/qr-crypt/actions/runs/47114659595)).
`native/desktop/Cargo.lock` resolved `pin-project-lite 0.2.17`, and `deny.toml`
sets `yanked = "deny"`. On 2026-12-02 upstream yanked 0.2.7 to 0.2.18; its
`CHANGELOG.md` marks each one "yanked due to a bug fixed in 0.2.19". The
[v0.2.19 fixes](https://github.com/taiki-e/pin-project-lite/releases/tag/v0.2.19)
reject macro inputs that violated the pin drop guarantee or bypassed the macro's checks.
The lockfile now resolves 0.2.19. It is the only unyanked release that satisfies
both `tokio 1.54.1` (`^0.2.11`) and `tracing 0.1.44` (`^0.2.9`). No other lockfile
entry, direct pin or `deny.toml` rule changed.

| Item | Evidence on 2026-12-04 |
| --- | --- |
| Reachability | Transitive only: `tokio 1.54.1` and `tracing 0.1.44` in the `x86_64-pc-windows-msvc` graph. `Cargo.toml` does not name it |
| Registry | crates.io checksum `f120c8d5021b34abd2f2ffd7ee96687cbcd6c54a3e68d86b6169f4a5cd480ffe`, equal to the SHA-256 of the downloaded `.crate`. Its `.cargo_vcs_info.json` records commit `84b4841c36fc562b54b8c4be8f31d741cf20dc83` ("Release 0.2.19"), which tag `v0.2.19` points to. The upstream release workflow published it by trusted publishing ([run 46925828525](https://github.com/taiki-e/pin-project-lite/actions/runs/46925828525), `workflow_dispatch` on `main` at `0b63b659bdb1f75a7615eaf8d6a7fa60a14eaaf1`, the parent of that commit) |
| Package | Library only, licensed `Apache-2.0 OR MIT`. `build = false`: no build script. No normal dependencies; `build-context` and `static_assertions` are dev-dependencies |
| Advisories | The GitHub advisory query for Rust `pin-project-lite` returned no entries. The RustSec advisory database has no `crates/pin-project-lite` entry |
| Result | [Run 47234663425](https://github.com/transparent-pegasus/qr-crypt/actions/runs/47234663425), on commit `269f983` with this lockfile: `cargo deny --locked check` printed `advisories ok, bans ok, licenses ok, sources ok`. `cargo audit` reported only three allowed warnings: `chrono` RUSTSEC-2026-0543 and `proc-macro-error` RUSTSEC-2024-0370 (unmaintained), and `glib` RUSTSEC-2024-0429 (unsound). None of the three is in the `x86_64-pc-windows-msvc` graph |

This dated result does not establish that no unknown vulnerabilities exist. The
`native-relay-deps` freshness unit stays unstamped: this fix did not do the
unit's full refresh. That refresh also covers upstream evidence for Tauri, Wry,
Tao, the Windows bindings and the toolchain, and its runtime inspections.

### Decoder pin move to zxing-wasm 3.1.8 (2026-12-04)

The camera decoder moves from exact `zxing-wasm` 3.1.6 to exact 3.1.8, the
official latest release (published 2026-11-24). The owner requested the
assessment and this pin move. Only `zxing-wasm` moved in the lockfile.
`type-fest` 5.10.0 and its child `tagged-tag` 1.0.0 left the graph: 3.1.8 no
longer depends on `type-fest`, and `tagged-tag` had no other parent. Noble stays
at exact 0.7.1. The release bundles ZXing-C++ v3.2.0. Its notes cover v3.1.1 to
v3.2.0 and list two fixed, externally reported security vulnerabilities without
naming the commits. 3.1.6 already shipped part of that range, including an
externally reported `tryDenoise` heap-buffer-overflow fix, so those two may
predate this move. The decoder parses attacker-controlled camera pixels (T5).
For QR Crypt's `QRCodeModel2`-only reader, the added range brings QR detector
undefined-behavior and assertion fixes and an image-size overflow check. These
are upstream dispositions, not a demonstrated QR Crypt exploit.

Tarball integrity, publish and SLSA provenance subjects, registry signatures,
the source diff, the reader WASM hash and the packaged ZXing-C++ commit are
recorded in [security-review.md](security-review.md) §1. The exact-version
GitHub advisory and OSV queries returned no entries on 2026-12-04, and
`scripts/check-assessed-releases.sh` now reports both pins matching their
official releases. The residuals in security-review.md §1 still apply:

- the decoder is not independently audited;
- the published WASM has not been reproduced from source;
- the decode cost on physical phones is unmeasured;
- ZXing-C++ v3.2.1's QR decoder conformance checks and further
  undefined-behavior fixes are in no zxing-wasm release yet. A later zxing-wasm
  release will trip `scripts/check-assessed-releases.sh` again.

## 6. Mapping to verification

- Zero external transmission: e2e tests confirm that every in-page network request has origin self only, plus CSP headers
- Plaintext non-persistence / cleanliness of the localStorage allowlist `{oc-theme, oc-lang, oc-offline-ack-pending, oc-online-tab}`, the pending value `"1"`, and the tab value `top`/`relay`: integration and e2e tests
- Decryption failure on AAD mismatch, tampering, and wrong keys: unit tests
- IV uniqueness and length: unit tests
- Strong-confirmation and warning UI: UI tests
- Session receipt cache (first-seen / already-received / message-id-reused, bound, wipe clear): `tests/unit/receipt-cache.test.ts`
- Decrypt-page replay gate, `MESSAGE_ID_REUSED` refusal, and identity-unconfirmed alert: `tests/ui/decrypt-page.test.tsx`
- `hkdfSalt` absent from every active schema, encoder, decoder, and type; an old-format envelope carrying it rejected rather than migrated; the 131-byte overhead and 853-byte symmetric ceiling; identical plaintext still producing distinct ciphertext; a one-bit `iv` mutation still failing to open (T9 / T21): `tests/pq/hkdf-salt-wire-removal.test.ts`, `tests/pq/hkdf-salt-derivation.test.ts`
- Shared OCF2 frame-guard refusal of multi-frame `sym-message` /
  `symmetric-key`, including relay capture/playback refusal before state or
  output while legal single-frame symmetric and multi-frame PQ transfers remain
  accepted (T19 / T21): `tests/unit/relay-frames.test.ts`,
  `tests/ui/online-relay.test.tsx`,
  `tests/pq/maximum-policy-boundaries.test.ts`
- Unicode format characters in decrypted plaintext counted by code point, ordinary English / Japanese / CJK / emoji / combining marks not flagged, and the rendered plaintext left byte-identical while the alert is shown (T21): `tests/unit/suspicious-format-characters.test.ts`, `tests/ui/decrypt-page.test.tsx`
- The six non-CSP security headers actually served, and the `<meta name="referrer">` fallback present in the built page (§2): `tests/e2e/security.spec.ts`
- v3 composite KEM: a one-bit change in either ciphertext half runs both decapsulations and fails closed without exposing plaintext; a stored public-key half that does not regenerate from its seed, or a Vault AAD from another role, fails before any decapsulation; the derived key matches an independent re-derivation from qr-protocol-v3.md (T1 / T13 / T14): `tests/pq/decrypt-orchestrator.test.ts`, `tests/pq/composition-golden.test.ts`, `tests/pq/worker-hygiene.test.ts`, `tests/pq/vault.test.ts`
- `hqc5.wasm`: zero imports, fixed memory layout, byte-identical vendored sources and bit-for-bit rebuild, upstream HQC-5 v5.1.0 vectors, the startup known-answer test, linear memory restored after every call, and a tampered module latching `WORKER_UNAVAILABLE` (T5 / T13): `tests/unit/hqc5-wasm-build.test.ts`, `tests/pq-vectors/hqc5-v51-kat.test.ts`, `tests/pq/provider.test.ts`, `tests/pq/worker-integration.test.ts`
- Post-quantum providers and `hqc5.wasm` absent from the browser main thread and the relay bundle: `tests/pq/main-thread-isolation.test.ts`, `tests/integration/relay-bundle-build.test.ts`
- WebAssembly refused: every post-quantum entry point gated with the notice while symmetric paste works (T8): `tests/ui/pq-wasm-gating.test.tsx`, `tests/e2e/security.spec.ts`
- `hqc5.wasm` precached at its recorded hash and used offline with no request leaving the origin: `tests/e2e/offline-pwa.spec.ts`
- `DB_VERSION = 5` deletes every v4 store, while a same-version row holding a retired algorithm stays boot-readable and normalizes to `A256GCM` (T17): `tests/integration/storage.test.ts`

## 7. Post-quantum addendum — v2 2026-07-22, v3 2026-12-02

Contract: this document together with `docs/spec/qr-protocol-v3.md` / `docs/spec/qr-protocol-v2.md` / `docs/spec/boot-and-reset-v2.md` / `docs/security/security-review.md`.

| ID  | Asset / threat                                | Countermeasures                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Residual risk (explicit)                                                                                                                                                                                                                              |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T13 | Theft of PQ seeds (ML-KEM 64B / HQC 32B / SLH-DSA 96B) | Only seeds are stored (expanded keys never persisted), each from its own CSPRNG draw and AES-GCM encrypted under a non-extractable Vault key. Each AAD binds identityId/role/algorithm/keyId/publicKeySha256 for its own component, and after decryption a seed is not used until its public key regenerates to an exact match; on decrypt, both KEM halves must match before either decapsulation. The HQC seed is also its 32-byte decapsulation key                                                                                                                                                                                                                                  | Malicious code that runs first on the same origin can use the Vault key (a known Web Crypto boundary)                                                                                                                                                  |
| T14 | Harvest-now-decrypt-later attacks             | The sole active PQ suite is `ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` (`MLKEM1024_HQC256_SLHDSA256F_A256GCM` in the UI; the shipped product default is the symmetric `A256GCM`, see `.env.prod`). Its message key is HKDF-SHA-512 over both an ML-KEM-1024 (module-lattice) and an HQC-256 (quasi-cyclic code) shared secret, bound to both public keys and ciphertexts, so a harvested `OCM3` stays confidential while either KEM resists the adversary. This replaces v2's reliance on one structured-lattice family for both confidentiality and signatures (security-review.md NSR-07). It answers the 2026-11-30 publications: Anthropic's four lattice papers with a Lean 4 formalization ([anthropics/formal-math](https://github.com/anthropics/formal-math/tree/main/lattices)), led by *Galactic quasi-polynomial quantum algorithms for integral and module lattices*, and the Cryptography Incident Review Group's [initial assessment](https://cirg.org/statements/1/), both read 2026-12-02. CIRG reports a quantum quasi-polynomial-time algorithm for some Ring- and Module-LWE versions. Against ML-KEM and ML-DSA its cost is galactic (even 2^1000 quantum operations fall far below it for ML-KEM-512 and ML-DSA-44), and its speedup grows with the ring degree, not the module rank those standards scale. CIRG expects the attack to improve and encourages hybrids of different mathematical foundations. No practical attack on ML-KEM-1024 is claimed or demonstrated here. Removed wire/profile vocabulary is rejected at active boundaries; boot's read-only retired-algorithm preference exception is §4. Forward secrecy advances only at the granularity of identity (or symmetric-key) rotation followed by explicit discard: rotation creates a new generation but deliberately retains each superseded generation as a decrypt recipient. PQ decrypt re-resolves the recipient from storage immediately before invoking the Worker, and PQ encrypt re-resolves both the recipient bundle and the signing identity by id inside `encryptMessage`, so `encryptPq`'s revocation, trust, and status rejections apply to what storage holds at action time rather than to a page's cached object. Symmetric encrypt and decrypt do the same: encrypt re-resolves via `getActiveKeyRecord` and decrypt via `getKeyRecord` at action time, and the record storage returned is the one handed to `sealSymMessage` / `openSymMessage` — a rotated id is not followed to the new active head, it fails as `KEY_NOT_FOUND`. The saved-key UI can discard superseded generations | Every envelope captured for a superseded generation remains decryptable until that generation is explicitly discarded. Discard is a best-effort logical delete and does not assure the bytes leave the storage medium. A PQ delete can land after the action-time lookup but before the Worker call. A symmetric rotation or deletion that lands after the action-time lookup but before or during the Web Crypto call is a disclosed race, the same shape the PQ path leaves open; a lifecycle write observed before the lookup is honoured. Re-resolution does not add forward secrecy, which still advances only at rotation followed by explicit discard. Any `PostQuantumIdentity` / key record already held in another context is likewise outside deletion's memory boundary. Neither noble nor `hqc5.wasm` is independently audited, and neither JavaScript nor WebAssembly guarantees side-channel resistance (security-review.md; environment-threat-catalog.md E5). HQC-256 implements the HQC v5.1.0 reference, not a finalized FIPS standard; a later standardized HQC would be a new protocol version. The hybrid helps only when one KEM family fails: it adds nothing against a shared failure (the Worker's CSPRNG, HKDF-SHA-512 or AES-256-GCM, the combiner code, or the device). `OCM2` ciphertexts captured before the v3 cutover keep their v2 protection (ML-KEM-1024 alone); v3 cannot re-protect them |
| T15 | Sender impersonation                          | Sign-then-Encrypt (SLH-DSA-SHA2-256f, the FIPS 205 stateless hash-based signature, with a context that binds SHA-256 of the recipient's composite KEM public key and 32 bytes of hedged randomness per signature, so authenticity no longer rests on structured lattices; suite `ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` — signing is mandatory on every PQ message), body not displayed until signature verification succeeds, signing-key ID kept inside the encryption. The context binds the recipient's key, not its attacker-assertable `kem.keyId`: if a recipient re-seals the unchanged signed message to someone else (sign-then-encrypt surreptitious forwarding), the signature fails there as `SIGNATURE_INVALID`, even when the forwarder's own bundle copied that person's `kem.keyId` (qr-protocol-v3.md §6). Signing-key resolution is an exact unique-index lookup (`findBundleBySigningKeyId`); revoked records are treated as unknown. Signature validity and identity confirmation are separated in the decrypt UI: the success colour applies only when `trust === "fingerprint-confirmed"`, and an unverified sender gets a separate destructive identity alert above the plaintext. Symmetric messages share a key rather than a signature and do not claim sender authentication | A signature only means "valid against a stored public key". Mapping to a person requires out-of-band fingerprint comparison (distinguished by trust state). The recipient binding stops a forwarded signature from verifying for another key; it cannot stop a recipient from disclosing the plaintext. SLH-DSA-SHA2-256f rests on SHA-256/SHA-512 properties; its Noble implementation is unaudited and not constant-time (E5) |
| T16 | Mixing / tampering in multi-QR transfers      | `transferId` separation and immutable metadata matching; a conflicting duplicate index or mixed transfer is `FRAME_MISMATCH`. On completion the offline assembler checks index coverage, total length, canonical CBOR, and the declared artifact type before any cryptographic processing. Frames no longer carry `payloadSha256`, removing a deterministic cross-transfer correlator that anyone with a frame could read. A `pq-message-v3` is authenticated later by its inner AEAD tag and signature. OCI3 has no AEAD; its authenticity depends entirely on the out-of-band fingerprint comparison, and a bundle cannot become an encryption recipient until that comparison is confirmed | Assembly no longer detects a single changed chunk when the changed bytes still decode as canonical CBOR of the declared artifact type; this measured case now completes assembly. For `pq-message-v3`, the inner AEAD tag catches the change later. For OCI3, the out-of-band fingerprint comparison is the remaining detection boundary |
| T17 | Residual data on online exposure              | wipe-on-online (ON by default; preference-gated; fires only when network-confirmed; the boot state machine runs ahead of the Router). Permanently turning it OFF through the owner-required settings surface requires the typed phrase and acknowledgment used by its strong confirmation, and a persistent warning remains while it is OFF. An armed one-transition maintenance token is persistently visible in the shared sticky header on offline application routes and can be explicitly disarmed; disarm removes the token so the configured wipe policy governs the next network-confirmed contact, without wiping immediately. The separate non-destructive `blocked` latch closes the Router when connectivity cannot be proven absent, but never wipes, writes, or deletes | The behavior is limited to reducing residual data when the current code was able to run after connectivity and while `wipeOnOnline` remains true. The confirmed settings surface can permanently disarm it; anyone operating an unattended unlocked device (E6) has the same surface. Boot deliberately preserves a stored `wipeOnOnline:false` through its append-only read exception, for same-version rows only: the `DB_VERSION` 4→5 reset deletes the row, and the default `true` applies. It cannot defend against same-origin malicious code, physical recovery, or compromised code that ran before the current code. Physical erasure is not guaranteed (best-effort logical deletion + Vault key shredding only) |
| T18 | Erroneous wipe due to reachability misdetection | Separation of the display probe (navigator.onLine + manifest probe) from the destructive probe (sentinel body match), nonce + no-store, generation number + AbortSignal only until sentinel confirmation, token/wipe decision latch after confirmation, at most once per transition, no firing on the install path (no sensitive data present), maintenance token. A displayed offline nudges boot non-destructively; a displayed-online recommit restarts the normal sentinel probe at most once. All four paths that can publish `offline-confirmed` route through one gate that additionally requires the connectivity hint to read exactly `offline` and the deployment verdict to pass; anything else latches the terminal, non-destructive `blocked` state. Gating only the sentinel branch would have left the display-offline nudge as a live bypass under Route A, where stopping the install server makes both same-origin probes fail permanently while the machine stays on the network | If a captive portal passes the sentinel body through unchanged, that is treated as equivalent to "actually reachable". `navigator.onLine === false` is not proof of a physical air gap: it reduces false negatives under an honest browser only, and a compromised OS or browser can fake both the value and the events. A false positive from a virtual interface (VPN, container bridge) costs availability, never data, because this signal can only lock                                                          |
| T19 | Online optical relay (untrusted hop): outer-type relabeling; whole-set drop/reorder/replay/substitution; traffic metadata; ambient camera; clipboard sync; browser/OS QR capture; same-origin relay-payload-bearing request regression; lifecycle residue; clean-check race | Relay accepts only canonical `OCF2:` frames whose outer header declares `artifactType ∈ {"pq-message-v3", "sym-message"}`, never mixed in one transfer. Bare single-payload lines (`OCA2` / `OCK2` / `OCM3` / `OCI3`) and every other OCF2 outer type (including `symmetric-key`, public-key artifacts, and the retired v2 `pq-message`, which fails on its first frame) are rejected; retired v1 and v2 prefixes are prefix-rejected. The relay bundle contains no post-quantum provider and no `hqc5.wasm` (`scripts/relay-bundle-allowlist.mjs`). `frameCount !== 1` is refused for `sym-message` and `symmetric-key` inside `guardQrFrameV2` (`src/crypto/pq/canonical-cbor.ts`), the shared guard on every OCF2 frame decode path — relay capture, relay playback, bare-paste frame decode, and the offline assembler. It was previously enforced only in the Zod layer, which the relay never reaches; that gap was found on 2026-08-08 and closed. When a capture or playback set completes, the hop assembles chunks in index order and runs strict assembled-artifact validation (`validatePqEnvelopeV3` / `validateSymMessageEnvelopeV2`) before enabling copy or playback — defeating key-material relabeling and non-canonical stuffing. The hop still performs no AEAD, signature verification, or decryption. No frame- or assembled-artifact-derived app persistence; no relay-payload-bearing network request; the relay screen itself offers no file-download control (the encryption result on the offline device does — see T11, and it does not pass through this hop). Playback pre-renders one frame at a time with a browser-task yield and cancellation check before the next render; every frame must pass before any display. Input replacement, session end, and lifecycle teardown discard stale results and errors. Camera/session teardown on close, unmount, `pagehide`, visibility/display/eligibility loss, wipe boundary, timeout, and terminal error. Clean-origin eligibility requires a completed sensitive-store scan proving absence (fail-closed on indeterminate), taken under an origin-wide exclusive Web Lock held across the scan and the publication, with the create-and-rotate writes that can dirty an origin holding it shared; a platform without Web Locks is denied the relay. Display eligibility is not admission. `BootController.acquireRelaySession(signal)` obtains the exclusive lease before re-reading the actual key/PQ-identity/Vault stores and checking the current lifecycle, then retains that same lease until teardown. A completed writer before admission is visible to this read. Missing callback/locks, cancellation, read failure, sensitive stores, or stale lifecycle reject and release; a writer already inside the lock denies admission rather than queueing it. Offline AEAD and PQ signature verification remain the only authenticity guarantee. Supported workflow: exchange public-key/identity material face-to-face | A relay can drop, reorder, replay, or substitute a whole well-formed OCF2 set. Outer OCF2 `artifactType` is attacker-controlled until assembly+schema validation; after validation the body is a schema-valid message envelope whose sender-controlled fields (`keyId` / `createdAt` / `iv` / `ciphertext`, and for PQ also `kemCiphertext`) remain unauthenticated at the relay. Assembled validation defeats key-material relabeling but not covert data inside valid sender-controlled fields (T21). This validation covers the camera and paste hop only: the app's PNG / ZIP download control (T11) produces files that reach the online device on removable media without passing `parseRelayFrameSet` or `validateRelayArtifact` at all, at the same covert capacity. Clipboard residual: §1. Browser/OS can capture displayed QR data URLs. Camera sees surroundings. A cooperating second-tab key write cannot land between the admission read and teardown: the same exclusive lease covers both. This is an admission-policy correction, not a demonstrated database-exfiltration fix. The independently assigned agent F1/F2 regression matrix (development-process self-review, not a third-party audit) passed the ordinary and extracted-archive browser suites on 2026-09-07 (security-review.md §1.4). What the lease does not cover is a write path that takes no lock at all — imported public bundles, deletes, renames, and usage stamps — none of which the clean-origin proof counts |
| T20 | Receiver and paste allocation pressure from hostile input | Receiver and paste allocation is intentionally bounded by frames × chunk: at most 128 × 1,000 = 128,000 artifact bytes, and a bare-payload paste is capped at 170,672 characters with a second 128,000-byte decoded check. Canonical CBOR separately caps one map at 8 entries (the largest active protocol shape), the decoded value at 13 total map entries, keys at 18 UTF-8 bytes (`senderSigningKeyId`, the longest decoded key), and text at 300 UTF-8 bytes; a byte cap alone bounds neither entry count nor retained heap. Decoding uses null-prototype maps and no process-lifetime cache of attacker-supplied keys, then performs the canonical re-encode equality check. The online relay path uses the same in-house canonical CBOR decoder for assembled artifacts (no cbor-x; no separate v1 paste path) | Relay pre-rendering yields browser tasks between frames and checks cancellation; one synchronous QR render can still delay the UI, and the unchanged protocol admits all 128 frames. An adversary can still force roughly 128 kilobytes of assembly plus canonical re-encode copies and roughly 171 kilobytes of pasted text. Release of decoded maps and typed arrays is garbage-collector-governed and therefore best-effort. Garbage-collected copies may remain locally after references are released. This is an availability and local-memory residual, not a confidentiality residual |
| T21 | Covert egress through the relay by a compromised offline device: a counterfeit offline-device app embeds keys or plaintext inside otherwise valid `pq-message-v3` or `sym-message` ciphertext, IV, or other sender-controlled fields, displays the result as allowlisted `OCF2:` frames, and relies on the user and the user's online device to carry it | Assembled-artifact schema validation (T19) rejects key-material relabeling and non-canonical stuffing, but cannot distinguish legitimate ciphertext from covert bytes that already satisfy the schema and field-length bounds. Two reductions have been applied. `hkdfSalt` (32 bytes, sender-chosen, checked only for length) was deleted from the wire; key derivation now uses a fixed protocol salt with `iv` bound into the HKDF `info`, at the cost recorded in T9. Decrypted plaintext is scanned for invisible code points — general category `Cf` (the zero-width set, bidi overrides and isolates, soft hyphen) **union** `Default_Ignorable_Code_Point`, which adds the variation selectors and the combining grapheme joiner that are `Mn` and would otherwise escape a `Cf`-only scan — and a destructive alert is shown above the message; the text is deliberately **not** stripped or normalized, because the plaintext is authenticated and silently altering it is worse than displaying it. `frameCount !== 1` is refused for `sym-message` and `symmetric-key` inside `guardQrFrameV2` (`src/crypto/pq/canonical-cbor.ts`), the shared guard on every OCF2 frame decode path — relay capture, relay playback, bare-paste frame decode, and the offline assembler. It was previously enforced only in the Zod layer, which the relay never reaches; that gap was found on 2026-08-08 and closed | **Measure the floor, not the ceiling.** The 128,000 B figure is the ceiling of a multi-frame set; the number that matters is what a compromised sender gets in the *smallest* legitimate transfer, because that is what looks unremarkable. In a one-frame `sym-message` the sender-chosen fields are `transferId` 128 bits, `iv` 96 bits, and `createdAt` 53 bits — **277 bits, which still exceeds a 256-bit AES key.** One short note is enough to carry a whole key out. Before the `hkdfSalt` deletion it was 533 bits. These fields are **integrity-bound but not provenance-checked**: the IV is the GCM nonce and feeds derivation, and `createdAt` is in the symmetric AAD, so post-seal *mutation* fails — but nothing establishes that a *sealer* drew them from a CSPRNG, and that is the distinction the word "unverifiable" obscures. The v3 PQ path adds further silent degrees: a 16-byte inner `messageId` that is never displayed, 256 bits of hedged SLH-DSA-SHA2-256f signing randomness, 256 bits of ML-KEM-1024 encapsulation randomness, and 384 bits of HQC-256 encapsulation randomness (`m || salt`) — `kemCiphertext` is 15,989 fixed bytes, not 15,989 free ones. With `transferId` and `iv`, the sealer-chosen draws in one v3 message total 1,248 bits before `createdAt` or the chunk-length partition, and the smallest legitimate v3 transfer is 67 frames rather than one. A multi-frame `pq-message-v3` additionally admits the chunk-length partition, which the receiver does not constrain to the honest splitter's fixed-width policy. On the symmetric relay path, the guard removes that chunk-length partition channel. It does not close T21: the 277-bit floor in one legitimate symmetric transfer still exceeds a 256-bit key. Two invisible-plaintext residuals remain by deliberate choice: U+FE0F, the emoji presentation selector, is excluded from the scan because an alert firing on ordinary emoji text would stop being read, leaving roughly one bit per emoji position; and the scan is a detection aid for the honest recipient, not a barrier — it cannot prevent the covert bytes, only surface them. `frameCount` and `totalByteLength` are observable in every OCF2 outer frame, but accepted message-payload bytes are opaque after schema validation, so an observer cannot tell whether a transfer is legitimate ciphertext or covert exfiltration. The claim that plaintext is not handed to a third party therefore depends entirely on installation integrity (non-goal 4); this is why the installation route A/B choice determines the overall guarantee |
| T22 | Imported-bundle key-ID shadowing: an attacker-supplied public bundle asserts a stored `signing.keyId` (or `kem.keyId`) and displaces the legitimate record because resolution once took the newest import | Unique indexes on `signing.keyId` and `kem.keyId` in `pqPublicBundles` enforce `saveBundle` collision checks and revoked-ID reservation. `saveBundle` refuses a re-import with equal KEM/signing algorithms and equal public-key bytes as `DUPLICATE_KEY`, and refuses every other key-ID collision as `KEY_ID_CONFLICT`, including partial collisions. If either indexed match is revoked, it always reports `KEY_ID_CONFLICT`, including for equal key material. `findBundleBySigningKeyId` uses the exact signing index and treats revoked as unknown. Encryption recipients are selected from nonrevoked bundles via `listBundles` and fetched by `getBundle(recordId)`; decrypt UI separates signature validity from identity confirmation. The indexes guard one installation only: a sender that never imported a recipient's bundle accepts another bundle that reuses that recipient's `kem.keyId`. The other bundle's owner still cannot pass off a message signed for them as addressed to that recipient, because the signature context binds the recipient's composite KEM public key, not its key ID (T15) | Disabling hides the row and permanently reserves both its signing and KEM key IDs in that installation. It cannot be undone or deleted from the key screen afterwards; only a full local wipe clears the reservation. Deleting instead is an alternative only before disabling. The out-of-band fingerprint comparison remains the only person-binding |
| T23 | Symmetric-key substitution during import: an attacker controlling the `OCK2` exchange, pasted text, or removable-media path replaces the key with one the attacker knows (E11) | The sender detail view and symmetric import show the complete 64-digit lowercase hexadecimal key fingerprint, grouped in fours. Import requires an explicit acknowledgment of comparing every digit with the intended person through an independent channel before saving | The application cannot prove that the user actually compared the fingerprint: the user can acknowledge after no comparison or after using an attacker-controlled channel, the same user-discipline boundary as T6. No wire field, storage schema, or persisted trust state records person-binding |

- **Removed vocabulary is rejected, not migrated**: the v2 post-quantum format (`OCM2` / `OCI2`, `pq-message` / `pq-public-identity`, `ML-DSA-87`, the v2 suite), v1 prefixes, RSA key records, unsigned suites, and 768/65/`balanced` identifiers fail at their active decode/validate/write boundaries. Legacy ciphertext and keys that depended on those paths are unrecoverable by design (no compatibility), and `DB_VERSION = 5` deletes every store of an older database. Boot's read-only `RSA-HYBRID` / `MLKEM1024_MLDSA87_A256GCM` preference exception preserves a same-version wipe flag and normalizes to `A256GCM`; it restores no retired cryptography (§4).
- Still maintained in v3: plaintext non-persistence; **no user-data-bearing or relay-payload-bearing network request** (§2); and a localStorage allowlist of `{oc-theme, oc-lang, oc-offline-ack-pending, oc-online-tab}` only (T11). (§ above; boot-and-reset-v2.md §4 step 6). The online relay exception (T19) does not weaken these rules for key/plaintext-bearing devices.
