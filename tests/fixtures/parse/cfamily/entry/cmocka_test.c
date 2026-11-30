#include <cmocka.h>

static void test_parse(void **state) { (void)state; }
static void test_format(void **state) { (void)state; }

int main(void) {
  const struct CMUnitTest tests[] = {
    cmocka_unit_test(test_parse),
    cmocka_unit_test_setup_teardown(test_format, NULL, NULL),
  };
  return cmocka_run_group_tests(tests, NULL, NULL);
}
