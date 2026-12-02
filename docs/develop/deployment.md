# Deployment (Cloudflare Pages, Direct Upload)

This is not run in parallel with GitHub's Cloudflare Git Integration. GitHub Actions
uploads `dist` via Wrangler (Direct Upload).

Both Pages upload steps run Wrangler 4.155.0 from
`deploy/node_modules/.bin/wrangler`. `deploy/package.json` pins it exactly;
the pinned aube 1.32.0 installs its reviewed graph from the committed
`deploy/aube-lock.yaml` with `aube -C deploy ci`. This deploy graph is assessed
separately from the root dependencies and their `aube.overrides`.

In both `validate` and `deploy`, the step immediately after mise setup resolves
`mise which node` from the checkout and appends its directory to `$GITHUB_PATH`.
Later steps therefore use the real Node binary pinned in `mise.toml`, including
from `${{ runner.temp }}`, where mise shims cannot resolve that file.

To update Wrangler after review, run:

```bash
aube -C deploy update --latest --exact wrangler
aube -C deploy audit
```

Commit `deploy/package.json` and `deploy/aube-lock.yaml` together, and update
the recorded version and CI version smoke test.

CI pin reconciliation on 2026-10-30 retained Wrangler action v4.0.0 at
`ebbaa1584979971c8614a24965b4405ff95890e0`; the binary was 4.155.0.
The locked CLI replaced that action on 2026-11-02.
Artifact upload/download use v7.0.2 at
`cf430e030ddbb5b0abf93d22962f4752f3646cd9` and v8.0.2 at
`9000827ccba6bdab643e8b6fd33ac0654aef8333` respectively. Cosign's installer
uses merged upstream [PR #252](https://github.com/sigstore/cosign-installer/pull/252),
commit `af595e623eec1ede52d6322f53b635d5def0a95a`, which embeds the requested
Cosign 3.1.3 and checks its vetted hardcoded digest before execution. This is
an explicit upstream-commit pin; installer v4.1.2 has the affected bootstrap.
Checked 2026-11-05: [installer v4.1.3](https://github.com/sigstore/cosign-installer/releases/tag/v4.1.3)
embeds Cosign 3.1.4. The workflow retains the reviewed 3.1.3 bootstrap
and matching requested version. [Security review §1.6](../security/security-review.md)
records the hash, tested source and assurance limits; no hosted CI pass follows
from this static pin correction.

## Prerequisites

1. From the repository root, create the Pages project on the Cloudflare side
   using the same locked Wrangler version:

   ```bash
   aube -C deploy ci
   deploy/node_modules/.bin/wrangler pages project create <name>
   ```

2. Register the GitHub Repository Secrets (an API token with the minimum permissions required for Pages deploys):
   * `CLOUDFLARE_ACCOUNT_ID`
   * `CLOUDFLARE_API_TOKEN`
3. Register the GitHub Repository Variables:
   * `CLOUDFLARE_PAGES_PROJECT` — the production project deployed from `main`
   * `CLOUDFLARE_PAGES_PROJECT_DEV` — the development project deployed from `dev`
4. In Settings > Actions > General, enable **Allow GitHub Actions to create and approve pull requests**. This repo-wide setting is required by the promotion workflow and also grants review-approval capability to every workflow with `pull-requests: write`. The approval half is unused here because the ruleset requires 0 approvals.

## CI flow

`.github/workflows/cloudflare-pages.yml` runs on every branch and on every pull
request targeting `main` or `dev`:

* The `validate` job installs the frozen dependency graph (`aube ci`) and audits
  it (`aube audit`). It also installs the deploy lock (`aube -C deploy ci`),
  audits it (`aube -C deploy audit`), and smoke-tests from `${{ runner.temp }}`.
  The smoke requires `node --version` to equal `v` plus the `mise.toml` Node pin
  and the locked Wrangler's `--version` to equal `4.155.0`. Explicit `shell: bash`
  enables `pipefail`, so either command's failure blocks deployment.
  Next, `mise install` in `native/hqc5-wasm` installs the Zig version pinned by
  `native/hqc5-wasm/mise.toml` (`0.16.0`, with the reusable mise cache
  disabled), and `aube run check:hqc-wasm` verifies `vendor/hqc-5/` against
  its `SHA256SUMS`, rebuilds `hqc5.wasm` in a temporary directory, and fails
  unless the result equals the committed `src/crypto/pq/wasm/hqc5.wasm` and
  `native/hqc5-wasm/hqc5.wasm.sha256` bit for bit. Both steps run before any
  check or build. Only this job and the release `build` job download Zig;
  `e2e`, `e2e-relay`, `deploy`, `native-relay`, and `security-maintenance`
  never do, because the pin is scoped to that directory rather than the root
  `mise.toml`.
  It then runs type checking, lint, unit tests, post-quantum
  known-answer and integration tests, multipart QR tests, the production
  build, and the relay-only build (`aube run build:relay`). The relay-only
  build fails when any module, worker, output file or URL origin falls outside
  `scripts/relay-bundle-allowlist.mjs`. The audit step has no `continue-on-error`: an open known npm advisory
  fails the job on the next triggered run. Scheduled/manual external
  maintenance is also required by the approved 2026-09-07 contract below;
  neither gate replaces the freshness review of the written advisory record.
  The `e2e` job also always runs. Playwright builds with
  `aube run build:prod` and serves `dist/` with `aube run serve:dist`, so the
  browser receives the `_headers` response policy rather than running against
  Vite preview without those headers
* The `e2e-relay` job builds `dist-relay/` and serves it with
  `SERVE_DIST_HEADERS=none`, because the native relay shells receive no
  response headers. It disables the reusable mise cache and installs both
  Chromium and WebKit. The `mobile-chromium` and `webkit` projects both check
  CSP, own-file requests, no service worker, sym/pq playback, non-message
  rejection, and close/reopen cleanup. WebKit skips only the text and PNG
  clipboard readback cases (their `clipboard-write` permission grant is
  unsupported) and fake-camera capture (Chromium-only media flags).
  Injected decoder results, the fake camera, and the injected visibility
  event do not establish physical-camera or native OS background behavior.
  `dist-relay/` is never uploaded or deployed; only `dist/` reaches
  Cloudflare Pages and the release archive
* The `deploy` job requires `validate`, `e2e` and `e2e-relay` to pass, and only runs on a `push`:
  `main` deploys to `CLOUDFLARE_PAGES_PROJECT`, `dev` deploys to
  `CLOUDFLARE_PAGES_PROJECT_DEV`. It publishes the artifact `validate` built
  rather than rebuilding, so the deployed bytes are the validated ones.
  After checkout and mise setup, it installs `deploy/aube-lock.yaml` with
  `aube -C deploy ci`. The secret-free `Verify the deploy runtime` step repeats
  both version checks from `${{ runner.temp }}` before the uploads.
  Both upload steps run from `${{ runner.temp }}` so
  Wrangler cannot infer a Pages branch deployment from the checkout's branch:
  `"$GITHUB_WORKSPACE/deploy/node_modules/.bin/wrangler" pages deploy "$GITHUB_WORKSPACE/dist" --project-name="$PAGES_PROJECT"`.
  The job has only `contents: read`; Cloudflare credentials are scoped to the
  two upload steps. It passes no `gitHubToken`, requests no `deployments: write`,
  and creates no GitHub Deployment records
* Every other branch and every pull request runs the checks only
* A `push` to `main` additionally publishes a signed prerelease via
  `.github/workflows/github-release.yml`. Its build job independently installs
  the frozen dependency graph and runs `aube audit` unconditionally before type
  checking, building, or packaging. After the audit it repeats `validate`'s
  scoped Zig install and `aube run check:hqc-wasm`, so the published
  `hqc5.wasm` is reproduced from `vendor/hqc-5/` and `native/hqc5-wasm/` in the
  job that builds the release; the sign and publish jobs never download Zig. The sign job requires that build job, and
  publication requires both, so a failed release audit cannot reach signing or
  publication. The workflow calls `scripts/release/package-static-pwa.sh` to
  package `dist` into the static install ZIP offered as the default install
  route A, signs it with Cosign, and renders the `INSTALL.txt` verification and
  local-server instructions carried inside the ZIP
  from the versioned template
  `docs/develop/install-route-a/INSTALL.template.txt` through
  `scripts/generate-install-txt.mjs`, so a verifier can regenerate that member
  byte-for-byte. The approved archive-browser contract below requires
  `scripts/release/test-packaged-pwa.sh` to run the full browser suite against
  those extracted archive bytes and bind signing/publication to the checked
  archive digest. Local verification is recorded below.

`.github/workflows/dev-to-main-pr.yml` checks out full history on a `dev` push,
or on an intentional `workflow_dispatch`, and builds a best-effort manifest from merge
commits since the `main`/`dev` merge base. It fetches available pull-request titles
and author, separates product changes from CI/docs/chore entries, and updates
the body of a matching open promotion PR. If none exists, `dev` has commits
ahead of `main`, and `main` does not already have `dev`'s commit tree, it opens
the pull request titled `release: promote dev to production`. It never merges
or pushes. The title says release rather than merge because merging it is what
deploys production and publishes the signed release.

Failed title/author API lookups are omitted, and squash/rebase merges are not
listed. The promotion body therefore does not provide a complete change inventory.

* Closing this PR without merging is a pause, not a permanent veto: the next push to `dev` opens a new one because a new dev commit is new information; `workflow_dispatch` also opens one as a deliberate human action, so it cannot conflict with a human veto
* This is a real production gate only while `main`'s ruleset requires `validate` and `e2e` with strict up-to-date status checks. If those required checks are removed, even a red dev push becomes an openly mergeable production promotion
* If `dev` is behind or diverged from `main`, strict required status checks block the merge until `dev` contains `main`; resolve that human sync problem before merging
* A PR opened by Actions may show **"Approve workflows to run"** for its pull-request checks; approve it when shown. The push-event `validate` and `e2e` checks on the same head SHA have already run
* Force-pushing `dev` is blocked by the ruleset's `non_fast_forward` rule and empty `bypass_actors`, so the workflow needs no separate force-push guard

## Release browser and archive verification (2026-09-07)

`E2E_ARTIFACT_ROOT` selects an absolute, existing directory for browser tests.
In that mode Playwright starts the header-aware server from the selected root
without building. The full release browser suite executes the extracted ZIP's
JavaScript, assets, and service worker. Ordinary checkout tests still build
before serving. Invalid artifact roots fail instead of falling back to checkout.

`scripts/release/check-packaged-responses.mjs` runs in Playwright's artifact
setup on that same server: sentinel body/cache, root CSP, manifest MIME, SPA
fallback bytes, and every packaged JS/CSS/WASM response and MIME type are
checked. `scripts/release/verify-tested-archive.py` compares every extracted
member directly with the verified ZIP, including `INSTALL.txt` and
`SHA256SUMS.files`; the manifest is not trusted as an inventory. Unsafe,
duplicate, non-regular, missing, extra, or differing members fail.

The gate is `bash scripts/release/test-packaged-pwa.sh`, with the packager's
`RUNNER_TEMP` layout, `ARCHIVE_NAME`, and `GITHUB_OUTPUT`. It verifies the
existing archive digest and complete member identity before and after browser
execution. Only success writes `tested_archive_sha256`; build exports
`tested-archive-sha256`, checked before Cosign signing, before publication,
and against the published/downloaded ZIP. Existing checksum, immutable
artifact-ID, source-identity, signature, and job privilege checks remain.
No repackage or rebuild follows the gate.

Local integrated verification used source
`66076e0eb5be608424230c9ec6474fbd7d1e94c4` with Noble 0.7.1. The full ordinary
and extracted-archive browser suites each passed **40/40**, with no retries.
The archive SHA-256 was
`5f6ee82a14a142889beba28f4ad31cf3866c8a2c8be4abb963e6a7a2a3f336e0`;
all 19 members and archive bytes matched before/after, and the emitted tested
digest matched. These are local results, not an executed hosted sign/publish run.

Independent regressions are `tests/unit/release-packaged-pwa.test.ts`,
`tests/unit/release-tested-archive.test.ts`, and
`tests/e2e/release-artifact.spec.ts`. The browser regression executes healthy
and damaged copies through the existing app-boot scenario. In both complete
suites, the healthy child passed and the damaged child failed with
`QR_CRYPT_DAMAGED_ARTIFACT_EXECUTED` at the selected JavaScript asset URL.
The original bytes and browser boot remained good. This proves execution of
packaged bytes separately from the integrity gate's mutation rejection.
Controlled process fixtures prove orchestration behavior only; they are not
substitutes for that real browser result.

Reference-server archive tests do not certify benign source, the build
toolchain, hardware, the actual Route A server, or reproducibility across
environments. Route A's independently obtained policy, signature verification,
authenticated source rebuild, complete member comparison, trusted server,
reserved origin, and physical custody remain mandatory.

## Release hardening contract (2026-10-29)

Artifact-producing jobs disable reusable mise tool caches and install browser
tooling before packaging. Immediately after ZIP creation, the packager records
`packaged_archive_sha256`. The extracted-archive gate checks the ZIP digest and
every member before and after browser execution, then exports the tested
digest. Signing and publication compare the original packaged and tested
digests with the actual bytes; no repackage follows testing.

These controls reduce cache reuse and post-package substitution opportunities.
They do not establish benign tools/source or protect a compromised runner.
The 2026-09-07 results above remain historical; this contract adds no hosted
signing, publication, or environment-independent rebuild evidence.

## External security maintenance (2026-09-07)

`.github/workflows/security-maintenance.yml` runs daily at **06:23 UTC** and
on manual dispatch. Workflow permissions default to empty; its job has only
`contents: read`. Actions use full SHA pins and checkout credentials are not
persisted. After frozen installation it runs `aube audit`. The 2026-11-02
extension installs and audits the deploy lock with `aube -C deploy ci` and
`aube -C deploy audit`. Both deploy-toolchain checks and the release check
still run after an earlier install/audit failure unless cancelled.

The 2026-10-29 extension uses `bash scripts/check-assessed-releases.sh` to
read both exact stable pins from cwd `package.json`: `@noble/post-quantum`
and `zxing-wasm`. It queries each project's official GitHub latest-release
endpoint. Equal versions with or without a leading `v` pass. A differing
version, non-exact local pin, draft/prerelease, malformed or empty response,
or fetch error fails visibly; trailing whitespace is rejected. Both checks
run even when one fails. Signal tests use
`tests/unit/assessed-release-check.test.ts` and the offline
`tests/fixtures/assessed-release-gh.py` API fixture.

The predecessor's integrated tests, Actionlint/ShellCheck, zero-advisory audit,
and live Noble 0.7.1 comparison passed on 2026-09-07. That dated result does
not verify the extended monitor. New integrated and hosted outcomes require
separate evidence; local checks do not establish scheduler or notification
provisioning.

This is maintainer-side monitoring only. It supplies no supported in-app
upgrade, changes no device key or policy, and selects no dependency version.
A detected Noble release requires the complete `crypto-noble` review; a
decoder release requires the `deps` unit's release/advisory/provenance review,
WASM hash/size and upstream-commit record, and same-origin/precache/CSP checks.

## Release rebuild evidence

After its first production build, the release workflow calls
`scripts/release/verify-build-determinism.sh` to build again with the same source
SHA and toolchain in one runner. The script moves the first `dist` under
`RUNNER_TEMP` before the second build, compares the sorted file sets and every
file hash, and restores the first build for packaging. Keeping build A outside
the repository is required:
Tailwind scans the project tree, so a copied build or extracted archive left there
can change the second build's CSS and create a false mismatch.

`scripts/release/package-static-pwa.sh` checks the static closure through
`scripts/release/validate-static-closure.cjs` and writes the archive through
`scripts/release/write-static-zip.py`. Packaging adds `SHA256SUMS.files` as a
member inside the signed ZIP after `INSTALL.txt` and before mode/timestamp
normalization. It hashes every other
archive member, including `INSTALL.txt`, and excludes only itself. The published
release assets remain exactly three: the ZIP, the external ZIP-only
`SHA256SUMS`, and the `.sigstore.json` bundle. `SHA256SUMS.files` is not a fourth
asset. The archive's `INSTALL.txt` contains the clean-checkout, pinned-toolchain,
member-set, and per-file rebuild comparison commands, including the scoped Zig
install and `aube run check:hqc-wasm` before the production build; both the
archive extraction and any copied build tree must remain outside that checkout.
`hqc5.wasm` reproduction has been measured only on Linux x86-64
([security-review.md](../security/security-review.md) §1).

[install-route-a/README.md](install-route-a/README.md) §5.

## `public/_headers` / `public/_redirects`

* `_redirects`: SPA routing (`/* /index.html 200`)
* `_headers`: security headers such as CSP, plus `Cache-Control: no-cache` for the SW / manifest (see [deviations.md](deviations.md))

`aube run build:prod` copies both files into `dist/`. It derives the CSP for the
`/*` rule in `public/_headers` and injects supported directives into
`dist/index.html` before the application scripts when the server does not
interpret `_headers`. Meta CSP fallback and `frame-ancestors` header-only rule:
[threat-model.md](../security/threat-model.md) §2. Other security headers and
the cache rules are not represented by that tag.

`aube run serve:dist` is the repository's reference server for tests and release
validation. It reads the selected document root's `_headers`, applies matching
rules, serves the MIME types used by the PWA, and implements the current
`_redirects` SPA fallback to `/index.html`. The Playwright configuration uses it
for the normal e2e suite; the release contract also uses it for the extracted
ZIP. These checks do not validate a different operator-supplied server.

A self-hosted install (route A) still needs a separately trusted static server
that reproduces the bundled response-header and routing behavior. Authoritative
server and CSP/`frame-ancestors` requirements:
[install-route-a/README.md](install-route-a/README.md) §7, steps 3–4. The full Route A
procedure — Cosign inputs, checksum, independent rebuild-and-compare, deploy,
and host:port origin boundary — is
[install-route-a/README.md](install-route-a/README.md). Its mandatory set matches
the archive's `INSTALL.txt`; do not treat this page as a second incomplete copy
of that procedure.

Host:port origin boundary and Route A vs B assurance:
[install-route-a/README.md](install-route-a/README.md) §8. High-assurance use
must use Route A only.
