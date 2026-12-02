# Managed Deviations from the Specification

Deliberate, maintainer-approved departures from the originally specified stack and
protocol that **still constrain the current implementation**. Each row states what the
code does today and why, so a future change does not silently undo the decision.

Purely historical entries ("feature X was withdrawn", "algorithm Y was removed") are not
kept here. This project has no backward compatibility or supported in-app upgrade;
protected installations must remain offline. The browser service-worker residual is
recorded in [../security/threat-model.md](../security/threat-model.md) §5.

## Stack

| Deviation | Reason / basis |
| --- | --- |
| `sonner` instead of `toast` | The shadcn v3 registry has no `toast`, so its official successor `sonner` provides the toast surface |
| No shadcn CLI; manual vendoring | The CLI generates an npm-style lockfile, so it is not used. Components are placed manually into `src/components/ui/` from the official registry JSON |
| `radix-ui` umbrella package not adopted | Only `radix-ui@1.6.4` lacked provenance, so the scoped `@radix-ui/react-*` packages are used. Supply-chain incident details: [../security/threat-model.md](../security/threat-model.md) §5.1 |
| `typescript@6` pin | Exact major pin: protected installations require a fresh installation after sanitization and have no rollback path; moves happen only through the deps freshness unit. |
| `@playwright/test` instead of `playwright` | `@playwright/test` is the test runner. Browsers are installed via `aube exec playwright install chromium` (CI uses `--with-deps`) |
| Test-support dev deps (`fake-indexeddb` / `pngjs` / `@types/pngjs` / `@testing-library/jest-dom`, etc.) and Tailwind / Radix packages | Outside the originally recommended dependency list but required by the stack (e.g. PNG round-trip decoding with `pngjs`) |
| Additional shadcn components `checkbox` / `collapsible` | Needed for strong confirmation and collapsible detail views |
| Camera QR reading runs on `zxing-wasm` (reader-only build) | `@zxing/browser` is not used. The WebAssembly binary is served same-origin and precached, so `script-src` carries `'wasm-unsafe-eval'`. See [../security/security-review.md](../security/security-review.md) §1 |
| `@zxing/library` kept as a devDependency | Pixel decode of generated PNGs in unit and Playwright helpers only. Not in the shipped bundle |
| Supply-chain pins and overrides (`eslint-config-prettier@10.1.8` / `aube.overrides`) | Responses to supply-chain incidents and advisories. Full list: [../security/threat-model.md](../security/threat-model.md) §5.1 |
| Service worker built from `src/sw/service-worker.ts` with the Workbox runtime modules instead of `vite-plugin-pwa` | Measured 2026-11-02 against integration tip `8d1199e`: removes 274 locked package versions (713 → 439), including the deepmerge, glob@11, OMT-alias, serialize-javascript and fast-uri paths. Routes and precache membership are preserved apart from the removed `workbox-window` chunk, with content hashes normalized |

## Deployment and CI

| Deviation | Reason / basis |
| --- | --- |
| `_headers` carries `Cache-Control: no-cache` for `/index.html`, `/sw.js`, and `/manifest.webmanifest` | Keeps the service worker and manifest fresh. A managed addition to the deployment headers |
| CI runs web and relay E2E independently of `validate` | `.github/workflows/cloudflare-pages.yml` requires `validate`, `e2e`, and `e2e-relay` before `deploy`; either failing browser suite blocks deployment. The separate native workflow verifies the Windows developer EXE and does not deploy it |
| Wrangler 4.155.0 installed from the committed deploy lock | `aube -C deploy ci` installs the reviewed graph for both Pages uploads. Lifecycle scripts stay unexecuted, and one fewer third-party action holds the Cloudflare token. The deploy graph is assessed separately from root overrides. Cost: no GitHub Deployment records |

## Crypto and protocol

| Deviation | Reason / basis |
| --- | --- |
| Active vocabulary is the single PQ suite `ML-KEM-1024+HQC-256+SLH-DSA-SHA2-256f+HKDF-SHA512+A256GCM` plus `SymSuite` `HKDF-SHA256+A256GCM` | Owner decisions, 2026-08-01 (no-compatibility purge) and 2026-12-02 (v3 cutover). Removed identifiers (the v2 suite `ML-KEM-1024+ML-DSA-87+HKDF-SHA256+A256GCM`, `ML-DSA-87`, `OCM2` / `OCI2`, `pq-message` / `pq-public-identity`, unsigned suites, 768/65, `balanced`, v1 prefixes, RSA) are absent from active domain unions, writes, and cryptographic and wire dispatch; v2 post-quantum keys and ciphertexts are unrecoverable. Boot deliberately accepts a stored `RSA-HYBRID` or `MLKEM1024_MLDSA87_A256GCM` preference read-only, then repository normalization replaces it with the default `A256GCM`, so an old value cannot hide `wipeOnOnline=false` and force the later online-wipe path. That guard covers same-version rows only: `DB_VERSION = 5` deletes all five stores when an older database opens ([../spec/qr-protocol-v3.md](../spec/qr-protocol-v3.md) §7.1) |
| Post-quantum confidentiality is a hybrid of ML-KEM-1024 and HQC-256; signatures are SLH-DSA-SHA2-256f | Owner decision, 2026-12-02 (`1:C`), after the 2026-11-30 lattice-algorithm publications: confidentiality holds while either KEM holds, and signatures no longer rest on structured lattices (NSR-07 in [../security/security-review.md](../security/security-review.md)). HQC-256 is the HQC v5.1 HQC-5 parameter set from the `pqc-hqc/hqc` reference tag `v5.1.0`, not a finalized FIPS standard. It runs as an in-repo, zero-import `hqc5.wasm` built reproducibly from byte-identical upstream C with a scoped Zig 0.16.0 pin, because the npm HQC packages assessed for this design implemented an older HQC version, lacked seed-deterministic key generation, or warned against confidentiality use. Cost: larger artifacts (a signed message is at least 66,247 B and 67 frames), a 60,000 B plaintext ceiling, and a WebAssembly requirement for post-quantum use |
| ML-KEM-512 / ML-KEM-768 and ML-DSA (any parameter set) not implemented | Not supported, including for interoperability testing. Only the category 5 sets above are active |
| `QrFrameV2.artifactType` includes `sym-message` / `symmetric-key` | Values beyond the three of the original draft, so the unified symmetric artifacts can be carried as frames. Post-quantum values carry their version (`pq-message-v3` / `pq-public-identity-v3`), so a retired v2 frame fails on its first frame without a second frame codec. Owner decision, 2026-08-03: the single-key values `pq-kem-public-key` / `pq-dsa-public-key` and their `OCP2` / `OCS2` prefixes are removed — a public key is exported and imported only as the `OCI3` composite-KEM and signing pair |
| Error codes `RESET_FAILED`, `SIGNATURE_INVALID`, `SIGNING_KEY_NOT_FOUND`, `FRAME_MISMATCH`, `WORKER_UNAVAILABLE` beyond the specified set | `RESET_FAILED` carries the honest-naming policy for best-effort logical deletion — no error name may imply guaranteed erasure. The others cover signature verification failure, missing signing key, frame mismatch, and Worker unavailability |
| `VITE_DEFAULT_ALGORITHM=A256GCM` (symmetric AES-256-GCM is the default) | Maintainer requirement, 2026-07-24. The sole selectable post-quantum UI algorithm is `MLKEM1024_HQC256_SLHDSA256F_A256GCM` |
| Post-quantum use requires WebAssembly; the symmetric mode does not | Owner decision, 2026-12-02 (`3:A`). The start-up gate still requires only Web Crypto and IndexedDB. When the boot-time `probeWebAssemblyRuntime()` resolves `false` (for example iOS Lockdown Mode), the app keeps symmetric `A256GCM` manual paste and its 300-second background auto-clear fallback, and disables post-quantum identity creation, rotation, encryption, default selection, and decryption with an English/Japanese WebAssembly-required notice and a reload button. While WebAssembly is unavailable, encryption uses `A256GCM` without rewriting the stored default. If WebAssembly fails later inside the Worker, `WORKER_UNAVAILABLE` fails closed with the same reload offer. The camera reader already required WebAssembly |
| Symmetric messages and keys are single-frame OCF2 only | Owner decision, 2026-08-01. `MAX_SYM_PLAINTEXT_BYTES` = 853 is the accepted capacity cost of that hard constraint. `guardQrFrameV2` enforces `frameCount === 1` on every OCF2 frame decode, not only during generation |

## Product surface

| Deviation | Reason / basis |
| --- | --- |
| No supported in-app upgrade for offline installations | Maintainer decision: devices that hold or have held protected material run offline permanently. A new version requires sanitizing the device and installing fresh. Browser service-worker replacement remains possible if the installed origin becomes reachable; this policy does not freeze browser-managed code. Store updates are permitted only for the separate ciphertext relay, subject to its [host contract](../spec/native-relay.md) and fixed-offline-release interoperability gate |
| No in-app QR storage | Maintainer requirement, 2026-07-24. Both ciphertext and key QR codes are limited to on-screen display, PNG or frame-ZIP export, and clipboard; there is no `qrArtifacts` store in IndexedDB |
| Plaintext auto-clear defaults ON | Maintainer decision: auto-clear after successful encryption and after the app moves to the background are both default ON. The primary delay is `VITE_AUTO_CLEAR_SECONDS=60`; when the WebAssembly runtime that the QR reader and post-quantum cryptography require is unavailable, `VITE_AUTO_CLEAR_FALLBACK_SECONDS=300` applies. Keeping plaintext for five times longer in that fallback environment is an explicitly accepted owner decision because manual payload transport requires longer trips away from the app |
| Online use limited to installation plus the clean-origin optical relay | Maintainer decision: online encryption/decryption/key-management/settings stay blocked. A fail-closed clean-origin relay may forward exact canonical OCF2 strings whose outer header declares `pq-message-v3` or `sym-message`; `guardQrFrameV2` refuses a multi-frame `sym-message` before assembly, and assembled-artifact schema validation must succeed before playback ([../security/threat-model.md](../security/threat-model.md) T19). The hop still performs no AEAD, signature verification, or decryption. On the offline→online transition, in-memory transient data is cleared immediately |
| Replay detection is session-only | Maintainer decision, 2026-07-28. Persisting a frame- or assembled-artifact-derived receipt (ciphertext hash / message ID) would violate the no-frame-or-artifact-derived-persistence invariant ([../security/threat-model.md](../security/threat-model.md) §1 / T11 / T19) and the clean-origin boot gate. Cross-session detection remains an open security-design decision in [../security/security-review.md](../security/security-review.md) |
