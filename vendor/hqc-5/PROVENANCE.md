# HQC-5 v5.1.0 reference source

- Upstream: <https://gitlab.com/pqc-hqc/hqc>, tag `v5.1.0`, commit
  `06567ccbad10580d78dd7863b15d23f41076d57f`.
- License: public domain, as stated in the upstream `LICENSE` copied here. It covers the
  bundled PQClean FIPS 202 code too.
- Scope: the 27 C11 files that build the portable reference implementation (`src/ref`)
  of HQC-5 (HQC-256), the shared `src/common` code, and `lib/fips202`, plus `LICENSE`.
  Paths match upstream. The HQC-1 and HQC-3 parameter sets, the x86_64 AVX2 code, the
  NIST DRBG, and the tests and KATs are not vendored.

## Byte-identical to upstream

`SHA256SUMS` locks every vendored file. `.gitattributes` marks this directory `-text`,
so Git never rewrites line endings. Never edit these files: fix portability issues in
`native/hqc5-wasm/` instead.

To check the files against upstream:

```sh
git clone --branch v5.1.0 https://gitlab.com/pqc-hqc/hqc.git
git -C hqc rev-parse 'HEAD^{commit}'   # 06567ccbad10580d78dd7863b15d23f41076d57f
(cd hqc && sha256sum -c /path/to/qr-crypt/vendor/hqc-5/SHA256SUMS)
```

## wasm32 portability layer (`native/hqc5-wasm/`, repository license)

`native/hqc5-wasm/include/` is searched before the upstream headers:

- `parameters.h` includes the upstream `parameters.h` and redefines `BITMASK` with
  `UINT64_C(1)`. Upstream shifts `1UL`, which has 32 bits on wasm32, so
  `BITMASK(PARAM_N, 64)` becomes `1UL << 37` in `src/ref/gf2x.c:139` and
  `src/ref/vector.c:213`: undefined behaviour and a wrong mask. The build passes
  `-Werror=shift-count-overflow`, so it fails if the shim is ever bypassed.
- `immintrin.h` is empty. `src/ref/{hqc,parsing,vector}.h:9` include it unconditionally,
  but the reference code calls no x86 intrinsic, and Clang's header rejects non-x86
  targets.
- `string.h` and `stdio.h` declare the few libc functions that freestanding wasm32
  lacks. `bridge.c` defines `memcpy`, `memmove`, `memset`, and `memcmp`. Only upstream
  debug printing calls `printf`; `--gc-sections` removes that code.

`bridge.c` exposes fixed buffers and the KEM operations, and feeds upstream
`randombytes()` from the seed buffer that the caller fills.

## Build

`aube run build:hqc-wasm` runs `scripts/build-hqc5-wasm.mjs`. It requires
`zig version` to be exactly `0.16.0` (pinned in `native/hqc5-wasm/mise.toml`), checks
`SHA256SUMS`, and compiles with `-target wasm32-freestanding -mcpu=mvp`. `-mcpu=mvp`
limits code generation to WebAssembly 1.0, so the module needs no post-MVP engine
feature. The output is `src/crypto/pq/wasm/hqc5.wasm`: no imports, a fixed 2 MiB memory,
and the stack in `[0, 1048576)` below every buffer. Its SHA-256 is recorded in
`native/hqc5-wasm/hqc5.wasm.sha256`. `aube run check:hqc-wasm` rebuilds in a temporary
directory and fails unless both files match bit for bit.
