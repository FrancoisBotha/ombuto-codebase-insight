// GoogleTest, Catch2, doctest and Boost.Test definitions (CCPP-008).
#include "calc.h"
#include <gtest/gtest.h>

namespace {
int helper() { return 1; }
}  // namespace

// TEST(Commented, Out) { }
/* TEST(Block, Comment) { } */
#define MY_TEST(name) TEST(Macro, name)

TEST(CalcTest, Adds) {
  EXPECT_EQ(add(1, 2), 3);
}

TEST_F(CalcFixture, UsesHelper) { EXPECT_EQ(helper(), 1); }

TEST_P(CalcParam,
       Multiplies) {
  EXPECT_EQ(mul(2, 3), 6);
}

TYPED_TEST(CalcTyped, Zero) { }

TEST_CASE("vectors can be sized", "[vector]") { }

SCENARIO("adding grows the total") { }

BOOST_AUTO_TEST_CASE(boost_adds) { }

TEST(CalcTest, Declared);

int main(int argc, char** argv) {
  ::testing::InitGoogleTest(&argc, argv);
  return RUN_ALL_TESTS();
}
