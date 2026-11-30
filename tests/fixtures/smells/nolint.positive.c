int f(int x) { return x; }  // NOLINT
// NOLINTNEXTLINE(bugprone-*)
int g(int x) { return x; }
// NOLINTBEGIN
int h(int x) { return x; }
// NOLINTEND
