int f(double d, const void *p, long n) {
  int a = (int)d;
  return a + *(const int *)p + (unsigned long)n;
}
char g(void *p) { return *(char *)p; }
