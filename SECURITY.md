# Security Policy

## Reporting a vulnerability

Please report vulnerabilities privately via GitHub's **private vulnerability
reporting** (the "Report a vulnerability" button under this repository's
**Security** tab, which opens a draft Security Advisory). Do not open a public
issue for security problems.

Include, where possible: affected component or file, reproduction steps, and
the impact you believe it has (e.g. key material exposure, plaintext
persistence, bypass of the offline acknowledgement or OnlineGate flow).

## Scope

In scope:

- This repository: the offline-first encryption PWA and the native ciphertext
  relay under development, including cryptographic code paths, storage handling
  (IndexedDB / localStorage), service worker, native host boundaries, and build
  tooling. The [native relay contract](docs/spec/native-relay.md) records its
  separate device requirements and pending release gates.
- The HQC-256 WebAssembly module (`src/crypto/pq/wasm/hqc5.wasm`), its bridge and
  portability layer (`native/hqc5-wasm/`), and its reproducible build. The vendored
  upstream reference code in `vendor/hqc-5/` is kept byte-identical to its release;
  a flaw there is in scope here and also belongs with the upstream HQC project.

Out of scope:

- There is **no server component**. The app performs no network transfer of
  key material or plaintext; issues in third-party hosting of the static
  files are out of scope here (report them to the host).
- Vulnerabilities requiring a fully compromised device or browser.

## Response

This project is maintained by a **single maintainer**. Reports are handled on
a **best-effort** basis: expect an initial acknowledgement typically within a
couple of weeks, with no guaranteed fix timeline.

## Project status — not release-approved

Public availability of this repository does **not** mean it has passed a
release gate. The codebase is **not independently audited**, including its use of
`@noble/post-quantum` and the in-repository HQC-256 WebAssembly module. See
[docs/security/security-review.md](docs/security/security-review.md) for current release
blockers and review status, and
[docs/security/threat-model.md](docs/security/threat-model.md) for accepted risks and known
limitations (including that wipe-on-online is best-effort logical deletion —
physical erasure is not guaranteed).

## No bug bounty

There is no bug bounty program; no monetary reward is offered for reports.
