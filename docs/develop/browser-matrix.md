# Browser Verification Matrix

This table maps the target browser environments to the primary verification items.

**On-device verification is manual work performed outside this repository.** The Playwright runs in CI (chromium / webkit) provide approximate coverage only and do not substitute for on-device PWA installation, camera access, OS-specific key persistence, and the like. The initial value of each cell is `automated (e2e)` (planned to be covered by in-repo e2e tests), `manual-pending` (manual verification on real devices), or `not yet measured` for a quantitative device gate.

## What this matrix establishes

Cells marked `manual-pending` or `not yet measured` are unmeasured, not passing.
A change that depends on a row's behaviour is not evidenced by that row until
the measurement exists, at the exact release build hash, on a real device.

This is a **manual release policy, not a CI gate.** The active ruleset requires
`validate` and `e2e`; neither consumes this matrix, so nothing in automation
blocks a promotion that depends on an unmeasured row. The widened
generated-density range reached `main` on such a row, and
`docs/security/security-review.md` §1.2 records that as an unmet condition
rather than a satisfied one. Whether experimental prereleases are exempt from
this policy is an open maintainer decision and is deliberately not settled here.

| Verification item | Android Chrome | iOS Safari | Windows Chrome | macOS Safari | Edge |
| --- | --- | --- | --- | --- | --- |
| PWA installation | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Offline launch | automated (e2e) | manual-pending | automated (e2e) | manual-pending | manual-pending |
| Key generation | automated (e2e) | automated (e2e) | automated (e2e) | automated (e2e) | manual-pending |
| Encryption | automated (e2e) | automated (e2e) | automated (e2e) | automated (e2e) | manual-pending |
| QR display | automated (e2e) | automated (e2e) | automated (e2e) | automated (e2e) | manual-pending |
| QR scanning | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Camera decoder WebAssembly instantiation **while offline** (zxing-wasm reader, precached same-origin): compiled before any camera starts — both scan surfaces keep their scan control disabled until the reader is ready, the wait is bounded at that gate, and a failed preparation offers a page reload rather than an in-page retry | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| v3 post-quantum engine **while offline** (`hqc5.wasm`, precached same-origin, WebAssembly 1.0 instructions only): the PQ Worker loads it on first use and passes its startup known-answer test; identity creation, encryption, decryption, and signature verification then complete with no request leaving the origin | automated (e2e) | manual-pending | automated (e2e) | manual-pending | manual-pending |
| WebAssembly refused (for example iOS Lockdown Mode): the app still starts; encryption, settings, key creation, identity rotation, and decryption show the WebAssembly-required notice with a reload button and disable post-quantum choices, while shared-key encryption and pasted shared-key decryption keep working | automated (e2e; refusal simulated by CSP) | manual-pending | automated (e2e; refusal simulated by CSP) | manual-pending | manual-pending |
| User-selected QR compatibility preferences: sustained full transfers with the shipped default (switch off, 1,000B / 200ms minimum dwell) and compatible preference (switch on, 100B / 2,000ms minimum dwell, per-artifact effective density clamped upward when required), including poor light and refocus recovery | not yet measured | not yet measured | not yet measured | not yet measured | not yet measured |
| QR range-extension telemetry: actual decode cadence/duration, long tasks, sustained CPU/thermal behaviour, teardown latency, sender v40 render time, and post-downscale decoder dimensions | not yet measured | not yet measured | not yet measured | not yet measured | not yet measured |
| Non-extractable CryptoKey persistence in IndexedDB (generate → close tab → restore → decrypt) | automated (e2e) | manual-pending | automated (e2e) | automated (e2e) | manual-pending |
| Online relay: Web Locks availability (`navigator.locks`) — the clean-origin proof is taken under an origin-wide exclusive lock, so a browser without it is denied relay eligibility outright | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: camera scan → text (getUserMedia start on explicit action only) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: single-frame OCF2 `sym-message` capture (one AES QR) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: text → QR playback (verbatim OCF2 frame re-display for `pq-message-v3` or `sym-message` after assembled-artifact validation) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: camera scan → QR image (`QR → QR`, getUserMedia start on explicit action only; single-frame transfers only, multi-frame refused; re-rendered at `VITE_QR_RENDER_SIZE`) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: reject non-message OCF2 outer types, bare `OC?2` / `OC?3` payloads, and retired v1 / v2 prefixes | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: clipboard copy/paste (incl. CRLF intermediaries) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: clipboard PNG write (`ClipboardItem({ "image/png": blob })` for `QR → QR`) — a different Web API from the text path, with its own user-gesture requirement (the write is issued with no preceding `await`), and pasteable into a messenger that accepts images | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: session teardown on `pagehide` / BFCache restore (`pageshow` persisted) | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |
| Online relay: camera stop on close / background / eligibility loss | manual-pending | manual-pending | manual-pending | manual-pending | manual-pending |

## Notes

* **iOS Safari**: Camera QR scanning requires Safari/iOS 16 or newer because older WebKit
  cannot authorize WebAssembly under the narrow `wasm-unsafe-eval` CSP source. v3
  post-quantum cryptography needs WebAssembly under the same policy, so treat
  Safari/iOS 16 as its floor too. IndexedDB
  persistence of non-extractable `CryptoKey`s (generate → close tab → restore → decrypt)
  is a mandatory manual on-device item. Success on `fake-indexeddb` is not treated as a
  sufficient condition.
* **First-session camera decoder (added 2026-07-29)**: the router only mounts once the
  device is offline-confirmed, so the camera reader never gets an online *runtime* fetch —
  its first runtime load must be satisfied from the precache the service worker populated
  while installing online. That requires the worker to control the page *before* the
  device goes offline, which since 2026-07-29 is what the `clientsClaim()` call in
  `src/sw/service-worker.ts` and the install screen's **Offline-use readiness: Ready** row
  guarantee. The manual case to run
  on device is therefore: one online load, **no reload**, wait for readiness Ready, go
  offline, then open the camera for the first time. Ephemeral private sessions (observed
  on Brave iOS Private tabs, where the worker registration appears not to survive the
  session) make every session that first session, so run the case there too. Both stay
  `manual-pending` until verified on device.
* **Reader-before-camera (added 2026-07-29)**: the first compile of the ~1 MB reader is
  slow on a phone and used to run while a 1080p capture was starting, which is how an
  already-permitted iPhone still reported
  `module=timed-out frames=1 attempts=0`. Preparation now finishes before any capture
  begins, so the on-device case to check is that the scan control is briefly disabled on a
  cold page and then works on the first tap — not that it fails and recovers after a
  reload. `manual-pending`.
* **WebAssembly (added 2026-12-02)**: both the camera reader (zxing-wasm) and v3
  post-quantum cryptography (`hqc5.wasm`) require WebAssembly. `hqc5.wasm` is compiled
  with `-mcpu=mvp`; the measured module (32,081 B) contains only WebAssembly 1.0 (MVP)
  instructions, imports nothing, and uses a fixed 2 MiB memory, so it needs no post-MVP
  engine feature. It still needs the `'wasm-unsafe-eval'` CSP source and a working
  engine; a browser without a JIT is expected to run it more slowly, by an unmeasured
  amount. When the boot probe finds WebAssembly unavailable, the app keeps symmetric
  `A256GCM` manual paste and disables post-quantum use
  ([deviations.md](deviations.md)). The automated degraded-mode check in
  `tests/e2e/security.spec.ts` refuses WebAssembly by rewriting the precached app
  shell's CSP in Chromium; it is not a Lockdown Mode device, and it exercises the page,
  not the Worker's own `WORKER_UNAVAILABLE` path.
* **Offline launch / camera scanning**: partial automation via chromium e2e is planned. Real devices on Android / Windows, as well as Safari / Edge, are manual.
* **Online relay (camera / display / clipboard / BFCache)**: chromium e2e may cover synthetic paths; real-device rows above stay `manual-pending` until measured. Clipboard sync targets and OS QR capture are outside app control.
* **Edge**: manual on-device row. Screen-reader verification is also manual.
* **macOS Safari / iOS Safari**: the core items (launch, AES encryption/decryption, key persistence across reload) are expected to be automated via Playwright webkit. PWA installation, camera, and iOS-specific persistence remain manual-pending.

## v3 Post-Quantum On-Device Measurements (release gate)

On-device measurement sheet for the sole active post-quantum profile
(**maximum**: ML-KEM-1024 + HQC-256 hybrid KEM / SLH-DSA-SHA2-256f). All
release-gate measurements must be
taken on that profile (plus the single-frame symmetric path where listed).
Values are entered manually. Cells that have not been measured are explicitly
marked **not yet measured**.

**On-device measurements are a mandatory condition for `release-approved`.** Any measurement during which a timeout / crash / OOM / UI freeze occurs counts as a fail. `aube bench:pq` on Node is a reference value only and does not substitute for this table. The minimum release-gate targets are **Android Chrome** and **iOS Safari** (desktop results are recorded alongside).

Recorded fields (common to every environment): Device / OS / Browser version / Build hash (`VITE_BUILD_SHA` or equivalent).

Promotion beyond `dev` for the widened QR range is additionally conditional
on sustained full-transfer passes with both user-selected preferences on both
release-gate platforms. The preference pairs, clamp, and dwell semantics are
owned by [qr-protocol-v2.md](../spec/qr-protocol-v2.md) §6.

**Outstanding as of 2026-08-03.** The widened QR range is in `main`
(`src/qr/camera/frame-pump.ts`) while every measurement this condition depends
on still reads **not yet measured**. The build was promoted as an experimental
prerelease, which is not `release-approved` and claims no assurance — but this
condition was not met before promotion, and that belongs in the record rather
than in nobody's memory. Resolve it one of two ways: complete the measurements,
or state here that experimental promotion is exempt from this condition. A gate
that reads as though it held, while it did not, is worse than no gate.

Each preference must include poor-light operation and recovery after focus is
lost and reacquired. Configured dwell is a minimum visible time, not a measured
cadence (§6). Record the actual full cycle separately from the configured dwell,
along with actual start-to-start decode cadence, p95 decode duration and long
tasks, sustained CPU and thermal behaviour, scanner teardown latency, version 40
QR render completion time on the sending device, and the exact post-downscale
`ImageData` dimensions seen by the decoder.

The decoder now caps the post-downscale camera frame at a 1,280-pixel long
edge. Source-camera resolution must not be substituted for the recorded
decoder dimensions: at the retired 960-pixel cap, a 1,920×1,080 source became
960×540, and a version 40 symbol occupying 80% of the short edge resolved to
only about 432/177 ≈ 2.44 pixels per module, below the practical floor of 3.
Decoder resolution, not camera resolution, determines pixels per module.

Every value cell in the QR range-extension tables is **not yet measured**.

### Android Chrome (release gate)

| Item | Value |
| --- | --- |
| Device | not yet measured |
| OS | not yet measured |
| Browser version | not yet measured |
| Build hash | not yet measured |
| keygen time | not yet measured |
| Encaps time | not yet measured |
| Decaps time | not yet measured |
| Signing time | not yet measured |
| Verification time | not yet measured |
| Seed re-expansion time | not yet measured |
| `hqc5.wasm` start (fetch from precache, compile, startup known-answer test) | not yet measured |
| Peak memory | not yet measured |
| Worker load check after offline reload | not yet measured |

#### QR range-extension scanner/sender gate

| Measurement | Default preference (switch off): 1,000B / 200ms minimum dwell | Compatible preference (switch on): 100B / 2,000ms minimum dwell (per-artifact effective density clamped if required) |
| --- | --- | --- |
| Sustained full-transfer completion | not yet measured | not yet measured |
| Poor-light sustained transfer | not yet measured | not yet measured |
| Refocus recovery | not yet measured | not yet measured |
| Actual full-cycle time (render commit + dwell for every frame) | not yet measured | not yet measured |
| Actual start-to-start decode cadence | not yet measured | not yet measured |
| p95 decode duration | not yet measured | not yet measured |
| Long tasks | not yet measured | not yet measured |
| Sustained CPU behaviour | not yet measured | not yet measured |
| Sustained thermal behaviour | not yet measured | not yet measured |
| Scanner teardown latency | not yet measured | not yet measured |
| Sender-side version 40 render completion time | not yet measured | not yet measured |
| Post-downscale decoder `ImageData` dimensions | not yet measured | not yet measured |

### iOS Safari 16+ (release gate)

| Item | Value |
| --- | --- |
| Device | not yet measured |
| OS | not yet measured |
| Browser version | not yet measured |
| Build hash | not yet measured |
| keygen time | not yet measured |
| Encaps time | not yet measured |
| Decaps time | not yet measured |
| Signing time | not yet measured |
| Verification time | not yet measured |
| Seed re-expansion time | not yet measured |
| `hqc5.wasm` start (fetch from precache, compile, startup known-answer test) | not yet measured |
| Peak memory | not yet measured |
| Worker load check after offline reload | not yet measured |

#### QR range-extension scanner/sender gate

| Measurement | Default preference (switch off): 1,000B / 200ms minimum dwell | Compatible preference (switch on): 100B / 2,000ms minimum dwell (per-artifact effective density clamped if required) |
| --- | --- | --- |
| Sustained full-transfer completion | not yet measured | not yet measured |
| Poor-light sustained transfer | not yet measured | not yet measured |
| Refocus recovery | not yet measured | not yet measured |
| Actual full-cycle time (render commit + dwell for every frame) | not yet measured | not yet measured |
| Actual start-to-start decode cadence | not yet measured | not yet measured |
| p95 decode duration | not yet measured | not yet measured |
| Long tasks | not yet measured | not yet measured |
| Sustained CPU behaviour | not yet measured | not yet measured |
| Sustained thermal behaviour | not yet measured | not yet measured |
| Scanner teardown latency | not yet measured | not yet measured |
| Sender-side version 40 render completion time | not yet measured | not yet measured |
| Post-downscale decoder `ImageData` dimensions | not yet measured | not yet measured |

### Desktop (reference, recorded alongside)

Windows Chrome / macOS Safari / Edge, etc. Not a mandatory release-gate target, but the same items are recorded.

| Item | Windows Chrome | macOS Safari | Edge |
| --- | --- | --- | --- |
| Device | not yet measured | not yet measured | not yet measured |
| OS | not yet measured | not yet measured | not yet measured |
| Browser version | not yet measured | not yet measured | not yet measured |
| Build hash | not yet measured | not yet measured | not yet measured |
| keygen time | not yet measured | not yet measured | not yet measured |
| Encaps time | not yet measured | not yet measured | not yet measured |
| Decaps time | not yet measured | not yet measured | not yet measured |
| Signing time | not yet measured | not yet measured | not yet measured |
| Verification time | not yet measured | not yet measured | not yet measured |
| Seed re-expansion time | not yet measured | not yet measured | not yet measured |
| `hqc5.wasm` start (fetch from precache, compile, startup known-answer test) | not yet measured | not yet measured | not yet measured |
| Peak memory | not yet measured | not yet measured | not yet measured |
| QR frame render completion time | not yet measured | not yet measured | not yet measured |
| QR scan completion time | not yet measured | not yet measured | not yet measured |
| Worker load check after offline reload | not yet measured | not yet measured | not yet measured |

### Node reference bench (development machine, not a release gate)

Values from a single run of `aube run bench:pq -- --run` on 2026-12-02 (Node 26.5.0,
Vitest 4.1.12, Linux 6.1 x86_64, Intel Core i7-10870H; frequency scaling not
controlled). The bench runs only in the Node project. HQC-256 runs the committed
`hqc5.wasm` in Node's engine. The last two rows run the Worker's request handler
in-process, not in a browser Worker. `hz` is operations per second; mean is the
average milliseconds per operation.

| Operation | hz | mean (ms) | rme | samples |
| --- | ---: | ---: | ---: | ---: |
| ML-KEM-1024 keygen | 1,681.58 | 0.5947 | ±1.40% | 841 |
| ML-KEM-1024 encapsulate | 1,502.93 | 0.6654 | ±1.17% | 752 |
| ML-KEM-1024 decapsulate | 1,270.20 | 0.7873 | ±0.88% | 636 |
| HQC-256 keygen (`hqc5.wasm`) | 64.0436 | 15.6144 | ±1.36% | 33 |
| HQC-256 encapsulate (`hqc5.wasm`) | 31.7031 | 31.5426 | ±1.39% | 16 |
| HQC-256 decapsulate (`hqc5.wasm`) | 16.0899 | 62.1506 | ±0.95% | 10 |
| SLH-DSA-SHA2-256f keygen | 70.4452 | 14.1954 | ±0.71% | 36 |
| SLH-DSA-SHA2-256f sign | 3.1890 | 313.57 | ±1.05% | 10 |
| SLH-DSA-SHA2-256f verify | 110.27 | 9.0683 | ±0.92% | 56 |
| `encryptHybridKemV3` (50,059 B inner) | 30.9528 | 32.3072 | ±1.12% | 16 |
| `openHybridKemV3` (50,059 B inner) | 15.6388 | 63.9435 | ±1.14% | 10 |
| `encryptPqMessage` (Vault open, SLH-DSA sign, hybrid KEM) | 2.7819 | 359.47 | ±1.15% | 10 |
| `openPqEnvelope` + `verifySignedMessage` | 11.2645 | 88.7747 | ±0.84% | 10 |

These are reference values from a development machine. They do not substitute for the
on-device measurements above, nor for the `release-approved` determination. They are
throughput figures, not constant-time or leakage measurements.

## Windows native relay development evidence

Reviewed 2026-11-04. This separate table records the unsigned developer EXE at
source `d2cc5cf0609d6cf190a554e83f8e4406982a3531`; it changes none of the PWA or
physical-device rows above. It is not a passing Store/MSIX or Windows client column.
Package and publication records belong in the
[distribution ledger](native-relay-distribution.md#release-and-interoperability-ledger).

| Item | Recorded result and limit |
| --- | --- |
| Environment | Windows Server 2025 Datacenter build 26100; WebView2 `156.0.4314.50`. No Windows 11 client measurement |
| Original native suite | [Push run 41693065623](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41693065623), Windows job `126116357293`: 17 passed / 1 failed out of 18, no retries, skips or flaky results |
| Candidate binding | All 14 native case records bind the original source/build/assets and reported EXE SHA-256 `46ba8eb37692e09488c7a80ba856e79589db6a83a51d37dbed49e1f0fe7ed247`; RID 8192, not elevated, owned PID/start/window/CDP and recorded tree/profile cleanup. EXE publication was skipped after the failing gate; this is a runner-reported hash, not an independently downloaded EXE verification |
| Lifecycle | Five OS minimize/hide/restore cases passed, including active and pending work. This does not measure physical camera hardware, lock, sleep or every background transition |
| Clipboard and QR | Exact native text readback, PNG/bitmap readback and expected QR decode passed. Camera pixels were synthetic |
| Navigation and popup | Owned external sinks received no requests. Navigation observed the exact GET attempt, local 403 and `ERR_ABORTED`, with DNS/connect/request-start timings at -1; popup had no external request events. This is a content-request observation, not OS network isolation |
| Other host checks | Initial/reload identity and denied IPC passed; compiled navigation/IPC controls, hide control, launcher exit/deadline controls and original High-integrity rejection passed in this push |
| Download | Unresolved: the download case observed `completed` under explicit test-side CDP `allow`; the later saved-file inventory assertion was not reached. This neither establishes native-default denial nor isolates a native policy defect |
| Same-tree PR execution | [PR run 41693077335](https://github.com/transparent-pegasus/qr-crypt/actions/runs/41693077335), Windows job `126116397612`, synthetic merge `d726b39217f427600202fce1947dd68250414c56`: the original PowerShell token helper failed before identity measurement; later native cases were not executed. The cause is unresolved, not a proven timeout. Push success does not erase this failure |
| Still pending | Native-default download observation with a discriminating control; reliable helper execution; signed MSIX, actual AppContainer token/capabilities, production listener and contaminated-package checks; supported Windows client, physical camera/clipboard, authorized fixed-offline-counterpart interoperability and public release |

Retained push evidence artifact `13258203074` has ZIP SHA-256
`7e69777d67203d73a12ce495a6344ad3a1e45b239997d295a45566ea5a5bd4c5`;
PR artifact `13258596081` has ZIP SHA-256
`157b6431421402ba53d9c636628537e228c31ad78869b5db7180ade29e9eab8c`.
These identify evidence archives, not signed product packages. CI artifact retention
is finite; later candidates require their own retained source/artifact measurements.
