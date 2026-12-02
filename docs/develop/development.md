# Development

Everything needed to build, run, and test QR Crypt locally. Product-level usage lives in
the [README](../../README.md).

## Documentation languages

English is the source of record under `docs/` (and the root `README.md`). Translations of
docs live under `docs/locales/<lang>/` with the same relative path as the English file —
for example `docs/locales/ja/develop/install-route-a/README.md` mirrors
`docs/develop/install-route-a/README.md`. Each English document that has a translation
links to it; translations link back to English. The product README translation stays at
the repository root as `README.ja.md` (GitHub language switcher).

## Tech stack

* React / React DOM / React Router
* Vite / TypeScript / Tailwind CSS v4
* shadcn/ui (Radix UI) + sonner
* Web Crypto API / IndexedDB (idb)
* Zod / qrcode / zxing-wasm (reader-only, camera scanning); v2 and v3 wire CBOR
  is the in-house canonical codec in `src/crypto/pq/canonical-cbor.ts` (no `cbor-x`)
* `@noble/post-quantum` (ML-KEM-1024, SLH-DSA-SHA2-256f) and the in-repo
  `src/crypto/pq/wasm/hqc5.wasm` (HQC-256, built from `vendor/hqc-5/` with Zig);
  both run only in the post-quantum Worker
* workbox-core / workbox-precaching / workbox-routing / workbox-strategies
* Vitest / Testing Library / Playwright (@playwright/test)
* Aube (package manager) / mise (pinned tool versions)
* Cloudflare Pages / GitHub Actions

## Required tools

Tool versions are pinned in `mise.toml`.

* node `26.5.0`
* aube `1.32.0`

```bash
mise install
```

Zig is pinned separately in `native/hqc5-wasm/mise.toml` (`zig = "0.16.0"`),
so only the jobs and commands that rebuild `hqc5.wasm` download it. It is
needed only for `aube run build:hqc-wasm` and `aube run check:hqc-wasm`; the
committed module serves development, tests, and builds. The pin moves only
through the `crypto-hqc` freshness unit, never as a routine toolchain bump,
because a different compiler can change the module's bytes.

```bash
mise -C native/hqc5-wasm install
aube run check:hqc-wasm   # verify vendor/hqc-5 and rebuild hqc5.wasm bit for bit
```

`check:hqc-wasm` verifies every file in `vendor/hqc-5/` against
`vendor/hqc-5/SHA256SUMS` and rejects unlisted files, requires exactly
`zig version` `0.16.0`, compiles with fresh temporary Zig caches, and fails
unless the result equals both `src/crypto/pq/wasm/hqc5.wasm` and
`native/hqc5-wasm/hqc5.wasm.sha256`. `build:hqc-wasm` rewrites the committed
module and that hash record instead; run it only for a deliberate, reviewed change to
`native/hqc5-wasm/` or `vendor/hqc-5/`. Reproduction has been measured only on
Linux x86-64. `vendor/hqc-5/` must stay byte-identical to the upstream tag;
portability changes belong in `native/hqc5-wasm/include/`
([security review](../security/security-review.md) §1).

npm is forbidden in this repository; every Node execution goes through `aube`.

## Initial setup

```bash
git clone <repository-url>
cd qr-crypt
mise install
aube ci          # or, first time only, aube install
```

## Development

```bash
aube dev         # dev server
aube typecheck   # TypeScript checks
aube lint        # ESLint
aube bench:pq    # post-quantum bench, Node only (reference values; not a substitute for on-device measurement)
```

Reference bench numbers from the maintainer's machine are recorded in
[browser-matrix.md](browser-matrix.md).

## Testing

```bash
aube test              # unit / integration / ui (Vitest)
aube test:pq-vectors   # post-quantum known-answer tests: FIPS 203/205 ACVP and HQC-5 v5.1.0
aube test:pq           # post-quantum integration
aube test:qr-multipart # multi-QR (OCF2) assembly and splitting
```

E2E:

```bash
aube exec playwright install chromium webkit
aube test:e2e
aube test:e2e:relay    # relay-only bundle (dist-relay), served without _headers
```

The web suite uses Chromium. The relay suite runs its common CSP, own-file
request, no-service-worker, sym/pq playback, non-message rejection, and
close/reopen checks in both `mobile-chromium` and `webkit`. WebKit skips
three individual API cases: text and PNG clipboard readback require the
unsupported `clipboard-write` permission grant, and fake-camera capture
requires Chromium's media launch flags. The clipboard cases inject decoder
results; the camera case uses a fake source and an injected visibility event.
These checks do not measure a physical camera or native OS background behavior.

On CI, the web job installs Chromium; the relay job uses
`aube exec playwright install --with-deps chromium webkit`. The
authoritative `validate` job step list and gate behavior are maintained in
[deployment.md](deployment.md#ci-flow).

## Build

```bash
aube build:prod
aube build:relay
```

`--mode prod` loads `.env.prod`.

`aube build:relay` builds the relay-only bundle into `dist-relay/` for the
native relay shells. The build fails when any module, worker, output file or
URL origin falls outside the lists in `scripts/relay-bundle-allowlist.mjs`;
re-measure those lists when dependencies change. `dist-relay/` is never
deployed to the web origin.

## Windows native relay candidate

`native/desktop/` embeds only `dist-relay/`. Its scoped `mise.toml` pins Rust
`1.99.1` with the required `rustfmt` component; Cargo pins Tauri `2.12.5` and
tauri-build `2.7.4` and commits the resolved graph. Tauri reads the application version from the root `package.json`;
the unpublished Cargo package has no separate release version.

Build on x64 Windows with the Visual Studio C++ build tools, Windows SDK and
WebView2 installed. The maintained Windows edition/runtime requirements and
remaining evidence gates are in [the host contract](../spec/native-relay.md).
From the repository root in PowerShell:

```powershell
$env:VITE_BUILD_SHA = (git rev-parse HEAD).Trim()
mise exec -- aube run build:relay
Push-Location native/desktop
mise install
mise exec -- cargo fmt -- --check
mise exec -- cargo test --release --locked --target-dir target
mise exec -- cargo build --release --locked --target-dir target
Pop-Location
.\native\desktop\target\release\qr-crypt-relay.exe
```

Build from a clean source tree so the complete displayed SHA identifies the
candidate. `--target-dir target` keeps the documented executable path even when
the developer has a global Cargo target directory. No Tauri CLI or JavaScript
API package is needed. The executable is
a developer candidate, not an MSIX/AppContainer or store-ready package. Linux
requires GTK/WebKit development libraries and has no product support claim.

For dependency review, use cargo-audit `0.22.2` and cargo-deny `0.20.2`:

```bash
cd native/desktop
mise exec -- cargo install cargo-audit --version 0.22.2 --locked
mise exec -- cargo install cargo-deny --version 0.20.2 --locked
mise exec -- cargo metadata --locked --format-version 1
mise exec -- cargo audit
mise exec -- cargo deny --locked check
```

Review all advisory notices, target reachability, source origins, licenses and
build scripts. An exit code alone does not clear informational maintenance or
soundness notices. Do not suppress an advisory or unknown license to pass a gate.
The source/license policy is `native/desktop/deny.toml`.

The shell selects one inline capability for `main` with no IPC permissions;
Tauri's internal bridge remains. Windows first creates a hidden blank controller,
registers HTTP(S) request filters for all contexts/source kinds, and installs the
visibility callback before navigating to embedded assets and showing the window.
Foreign or malformed requests receive an empty local 403; guard failures terminate
the process. `webview2-com` is a direct exact reference to the already locked
`0.39.1`, with no added package version or selected feature. This is a WebView
content-request boundary, not an OS network sandbox. The host forwards actual
minimize/hide/restore messages to WebView2 controller visibility. The existing
frontend hidden-state handler ends the session; restore does not request a new
session. Propagation failure terminates the process. Actual Windows OS lifecycle,
denied IPC, navigation, downloads and clipboard content still require the native
verification gate; source inspection and a browser run cannot establish them.

Tauri generates ACL inspection inputs under `native/desktop/gen/schemas/` and
`native/desktop/target/release/build/qr-crypt-relay-*/out/`. The generated
`capabilities.json` contains filesystem capabilities; the inline selection is
resolved with configuration during code generation. Inspect the effective ACL
and denied calls in the actual Windows candidate. Also retain the generated
Windows resource manifest from that build; a developer EXE does not prove
package capabilities or OS isolation.

Run automated native verification through
[`native-relay.yml`](../../.github/workflows/native-relay.yml) on its disposable
Windows runner. A direct Playwright invocation is insufficient: the workflow
first records `build.json`, the linked application manifest and
`launcher/tool.json`, proves the existing launcher/High/navigation/ACL/hide
controls, then runs the frozen caller and independent report tests. It invokes
[`prepare-download-harness.ps1`](../../tests/e2e-native-relay/prepare-download-harness.ps1)
to build and test the explicit `native-relay-download-profile` binary with
`--features native-e2e --bin native-relay-download-profile`, record current input
hashes under `.tmp/native-relay-evidence/download-profile/`, compare linked
manifests and run the helper's old-arity/relative-parent controls. The feature is
absent from default builds; the helper is excluded from the manual kit.
The isolated compiled download control and full original 18-case suite follow.
Manual Windows 11 x64 users use the verified kit's
[Japanese procedure](../../tests/manual/native-relay/README-ja.md); they do not
need Rust, Node, mise or the CI launcher.

Keep `VITE_BUILD_SHA` equal to that checkout's full HEAD. The suite launches the
actual EXE directly. Before waiting for CDP, the PowerShell helper measures that
owned process's `TokenIntegrityLevel` RID and `TokenElevation` through its held,
path/start-validated process handle with `TOKEN_QUERY` only. `native.integrity`
must be exactly `{ rid: 8192, elevated: false }`; missing measurements fail setup,
and other values fail immediately with `NATIVE_RELAY_INTEGRITY` and the measured
values. [Elevated WebView2 hosts ignore environment overrides](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#recommended-privilege-level-for-webview2-host-applications).
The accepted process must use its own verified WebView2 profile and test-side CDP
port. Attach with Playwright's `noDefaults: true`: its default focus emulation
otherwise keeps the document visible during real OS hide/minimize operations.
The suite replaces the test session's clipboard, reads native text/PNG
content, and minimizes, hides and
restores the same owned HWND. Hide requires an invisible, non-minimized window
and an actual hidden DOM state before checking camera teardown. CI's isolated
hide-forwarding mutation must fail the dedicated `NATIVE_RELAY_HIDE_DOM` assertion.
Native Windows text must match every frame in order with exact CRLF separators;
the DOM representation uses LF. Do not trim or normalize away other differences.
Camera pixels are synthetic and decoded by the shipped WASM;
this does not measure a physical camera or Windows 11 client compatibility.
Non-Windows hosts and missing/mismatched candidate inputs fail setup.

[`native-relay.yml`](../../.github/workflows/native-relay.yml) builds on Windows
Server 2025, checks the compiled context and actual WebView, and retains the linked
manifest, generated ACL inputs and build hashes before runtime controls. CI alone
uses [`run-medium.ps1`](../../tests/e2e-native-relay/run-medium.ps1) to derive a
restricted version of its own primary token with `CreateRestrictedToken` flags
`LUA_TOKEN | DISABLE_MAX_PRIVILEGE` (`0x5`). It sets only the new token to Medium,
validates its integrity and elevation, and appends a non-inheritable `GENERIC_ALL`
allow for its actual `TokenUser` SID to its private default DACL, preserving all
existing entries and their order and verifying readback. This addresses the measured
administrator-default pipe failure; it changes no existing filesystem, desktop or
process ACL. It uses `CreateProcessAsUserW` to start
the selected PowerShell in the checkout with the same user's inherited environment
and desktop. The child starts suspended, joins a private kill-on-close Job Object
without breakaway, then resumes. Deadlines terminate and verify the owned tree
before returning `124` with `NATIVE_RELAY_LAUNCH_TIMEOUT:`; setup or cleanup errors
fail closed. Normal child exit codes are preserved. The fixture still directly
owns the release EXE; the Medium child captures stdout/stderr separately for parent
readback. A preceding probe requires checkout CWD, the selected mise and pinned
aube/Node, distinct stream sentinels and deliberate exit `37`. The independent
`medium-launcher-timeout.ps1` control checks deadline cleanup. Launcher source and
selected tool hashes are retained. No profile import, global configuration,
credential cache or environment copying is used. The measured launcher correction
does not by itself establish native acceptance.

An untouched-runner control selects only the existing identity case. It must
fail solely at the owned-token guard with RID `12288` and `elevated: true`, the
original source/EXE/lock identity and owned-process/requested-temp cleanup.
The elevated host may ignore the requested profile; removal of that temporary
directory does not verify or clean its unknown default WebView profile.
Then the original EXE must pass all 18 cases under measured Medium without skips
or retries. The compiled hide mutant uses the same Medium command chain and must
fail only the existing DOM-hide assertion. Both controls decode the pinned
Playwright JSON reporter's Buffer attachment from its Base64 `body`, retaining
candidate/token and cleanup evidence. Reports and separate streams live under
`.tmp/native-relay-evidence/{launcher,integrity-negative,hide-negative,download-profile,download-negative,medium}`,
with the ordinary HTML report under `playwright-report/native-relay`.
At source `75b1324965b9a966a544f0191d6abb8b19e38bd1`, Windows Server 2025
with WebView2 `156.0.4314.50` passed 16 of 18 cases, including all five OS lifecycle
cases and native text/PNG clipboard content. The original hide case passed and
the compiled hide control failed its intended assertion. External navigation
still reached the owned loopback sink; the download case observed completion.
The older test-side CDP download `allow` settings overrode native handling.
The maintained download case now prepares an exclusively owned profile/destination
using the test helper's existing set/close/read protocol. It requires the actual
Medium token, nonce/PID-bound receipt, normal helper exit/pipe EOF and job drainage
before launching the candidate. One browser CDP session uses native `default`
behavior with events enabled and no download path. Before/final bounded GUID
observations and complete no-reparse inventories must agree; silence is unresolved.
The same denial assertion runs against an isolated one-site download-allow mutant,
which must complete a matching GUID and save the exact contained 27-byte inert
payload. Candidate drainage and root/parent removal require independent proof;
uncertain ownership retains storage and fails, with primary and cleanup errors
recorded separately. Nested reports are validated by the shared
[`download-report.mjs`](../../tests/e2e-native-relay/download-report.mjs) against
independent build/helper/host identities.
At source `5ff18c2f6481eb7bd46cc166b296a5e56861717d`, attempt `41869381043`
observed original cancellation with empty inventories and mutant completion with
the exact payload, including cleanup. That diagnostic CI attempt remains failed
because its old aggregation could not read an omitted leaf `suites` field.
The maintained full-suite and control gates still require a new Windows result;
these observations establish neither Windows 11 physical/camera compatibility,
MSIX/Store readiness, offline crypto behavior nor absence of runtime dependencies. See the [dated results](../security/security-review.md#111-windows-native-runtime-checkpoint-2026-11-04).
The subsequent request-stage correction produced zero owned-sink hits and a local
403 followed by `net::ERR_ABORTED`; CDP still records the attempted GET. Retain
both request/response evidence and the server observation when assessing that
boundary. A DevTools request event alone is not proof of network contact.
Require exactly that local-response sequence and complete bounded metadata for
navigation, alongside zero sink hits; silent or incomplete observations do not
satisfy it. Popup requires zero external requests and passive events.
All 18 cases must pass on the same candidate; a launcher probe or Linux
discovery is insufficient. Medium integrity does not establish AppContainer or
compromised-OS isolation. Separate mutation
checkouts must reject permissive navigation and an added IPC permission without
replacing the tested EXE. The Linux job audits the full lock and checks the Windows
dependency graph under the strict source/license/advisory policy. Outputs are
unsigned developer artifacts; package isolation and release gates remain separate.

## Environment variables

| File | Role |
| --- | --- |
| `.env.example` | Tracked in Git. Template and non-secret defaults |
| `.env.prod` | May be tracked in Git. Non-secret production settings |
| `.env.local` | Not tracked in Git. Per-developer non-secret settings |

Important:

* `.env.local` is optional. Without it, the defaults in `.env.example` / `.env.prod` pass all gates (`aube ci` through `aube test:e2e`)
* `VITE_*` values are embedded in the built client code, so **they must never contain secrets**
* Do not put encryption keys, private keys, Cloudflare API tokens, or decryption material in `.env`
* Do not use feature flags as access control or secret protection
* `VITE_ENABLE_RSA`, `VITE_REQUIRE_SIGNATURE`, and `VITE_DEFAULT_PQ_PROFILE` are
  **retired and rejected**. Their presence in the environment — including the
  false/default values `.env.example` and `.env.prod` once carried — fails
  environment validation at application startup, rather than being accepted and
  normalized away. Delete those lines from any `.env.local` still holding them.
  The rejection is a startup check, not a build check: `aube build:prod` still
  succeeds with a stale value and embeds it, so a build that carries one fails
  for every user instead of failing in CI
* The same startup check rejects the retired post-quantum
  `VITE_DEFAULT_ALGORITHM=MLKEM1024_MLDSA87_A256GCM` and any
  `VITE_MAX_PLAINTEXT_BYTES` above `60000`. The active values are `A256GCM`
  (the default) and `MLKEM1024_HQC256_SLHDSA256F_A256GCM`

## Pre-release checklist

Before any production-grade release or `release-approved` determination, work through
[../security/security-review.md](../security/security-review.md) §3, and check the current
blockers recorded in §1 of the same document.
