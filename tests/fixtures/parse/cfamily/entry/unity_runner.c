/* Unity and CMocka runners (CCPP-008). */
#include "unity.h"
#include "calc.h"

void setUp(void) {}
void tearDown(void) {}

void test_add(void) { TEST_ASSERT_EQUAL(3, add(1, 2)); }
void test_sub(void) { TEST_ASSERT_EQUAL(1, sub(2, 1)); }
static void not_registered(void) {}

int main(void) {
  UNITY_BEGIN();
  RUN_TEST(test_add);
  RUN_TEST(test_sub);
  /* RUN_TEST(test_commented); */
  RUN_TEST(test_elsewhere);
  return UNITY_END();
}
