/* Call sites for C (CCPP-005): free calls, calls through struct fields and
 * function pointers, and function-like macros. */
#include <stdio.h>
#include "calls_util.h"

#define CLAMP(x) ((x) < 0 ? 0 : (x))

struct ops {
    int (*write)(int);
};

static int helper(int x) {
    return x + 1;
}

int twice(int x) {
    return helper(x) * 2;
}

int run(struct ops *o, int (*cb)(int), int v) {
    int (*fp)(int) = helper;
    int a = cb(v);
    int b = (*fp)(v);
    int c = o->write(v);
    printf("%d\n", a);
    return CLAMP(a + b + c) + util_scale(v) + twice(v);
}
