// Classes of the C++ call fixture (CCPP-005). Shape::area is pure virtual (no
// definition, so no symbol): a call to it through a Shape never resolves to
// Circle::area (virtual dispatch beyond the static type).
#pragma once

namespace geo {

class Shape {
public:
    virtual ~Shape() {}
    virtual double area() const = 0;
    double describe() const { return area() + scale(); }
    double scale() const { return 1.0; }
};

class Circle : public Shape {
public:
    explicit Circle(double r);
    double area() const override;
    double grow(double by);
    void log(int n);
    void log(const char *s);
    static Circle unit_circle();

private:
    double r_;
};

double unit();

}  // namespace geo
