/* Upstream BITMASK shifts 1UL, which is 32 bits on wasm32: BITMASK(PARAM_N, 64)
 * becomes 1UL << 37, undefined behaviour. Widen it here so vendor/hqc-5 stays
 * byte-identical; -Werror=shift-count-overflow fails the build if this is bypassed. */
#ifndef HQC5_SHIM_PARAMETERS_H
#define HQC5_SHIM_PARAMETERS_H
#include <stdint.h>
#include_next "parameters.h"
#undef BITMASK
#define BITMASK(a, size) ((UINT64_C(1) << ((a) % (size))) - 1)
#endif
