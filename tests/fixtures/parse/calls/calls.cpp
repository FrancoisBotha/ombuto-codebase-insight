// Call sites for C++ (CCPP-005): free, qualified, member (. and ->) and
// constructor calls (new Foo(...), Foo x(...), Foo{...}), a call through a
// reference to the base class, a macro and a library call.
#include "shapes.h"
#include <vector>

#define AREA_OF(s) ((s).area())

namespace app {

static double total(geo::Shape &s) {
    return s.area();
}

double make() {
    geo::Circle c(2.0);
    geo::Circle *p = new geo::Circle(1.0);
    auto q = geo::Circle{3.0};
    double u = geo::unit();
    p->grow(1.0);
    double t = total(c);
    std::vector<int> v;
    v.push_back(1);
    return u + t + AREA_OF(c) + c.area() + q.scale();
}

}  // namespace app

int main() {
    return static_cast<int>(app::make());
}
