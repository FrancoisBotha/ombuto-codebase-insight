// shape.hpp: inheritance and composition fixture for C++ (CCPP-006).
#pragma once
#include <string>

namespace geo {

struct Point {
  double x = 0;
  double y = 0;
};

struct Tracked {
  int id = 0;
};

class Named {
 public:
  virtual ~Named() = default;
  virtual std::string name() const = 0;
};

class Shape : public Named {
 public:
  explicit Shape(Point origin);
  Point origin() const;
  virtual double area() const = 0;

 protected:
  Point origin_;
};

}  // namespace geo
