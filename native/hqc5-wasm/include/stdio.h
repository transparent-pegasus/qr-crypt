/* Only upstream debug printing calls printf (vect_print and VERBOSE blocks);
 * --gc-sections drops it, and the zero-import check proves nothing links it. */
#ifndef HQC5_SHIM_STDIO_H
#define HQC5_SHIM_STDIO_H
int printf(const char *format, ...);
#endif
