#include "clib/api.h"

static int test_only_unused(void) { return 0; }

int test_sum(void) { return api_sum(1, 1) == 2 ? 0 : 1; }
