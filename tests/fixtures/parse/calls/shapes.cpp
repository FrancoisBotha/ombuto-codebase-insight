// Out-of-line members of the C++ call fixture (CCPP-005): implicit receivers
// and this-> calls, a call to a base method, an overload set (log) and a
// static method.
#include "shapes.h"

namespace geo {

Circle::Circle(double r) : r_(r) {}

double Circle::area() const {
    return 3.14 * r_ * r_ * scale();
}

double Circle::grow(double by) {
    log(1);
    this->log("grow");
    r_ += by;
    return this->area();
}

void Circle::log(int n) {
    (void)n;
}

void Circle::log(const char *s) {
    (void)s;
}

Circle Circle::unit_circle() {
    return Circle{1.0};
}

double unit() {
    return Circle::unit_circle().area();
}

}  // namespace geo
