/* Golden fixture for the C smell rules (CCPP-007, FR-261). */
#include <stdio.h>
#include <string.h>

#pragma warning(disable: 4996)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-parameter"

static int copy_name(char *dst, const char *src, size_t n) {
  if (n == 0) goto fail;
  strcpy(dst, src);
  strcat(dst, "!");
  sprintf(dst, "%s", src);
  return 0;
fail:
  return -1;
}

static void read_line(char *buf, va_list ap) {
  gets(buf);
  vsprintf(buf, "%d", ap);
  int n = (int)strlen(buf); /* a C cast is fine in C */
  (void)n;
}

static void safe(char *dst, const char *src, size_t n) {
  strncpy(dst, src, n);  /* bounded: not flagged */
  snprintf(dst, n, "%s", src);
  my_strcpy(dst, src);   /* another function */
  const char *s = "strcpy(dst, src) and goto in a string";
  /* strcpy(dst, src) and goto in a comment */
  (void)s;
}

int legacy(int x) { // NOLINT(readability-*)
  return x;
}

int legacy_next(int x) {
  // NOLINTNEXTLINE(bugprone-*)
  return x;
}
#pragma GCC diagnostic pop
