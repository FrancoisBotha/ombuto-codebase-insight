// Golden fixture for the C++ smell rules (CCPP-007, FR-261).
#include <cstring>
#include <string>
#include "api.hpp"

using namespace std;  // a source file, not a header: not flagged

#pragma clang diagnostic ignored "-Wdeprecated"

namespace shop {

int convert(double d, const void *p, long n) {
  int a = (int)d;
  char *c = (char *)p;
  const Widget &w = (const Widget &)*static_cast<const Widget *>(p);
  unsigned long u = (unsigned long)n;
  std::size_t z = (std::size_t)n;
  int ok = static_cast<int>(d);         // a C++ cast: fine
  int sz = sizeof(int) * 4;             // sizeof: not a cast
  (void)a;                              // discarding a value: not flagged
  int r = compute(n) * 2;               // a call: not a cast
  auto f = [](int) { return 1; };       // a lambda parameter list
  return a + ok + sz + r + (int)w.size() + f(0) + (int)u + (int)z + c[0];
}

void risky() {
  try {
    run();
  } catch (...) {
  }
  try {
    run();
  } catch (...) {
    // ignored on purpose: the cache is best effort
  }
  try {
    run();
  } catch (const std::exception &e) {
  }
  try {
    run();
  } catch (...) { log_failure(); }
  char buf[8];
  std::strcpy(buf, "x");
  label:
  goto label;
}

}  // namespace shop
