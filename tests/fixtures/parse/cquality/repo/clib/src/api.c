#include "clib/api.h"
#include "internal.h"

static int unused_helper(int x);

static int counter = 0;
static const char *unused_name = "unused_name";
static int cb(int x) { return x + INTERNAL_LIMIT; }
static const handler_fn handlers[] = { cb };

/* helper is called by api_sum; unused_helper only in this comment. */
static int helper(int x) { return api_twice(x) + counter; }

static int unused_helper(int x) {
  return x * 3;
}

int api_sum(int a, int b) {
  counter++;
  return helper(a) + handlers[0](b);
}

/* Exported with no caller: library API, never reported. */
int api_unused_export(void) { return 42; }
