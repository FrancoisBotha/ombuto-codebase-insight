// C / C++ test mapping (CCPP-008, epic 53 FR-261; src/worker/transform/testMapping.js):
// which C / C++ files are tests, how they map to sources (by name, by the
// headers they include, and through header pairing, CCPP-004), and the test
// definitions read from a test file's text (GoogleTest, Catch2, doctest,
// Boost.Test macros; Unity / CMocka runner registrations).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cFamilyTestDefinitions, mapTestsToSources, testReasons, testSourceLinks, testSubjectOf } from '../../../../src/worker/transform/testMapping.js';
import { isTestPath as workerIsTestPath } from '../../../../src/worker/transform/fileMetrics.js';
import { isTestPath as sharedIsTestPath } from '../../../../src/shared/files/testPaths.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cfamily/entry');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const c = (p) => ({ path: p, language: 'c' });
const cpp = (p) => ({ path: p, language: 'cpp' });

describe('C / C++ test files (isTestPath, worker and shared copies)', () => {
  const tests = [
    'src/parser_test.c',
    'src/parser_test.cpp',
    'src/parser_tests.c',
    'src/parser_tests.cpp',
    'src/test_parser.c',
    'src/test_parser.cpp',
    'src/parser_unittest.cc',
    'test/parser.c',
    'tests/unit/parser.cpp',
  ];
  const notTests = ['src/parser.c', 'src/latest.cpp', 'src/contest.c', 'src/unittest_helpers.cc', 'src/testing_utils.h'];
  for (const isTestPath of [workerIsTestPath, sharedIsTestPath]) {
    it('treats *_test, *_tests, test_*, *_unittest.cc and test/ or tests/ files as tests', () => {
      for (const p of tests) expect(isTestPath(p), p).toBe(true);
    });
    it('does not treat ordinary sources as tests', () => {
      for (const p of notTests) expect(isTestPath(p), p).toBe(false);
    });
  }
});

describe('testSubjectOf · C / C++ stems', () => {
  it('strips _test, _tests, test_ and _unittest', () => {
    expect(testSubjectOf('src/parser_test.c').stem).toBe('parser');
    expect(testSubjectOf('src/parser_tests.cpp').stem).toBe('parser');
    expect(testSubjectOf('src/test_parser.c').stem).toBe('parser');
    expect(testSubjectOf('src/parser_unittest.cc').stem).toBe('parser');
    expect(testSubjectOf('tests/parser.cpp').stem).toBe('parser');
  });
});

describe('testSourceLinks · C / C++', () => {
  it('maps a test to the source of the same name (byName)', () => {
    const links = testSourceLinks({ files: [c('src/parser.c'), c('src/other.c'), c('tests/parser_tests.c')] });
    expect(links).toEqual([{ testPath: 'tests/parser_tests.c', sourcePath: 'src/parser.c', byName: true, byImport: false }]);
  });

  it('maps a test to the headers it includes (byImport) and, by header pairing, to their implementation', () => {
    const files = [cpp('include/calc/calc.h'), cpp('src/calc.cpp'), cpp('src/unrelated.cpp'), cpp('tests/arith_test.cpp')];
    const importEdges = [{ fromPath: 'tests/arith_test.cpp', toPath: 'include/calc/calc.h' }];
    const links = testSourceLinks({ files, importEdges });
    expect(links).toEqual([
      { testPath: 'tests/arith_test.cpp', sourcePath: 'include/calc/calc.h', byName: false, byImport: true },
      { testPath: 'tests/arith_test.cpp', sourcePath: 'src/calc.cpp', byName: false, byImport: true },
    ]);
  });

  it('pairs a source mapped by name with its header too', () => {
    const files = [c('lib/src/queue.c'), c('lib/include/queue.h'), c('lib/src/queue_test.c')];
    // Folder overlap picks lib/src/queue.c by name; the pairing adds lib/include/queue.h.
    const links = testSourceLinks({ files });
    expect(links).toEqual([
      { testPath: 'lib/src/queue_test.c', sourcePath: 'lib/include/queue.h', byName: true, byImport: false },
      { testPath: 'lib/src/queue_test.c', sourcePath: 'lib/src/queue.c', byName: true, byImport: false },
    ]);
  });

  it('gives has_test 1 to the header and implementation a test reaches, 0 to the rest', () => {
    const files = [c('src/a.h'), c('src/a.c'), c('src/b.c'), c('tests/test_main.c')];
    const importEdges = [{ fromPath: 'tests/test_main.c', toPath: 'src/a.h' }];
    const has = mapTestsToSources({ files, importEdges });
    expect(Object.fromEntries(has)).toEqual({ 'src/a.h': 1, 'src/a.c': 1, 'src/b.c': 0, 'tests/test_main.c': null });
    expect(testReasons({ files, importEdges }).get('src/a.c')).toEqual(['import']);
  });

  it('does not pair across languages outside the C family', () => {
    const files = [c('src/a.h'), { path: 'src/a.py', language: 'python' }, c('tests/test_main.c')];
    const links = testSourceLinks({ files, importEdges: [{ fromPath: 'tests/test_main.c', toPath: 'src/a.h' }] });
    expect(links.map((l) => l.sourcePath)).toEqual(['src/a.h']);
  });
});

describe('cFamilyTestDefinitions · golden fixtures', () => {
  it('finds GoogleTest, Catch2, doctest and Boost.Test macro definitions (not comments, #defines or declarations)', () => {
    expect(cFamilyTestDefinitions(read('gtest_test.cpp'))).toEqual([
      { line: 13, label: 'TEST(CalcTest, Adds)', macro: 'TEST' },
      { line: 17, label: 'TEST_F(CalcFixture, UsesHelper)', macro: 'TEST_F' },
      { line: 19, label: 'TEST_P(CalcParam, Multiplies)', macro: 'TEST_P' },
      { line: 24, label: 'TYPED_TEST(CalcTyped, Zero)', macro: 'TYPED_TEST' },
      { line: 26, label: 'TEST_CASE("vectors can be sized", "[vector]")', macro: 'TEST_CASE' },
      { line: 28, label: 'SCENARIO("adding grows the total")', macro: 'SCENARIO' },
      { line: 30, label: 'BOOST_AUTO_TEST_CASE(boost_adds)', macro: 'BOOST_AUTO_TEST_CASE' },
    ]);
  });

  it('finds the functions a Unity runner registers with RUN_TEST (not commented ones)', () => {
    expect(cFamilyTestDefinitions(read('unity_runner.c'))).toEqual([
      { line: 14, label: 'test_add', function: 'test_add' },
      { line: 15, label: 'test_sub', function: 'test_sub' },
      { line: 17, label: 'test_elsewhere', function: 'test_elsewhere' },
    ]);
  });

  it('finds the functions a CMocka group registers', () => {
    expect(cFamilyTestDefinitions(read('cmocka_test.c'))).toEqual([
      { line: 8, label: 'test_parse', function: 'test_parse' },
      { line: 9, label: 'test_format', function: 'test_format' },
    ]);
  });

  it('gives nothing for non-text', () => {
    expect(cFamilyTestDefinitions(null)).toEqual([]);
  });
});
