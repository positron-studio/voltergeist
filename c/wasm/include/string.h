/* The string.h functions voltergeist.h and trace-rx.h call, plus memchr (clang turns strchr into it), for the
 * freestanding wasm build; vg-wasm.c defines them. */
#ifndef VG_WASM_STRING_H
#define VG_WASM_STRING_H
#include <stddef.h>
void *memcpy(void *d, const void *s, size_t n);
void *memmove(void *d, const void *s, size_t n);
void *memset(void *d, int c, size_t n);
int memcmp(const void *a, const void *b, size_t n);
size_t strlen(const char *s);
char *strchr(const char *s, int c);
void *memchr(const void *s, int c, size_t n);
#endif
