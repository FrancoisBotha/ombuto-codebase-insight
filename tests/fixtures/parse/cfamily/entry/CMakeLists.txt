cmake_minimum_required(VERSION 3.16)
project(calc C CXX)

# add_executable(commented main.c)
add_library(calc STATIC src/calc.c src/calc.h)

add_executable(calc_cli WIN32
  src/main.c
  src/cli.c
  include/cli.h
  ${CMAKE_CURRENT_SOURCE_DIR}/src/args.c
  ${PROJECT_SOURCE_DIR}/shared/log.c
  ${GENERATED_SOURCES}
  $<$<PLATFORM_ID:Windows>:src/win.c>
  "src/quoted file.c")

add_executable(calc::alias ALIAS calc_cli)
add_executable(imported_tool IMPORTED)

add_executable(calc_tests tests/calc_test.cpp)
add_test(NAME calc_tests COMMAND calc_tests --gtest_brief=1)
add_test(legacy_test calc_tests)
add_test(NAME script_test COMMAND ${CMAKE_COMMAND} -P check.cmake)
add_test(NAME generator_test COMMAND $<TARGET_FILE:calc_tests>)
