// Golden fixture: `using namespace` at file scope in a header (CCPP-007).
#pragma once
#include <string>

using namespace std;

namespace shop {
using namespace std::chrono;  // still leaks into every includer

inline int scoped() {
  using namespace std::literals;  // function scope: fine
  return 1;
}

class Widget {
 public:
  int size() const { return (int)name_.size(); }

 private:
  string name_;
};

}  // namespace shop
