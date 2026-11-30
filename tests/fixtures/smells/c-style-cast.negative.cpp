int f(double d, int n) {
  int a = static_cast<int>(d);
  (void)n;
  int s = sizeof(int) * 2;
  int r = compute(n) * 2;
  auto l = [](int) { return 1; };
  // (int)d in a comment
  return a + s + r + l(0);
}
bool operator==(const W &) const;
void h(int);
