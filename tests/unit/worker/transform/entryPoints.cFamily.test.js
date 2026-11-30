// C / C++ entry points in metric_entry_point (CCPP-008, epic 53 FR-261;
// src/worker/transform/entryPoints.js): c_main rows, CMake add_executable
// targets resolved to their listed sources (cmake_executable), CMake add_test
// (cmake_test), and test functions: GoogleTest / Catch2 / doctest / Boost.Test
// macros and Unity / CMocka functions registered in a runner.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeEntryPoints } from '../../../../src/worker/transform/entryPoints.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cfamily/entry');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const file = (p, blobSha, extra = {}) => ({ path: p, blobSha, language: 'c', isTest: false, isGenerated: false, ...extra });
const sym = (id, blobSha, name, startLine, extra = {}) => ({ id, blobSha, kind: 'function', name, qualifiedName: name, isExported: 1, startLine, ...extra });
const raw = (blobSha, rule, kind, label, handlerText, line, handlerSymbolId = null) => ({ blobSha, kind, rule, label, handlerSymbolId, handlerText, line });
const pick = (rows) => rows.map(({ entryId, kind, rule, label, path: p, line, symbolId, source }) => ({ entryId, kind, rule, label, path: p, line, symbolId, source }));

describe('c_main', () => {
  it('turns a c_main row into a main entry point on its symbol', () => {
    const out = computeEntryPoints({
      files: [file('src/app.c', 'bApp')],
      symbols: [sym(1, 'bApp', 'main', 4)],
      mains: [raw('bApp', 'c_main', 'main', 'main', 'main', 4, 1)],
    });
    expect(pick(out.entries)).toEqual([
      { entryId: 'main:src/app.c#main', kind: 'main', rule: 'c_main', label: 'main', path: 'src/app.c', line: 4, symbolId: 1, source: 'raw_entry_point' },
    ]);
  });
});

describe('cmake_executable and cmake_test', () => {
  const files = [
    file('CMakeLists.txt', 'bCMake', { language: null }),
    file('src/main.c', 'bMain'),
    file('src/cli.c', 'bCli'),
    file('shared/log.c', 'bLog'),
    file('tools/gen.c', 'bGen'),
    file('tools/CMakeLists.txt', 'bToolsCMake', { language: null }),
  ];
  const symbols = [sym(1, 'bMain', 'main', 3), sym(2, 'bCli', 'parse', 1), sym(3, 'bLog', 'log_line', 1)];
  const mains = [
    raw('bMain', 'c_main', 'main', 'main', 'main', 3, 1),
    raw('bCMake', 'cmake_executable', 'main', 'add_executable(calc_cli)', 'src/main.c', 7),
    raw('bCMake', 'cmake_executable', 'main', 'add_executable(calc_cli)', 'src/cli.c', 7),
    raw('bCMake', 'cmake_executable', 'main', 'add_executable(calc_cli)', '/shared/log.c', 7),
    raw('bCMake', 'cmake_executable', 'main', 'add_executable(calc_cli)', 'src/missing.c', 7),
    raw('bToolsCMake', 'cmake_executable', 'main', 'add_executable(gen)', 'gen.c', 2),
    raw('bCMake', 'cmake_test', 'test', 'add_test(cli_runs)', 'calc_cli', 12),
    raw('bCMake', 'cmake_test', 'test', 'add_test(gen_runs)', 'gen', 13),
    raw('bCMake', 'cmake_test', 'test', 'add_test(script)', '${CMAKE_COMMAND}', 14),
  ];
  const run = () => computeEntryPoints({ files, symbols, mains });

  it('makes a target with a main one entry point on that main, replacing its c_main row', () => {
    const rows = run().entries.filter((e) => e.kind === 'main');
    const cli = rows.filter((e) => e.label === 'add_executable(calc_cli)');
    expect(pick(cli)).toEqual([
      {
        entryId: 'main:src/main.c#main add_executable(calc_cli)',
        kind: 'main',
        rule: 'cmake_executable',
        label: 'add_executable(calc_cli)',
        path: 'src/main.c',
        line: 3,
        symbolId: 1,
        source: 'raw_entry_point',
      },
    ]);
    expect(rows.some((e) => e.rule === 'c_main')).toBe(false);
  });

  it('makes each listed source of a target with no main an entry point (top-level, relative to the CMake folder)', () => {
    const gen = run().entries.filter((e) => e.label === 'add_executable(gen)');
    expect(pick(gen)).toEqual([
      { entryId: 'main:tools/gen.c#<module> add_executable(gen)', kind: 'main', rule: 'cmake_executable', label: 'add_executable(gen)', path: 'tools/gen.c', line: 1, symbolId: null, source: 'raw_entry_point' },
    ]);
  });

  it('counts listed sources the commit lacks as unresolved', () => {
    expect(run().stats.unresolvedPackageEntries).toBe(1);
  });

  it('resolves add_test to the target it runs, or keeps it on the CMake file', () => {
    const tests = run().entries.filter((e) => e.rule === 'cmake_test');
    expect(pick(tests)).toEqual([
      { entryId: 'test:CMakeLists.txt:14 add_test(script)', kind: 'test', rule: 'cmake_test', label: 'add_test(script)', path: 'CMakeLists.txt', line: 14, symbolId: null, source: 'test' },
      { entryId: 'test:src/main.c#main add_test(cli_runs)', kind: 'test', rule: 'cmake_test', label: 'add_test(cli_runs)', path: 'src/main.c', line: 3, symbolId: 1, source: 'test' },
      { entryId: 'test:tools/gen.c#<module> add_test(gen_runs)', kind: 'test', rule: 'cmake_test', label: 'add_test(gen_runs)', path: 'tools/gen.c', line: 1, symbolId: null, source: 'test' },
    ]);
  });
});

describe('C / C++ test functions', () => {
  it('makes each GoogleTest / Catch2 / doctest / Boost.Test macro definition a test entry point', () => {
    const out = computeEntryPoints({
      files: [file('tests/gtest_test.cpp', 'bT', { language: 'cpp', isTest: true })],
      symbols: [sym(1, 'bT', 'helper', 6, { isExported: 0 }), sym(2, 'bT', 'TEST', 13), sym(3, 'bT', 'TEST_F', 17), sym(4, 'bT', 'main', 34)],
      mains: [],
      readText: (sha) => (sha === 'bT' ? read('gtest_test.cpp') : null),
    });
    const tests = out.entries.filter((e) => e.source === 'test');
    expect(tests.map((e) => [e.label, e.line, e.symbolId])).toEqual([
      ['TEST(CalcTest, Adds)', 13, 2],
      ['TEST_F(CalcFixture, UsesHelper)', 17, 3],
      ['TEST_P(CalcParam, Multiplies)', 19, null],
      ['TYPED_TEST(CalcTyped, Zero)', 24, null],
      ['TEST_CASE("vectors can be sized", "[vector]")', 26, null],
      ['SCENARIO("adding grows the total")', 28, null],
      ['BOOST_AUTO_TEST_CASE(boost_adds)', 30, null],
    ]);
    expect(tests.every((e) => e.rule === 'test_function' && e.kind === 'test')).toBe(true);
    expect(tests[0].entryId).toBe('test:tests/gtest_test.cpp#TEST(CalcTest, Adds)');
  });

  it('makes the functions a Unity runner registers test entry points (same file first, then another test file), not setUp or helpers', () => {
    const out = computeEntryPoints({
      files: [
        file('tests/unity_runner.c', 'bR', { isTest: true }),
        file('tests/test_more.c', 'bM', { isTest: true }),
      ],
      symbols: [
        sym(1, 'bR', 'setUp', 5),
        sym(2, 'bR', 'tearDown', 6),
        sym(3, 'bR', 'test_add', 8),
        sym(4, 'bR', 'test_sub', 9),
        sym(5, 'bR', 'not_registered', 10, { isExported: 0 }),
        sym(6, 'bR', 'main', 12),
        sym(7, 'bM', 'test_elsewhere', 3),
      ],
      mains: [],
      readText: (sha) => (sha === 'bR' ? read('unity_runner.c') : null),
    });
    const runner = out.entries.filter((e) => e.source === 'test' && e.path === 'tests/unity_runner.c');
    expect(runner.map((e) => [e.label, e.line, e.symbolId])).toEqual([
      ['test_add', 8, 3],
      ['test_sub', 9, 4],
    ]);
    const elsewhere = out.entries.filter((e) => e.source === 'test' && e.path === 'tests/test_more.c');
    expect(elsewhere.map((e) => [e.entryId, e.symbolId])).toEqual([['test:tests/test_more.c#test_elsewhere', 7]]);
  });

  it('falls back to uncalled functions when a C test file has no definitions', () => {
    const out = computeEntryPoints({
      files: [file('tests/test_plain.c', 'bP', { isTest: true })],
      symbols: [sym(1, 'bP', 'test_one', 2)],
      mains: [],
      readText: () => 'void test_one(void) {}\n',
    });
    expect(out.entries.map((e) => [e.rule, e.label])).toEqual([['test_function', 'test_one']]);
  });
});
