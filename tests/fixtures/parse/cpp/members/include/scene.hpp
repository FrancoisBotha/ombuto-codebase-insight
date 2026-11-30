// scene.hpp: inheritance and composition fixture for C++ (CCPP-006).
#pragma once
#include <memory>
#include <vector>
#include "shape.hpp"

namespace geo {

class Inspector;

class Circle : public Shape, protected virtual Tracked {
 public:
  Circle(Point c, double r) : Shape(c), radius_(r) {}
  double area() const override { return 3.14159 * radius_ * radius_; }
  std::string name() const override { return "circle"; }
  Point center() const { return origin_; }
  friend class Inspector;

 private:
  double radius_;
};

class Scene {
 public:
  void add(std::unique_ptr<Shape> s);
  const Circle *largest() const;

 private:
  std::vector<std::unique_ptr<Shape>> shapes_;
  Circle *focus_ = nullptr;
};

class Inspector {
 public:
  int count = 0;
};

}  // namespace geo
