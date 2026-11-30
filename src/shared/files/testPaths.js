// Test-file detection from path conventions (FR-012). Shared, because the
// duplication eligibility policy (src/shared/duplication/eligibility.js) runs
// in main as well as in the worker, and leaves test files out. Only names are
// consulted, never content. The mapping of tests to source files is documented
// in src/worker/transform/testMapping.js.

/** Path segments with forward slashes, without empty and "." segments. */
export function pathSegments(filePath) {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

/** Folder names (any depth, case-insensitive) that hold tests. */
export const TEST_DIRS = Object.freeze([
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'testing',
  'e2e',
  'cypress',
  'integration-tests',
  'unit-tests',
]);

/**
 * Base-name patterns of test files. The JVM/.NET ones are case-sensitive on
 * the capital T (FooTest.java, FooTests.cs, TestFoo.java), so names that merely
 * end in "test" (Latest.java, Contest.cs) are not tests. The mapping of tests
 * to source files is documented in src/worker/transform/testMapping.js.
 */
const TEST_NAME_PATTERNS = Object.freeze([
  /\.(test|spec|cy)\.[^.]+$/i, // foo.test.js, foo.spec.ts, login.cy.ts
  /_(test|spec)\.[^.]+$/i, // foo_test.go, foo_test.py, foo_spec.rb
  /^test_[^.]+\.(py|rb|c|cc|cpp|cxx|c\+\+)$/i, // test_foo.py, test_foo.rb (Minitest), test_foo.c / .cpp (CCPP-008)
  /_tests\.(c|cc|cpp|cxx|c\+\+)$/i, // foo_tests.c, foo_tests.cpp (CCPP-008; foo_test.c matches _(test|spec) above)
  /_unittest\.(cc|cpp|cxx)$/i, // foo_unittest.cc (Chromium / GoogleTest style, CCPP-008)
  /^conftest\.py$/i,
  /Tests?\.(java|cs|kt|scala|groovy)$/, // FooTest.java, FooTests.cs
  /^Test[A-Z][^.]*\.(java|kt|scala|groovy)$/, // TestFoo.java (JUnit 3 style)
]);

/** Folder patterns: .NET test projects (Foo.Tests/, Foo.Test/). */
const TEST_DIR_PATTERNS = Object.freeze([/\.tests?$/i]);

/**
 * True when the path follows a test-file convention: a test folder in the path
 * or a test-style file name. Only names are consulted, never content.
 *
 * @param {string} filePath  repo-relative path, forward or back slashes
 * @returns {boolean}
 */
export function isTestPath(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return false;
  const segments = pathSegments(filePath);
  if (segments.length === 0) return false;
  const base = segments.at(-1);
  const dirs = segments.slice(0, -1);
  if (dirs.some((d) => TEST_DIRS.includes(d.toLowerCase()) || TEST_DIR_PATTERNS.some((re) => re.test(d)))) return true;
  return TEST_NAME_PATTERNS.some((re) => re.test(base));
}
