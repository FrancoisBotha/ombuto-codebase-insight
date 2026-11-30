/* The second C file of the call fixture (CCPP-005): an exported function, a
 * static helper with the same name as calls.c's, and decoys named like
 * calls.c's function pointer parameter (cb) and macro (CLAMP): calls to those
 * must never resolve here. */
#include "calls_util.h"

static int helper(int x) {
    return x - 1;
}

int util_scale(int x) {
    return helper(x) * 3;
}

int cb(int x) {
    return x;
}

int CLAMP(int x) {
    return x;
}
