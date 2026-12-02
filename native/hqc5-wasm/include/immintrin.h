/* Upstream src/ref/{hqc,parsing,vector}.h:9 include <immintrin.h> unconditionally,
 * yet the reference code calls no x86 intrinsic; Clang's own header #errors off x86. */
#ifndef HQC5_SHIM_IMMINTRIN_H
#define HQC5_SHIM_IMMINTRIN_H
#endif
