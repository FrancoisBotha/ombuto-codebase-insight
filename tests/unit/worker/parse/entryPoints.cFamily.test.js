// C / C++ entry points (CCPP-008, epic 53 FR-261, NFR golden tests on
// tests/fixtures/parse/cfamily/entry/). parseSource returns
//   c_main            a top-level main, wmain, WinMain or wWinMain definition;
// and the CMake text rule (extractCMakeEntryPoints, rows on the CMake blob,
// resolved by Transform) returns
//   cmake_executable  one row per literal C / C++ source of add_executable;
//   cmake_test        one row per add_test, handler_text the command.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { ENTRY_POINT_RULES, extractCMakeEntryPoints } from '../../../../src/worker/parse/entryPoints/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cfamily/entry');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

const parse = (language, text, paths) => {
  const r = parseSource({ language, text, paths, grammars, quality: false });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const entries = (r) => r.entryPoints.map(({ kind, rule, label, handlerText, line }) => ({ kind, rule, label, handlerText, line }));

describe('registration', () => {
  it('index.js registers the c_main rule for C and C++', () => {
    expect(typeof ENTRY_POINT_RULES.c).toBe('function');
    expect(ENTRY_POINT_RULES.cpp).toBe(ENTRY_POINT_RULES.c);
  });
});

describe('c_main · golden fixtures', () => {
  it('finds main, wmain, WinMain and wWinMain definitions (not the prototype)', () => {
    const r = parse('c', read('winmain.c'), ['src/winmain.c']);
    expect(entries(r)).toEqual([
      { kind: 'main', rule: 'c_main', label: 'WinMain', handlerText: 'WinMain', line: 6 },
      { kind: 'main', rule: 'c_main', label: 'wWinMain', handlerText: 'wWinMain', line: 7 },
      { kind: 'main', rule: 'c_main', label: 'wmain', handlerText: 'wmain', line: 8 },
      { kind: 'main', rule: 'c_main', label: 'main', handlerText: 'main', line: 10 },
    ]);
  });

  it('points the handler at the main function symbol, so its calls are call-graph edges', () => {
    const r = parse('c', read('winmain.c'), ['src/winmain.c']);
    const main = r.entryPoints.find((e) => e.label === 'main');
    expect(r.symbols[main.handlerSymbolIndex]).toMatchObject({ kind: 'function', name: 'main', startLine: 10 });
  });

  it('gives a main behind a calling-convention macro (int WINAPI WinMain) a synthetic caller that owns its calls', () => {
    const r = parse('c', read('winmain.c'), ['src/winmain.c']);
    const win = r.entryPoints.find((e) => e.label === 'WinMain');
    const sym = r.symbols[win.handlerSymbolIndex];
    expect(sym).toMatchObject({ kind: 'function', name: 'WinMain', parentIndex: null, startLine: 6, endLine: 6 });
    expect(sym.calls.map((c) => c.calleeName ?? c.name)).toContain('run');
  });

  it('finds a C++ main in a test file', () => {
    const r = parse('cpp', read('gtest_test.cpp'), ['tests/gtest_test.cpp']);
    expect(entries(r)).toEqual([{ kind: 'main', rule: 'c_main', label: 'main', handlerText: 'main', line: 34 }]);
  });

  it('ignores a main inside a namespace or a class', () => {
    const r = parse('cpp', read('namespaced_main.cpp'), ['src/namespaced_main.cpp']);
    expect(entries(r)).toEqual([]);
  });
});

describe('CMake · golden fixture CMakeLists.txt', () => {
  const rows = () => extractCMakeEntryPoints({ text: read('CMakeLists.txt'), paths: ['CMakeLists.txt'] });

  it('links add_executable targets to the C / C++ sources listed literally', () => {
    const exe = rows().filter((e) => e.rule === 'cmake_executable');
    expect(exe).toEqual([
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_cli)', handlerSymbolIndex: null, handlerText: 'src/main.c', line: 7 },
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_cli)', handlerSymbolIndex: null, handlerText: 'src/cli.c', line: 7 },
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_cli)', handlerSymbolIndex: null, handlerText: 'src/args.c', line: 7 },
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_cli)', handlerSymbolIndex: null, handlerText: '/shared/log.c', line: 7 },
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_cli)', handlerSymbolIndex: null, handlerText: 'src/quoted file.c', line: 7 },
      { kind: 'main', rule: 'cmake_executable', label: 'add_executable(calc_tests)', handlerSymbolIndex: null, handlerText: 'tests/calc_test.cpp', line: 20 },
    ]);
  });

  it('skips headers, variables, generator expressions, comments, ALIAS and IMPORTED targets', () => {
    const texts = rows()
      .filter((e) => e.rule === 'cmake_executable')
      .map((e) => e.handlerText);
    expect(texts).not.toContain('include/cli.h');
    expect(texts.some((t) => t.includes('$'))).toBe(false);
    expect(texts).not.toContain('main.c');
    expect(rows().some((e) => /alias|imported/.test(e.label))).toBe(false);
  });

  it('records each add_test with its command (TARGET_FILE unwrapped; NAME and legacy forms)', () => {
    const tests = rows().filter((e) => e.rule === 'cmake_test');
    expect(tests).toEqual([
      { kind: 'test', rule: 'cmake_test', label: 'add_test(calc_tests)', handlerSymbolIndex: null, handlerText: 'calc_tests', line: 21 },
      { kind: 'test', rule: 'cmake_test', label: 'add_test(legacy_test)', handlerSymbolIndex: null, handlerText: 'calc_tests', line: 22 },
      { kind: 'test', rule: 'cmake_test', label: 'add_test(script_test)', handlerSymbolIndex: null, handlerText: '${CMAKE_COMMAND}', line: 23 },
      { kind: 'test', rule: 'cmake_test', label: 'add_test(generator_test)', handlerSymbolIndex: null, handlerText: 'calc_tests', line: 24 },
    ]);
  });

  it('reads *.cmake files, and nothing from other files or non-text', () => {
    const text = 'add_executable(tool tool.cpp)\n';
    expect(extractCMakeEntryPoints({ text, paths: ['cmake/tools.cmake'] })).toHaveLength(1);
    expect(extractCMakeEntryPoints({ text, paths: ['notes.txt'] })).toEqual([]);
    expect(extractCMakeEntryPoints({ text: null, paths: ['CMakeLists.txt'] })).toEqual([]);
  });

  it('is case-insensitive on the command name and keeps ${CMAKE_CURRENT_LIST_DIR} relative', () => {
    const text = 'ADD_EXECUTABLE(tool ${CMAKE_CURRENT_LIST_DIR}/tool.cc ./other.cxx)\n';
    expect(extractCMakeEntryPoints({ text, paths: ['tools/CMakeLists.txt'] }).map((e) => e.handlerText)).toEqual(['tool.cc', 'other.cxx']);
  });
});
