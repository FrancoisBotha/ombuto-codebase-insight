/* Public API of clib (CCPP-007 dead-code fixture). */
#ifndef CLIB_API_H
#define CLIB_API_H

int api_sum(int a, int b);
int api_unused_export(void);

/* Used by an includer (api.c): not dead. */
static inline int api_twice(int x) { return 2 * x; }

/* No file uses it: an unused static function in a header. */
static inline int api_unused_inline(int x) { return x - 1; }

#endif
