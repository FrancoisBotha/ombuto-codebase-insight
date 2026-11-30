/* tricky.c: preprocessor and declarator edge cases (CCPP-002, NFR-083). */
#include "tricky.h"

int first(void) { return 1; }

#ifdef _WIN32
int platform_init(int flags) {
#else
int platform_init(int flags, int mode) {
#endif
  if (flags) {
    return 1;
  }
  return 0;
}

API_EXPORT(int) exported_api(int a) { return a; }

DEFINE_HANDLER(on_click) {
  return 1;
}

int old_style(a, b)
  int a;
  char *b;
{
  return a && b ? 1 : 0;
}

typedef void (*callback_t)(int, void *);
static void (*saved_cb)(int, void *);

int (*pick(int which))(int) {
  return 0;
}

void run(callback_t cb, void (*fallback)(int)) {
  if (cb) {
    cb(1, 0);
  } else if (fallback) {
    fallback(2);
  }
}

int last(void) { return 2; }
