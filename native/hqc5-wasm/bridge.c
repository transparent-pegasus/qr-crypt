/*
 * Zero-import bridge from the PQ Worker to unmodified HQC-5 v5.1.0 (vendor/hqc-5).
 * JS fills the exported slots, runs one operation, copies the outputs, then calls
 * hqc5_wipe() and zeroes [hqc5_stack_low(), hqc5_stack_high()).
 */
#include <stddef.h>
#include <stdint.h>
#include "crypto_memset.h"
#include "hqc-kem.h"
#include "parameters.h"
#include "randombytes.h"

/* Freestanding wasm32 has no libc, and -mcpu=mvp lowers copies and fills to these
 * calls; no_builtin stops each body from being turned back into a call to itself.
 * Upstream calls neither memmove nor memcmp; they exist only for calls the compiler
 * may synthesize. memcmp exits early and is NOT constant-time: never use it on secret
 * data (upstream compares secrets with vect_compare). */
__attribute__((no_builtin)) void *memcpy(void *restrict dst, const void *restrict src, size_t n) {
    uint8_t *d = dst;
    const uint8_t *s = src;
    while (n--) *d++ = *s++;
    return dst;
}

__attribute__((no_builtin)) void *memmove(void *dst, const void *src, size_t n) {
    uint8_t *d = dst;
    const uint8_t *s = src;
    if ((uintptr_t)d < (uintptr_t)s) {
        while (n--) *d++ = *s++;
    } else {
        while (n--) d[n] = s[n];
    }
    return dst;
}

__attribute__((no_builtin)) void *memset(void *dst, int c, size_t n) {
    uint8_t *d = dst;
    while (n--) *d++ = (uint8_t)c;
    return dst;
}

__attribute__((no_builtin)) int memcmp(const void *a, const void *b, size_t n) {
    const uint8_t *x = a;
    const uint8_t *y = b;
    for (; n; --n, ++x, ++y) {
        if (*x != *y) return *x - *y;
    }
    return 0;
}

static uint8_t ek_buf[CRYPTO_PUBLICKEYBYTES];
static uint8_t dk_buf[CRYPTO_SECRETKEYBYTES];
static uint8_t ct_buf[CRYPTO_CIPHERTEXTBYTES];
static uint8_t ss_buf[CRYPTO_BYTES];
static uint8_t seed_buf[PARAM_K + SALT_BYTES]; /* keygen: seed_kem; encaps: m || salt */

/* randombytes() hands out seed_buf only, within the budget the running operation
 * set; any overdraw clears the cursor so the operation fails closed. */
static const uint8_t *seed_cursor;
static size_t seed_remaining;

int randombytes(uint8_t *out, size_t outlen) {
    if (seed_cursor == NULL || outlen > seed_remaining) {
        seed_cursor = NULL;
        return -1;
    }
    memcpy(out, seed_cursor, outlen);
    seed_cursor += outlen;
    seed_remaining -= outlen;
    return 0;
}

extern uint8_t __stack_low, __stack_high; /* linker-defined; the stack sits below every slot */

uint8_t *hqc5_ek_ptr(void) { return ek_buf; }
uint8_t *hqc5_dk_ptr(void) { return dk_buf; }
uint8_t *hqc5_ct_ptr(void) { return ct_buf; }
uint8_t *hqc5_ss_ptr(void) { return ss_buf; }
uint8_t *hqc5_seed_ptr(void) { return seed_buf; }
uint8_t *hqc5_stack_low(void) { return &__stack_low; }
uint8_t *hqc5_stack_high(void) { return &__stack_high; }

void hqc5_wipe(void) {
    memset_zero(ek_buf, sizeof ek_buf);
    memset_zero(dk_buf, sizeof dk_buf);
    memset_zero(ct_buf, sizeof ct_buf);
    memset_zero(ss_buf, sizeof ss_buf);
    memset_zero(seed_buf, sizeof seed_buf);
    seed_cursor = NULL;
    seed_remaining = 0;
}

/* Succeeds only if upstream succeeded and drew exactly the budgeted seed bytes. */
static int32_t finish(int8_t status) {
    int32_t ok = status == 0 && seed_cursor != NULL && seed_remaining == 0;
    seed_cursor = NULL;
    seed_remaining = 0;
    memset_zero(seed_buf, sizeof seed_buf);
    if (ok) return 0;
    hqc5_wipe();
    return -1;
}

int32_t hqc5_keygen(void) {
    seed_cursor = seed_buf;
    seed_remaining = SEED_BYTES;
    return finish(hqc_kem_keygen(ek_buf, dk_buf));
}

int32_t hqc5_encaps(void) {
    seed_cursor = seed_buf;
    seed_remaining = PARAM_K + SALT_BYTES;
    return finish(hqc_kem_encaps(ss_buf, ct_buf, ek_buf));
}

int32_t hqc5_decaps(void) {
    seed_cursor = seed_buf;
    seed_remaining = 0;
    return finish(hqc_kem_decaps(ss_buf, dk_buf, ct_buf));
}
