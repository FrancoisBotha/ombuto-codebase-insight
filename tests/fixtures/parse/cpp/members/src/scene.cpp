// scene.cpp: out-of-line members of the C++ fixture classes (CCPP-006).
#include "scene.hpp"

namespace geo {

Shape::Shape(Point origin) : origin_(origin) {}

Point Shape::origin() const { return origin_; }

void Scene::add(std::unique_ptr<Shape> s) { shapes_.push_back(std::move(s)); }

const Circle *Scene::largest() const { return focus_; }

}  // namespace geo
