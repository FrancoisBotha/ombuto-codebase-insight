#pragma once
// using namespace std;
inline int f() {
  using namespace std::literals;
  return 1;
}
struct S {
  void g() { using namespace std; }
};
using std::string;
