// Include resolution for C and C++ (CCPP-004, FR-259). Fixture repos are held
// in memory (path → content) and run through the language-neutral core with
// the registered resolvers. Quoted includes resolve relative to the including
// file, then against the include roots; angle includes resolve against the
// include roots only. Include roots come from CMake, then compile_commands.json,
// then include/, src/ and the repo root. Header ↔ implementation pairs are
// computed for test mapping and dead code but are never import edges.
import { describe, it, expect } from 'vitest';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';
import {
  cFamilyResolver,
  cmakeIncludeDirs,
  compileCommandsIncludeDirs,
  includeRoots,
  pairHeadersWithSources,
} from '../../../../src/worker/transform/imports/cFamily.js';

const LANGUAGE = { c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp' };

/** `files` maps path → content; `imports` lists [fromPath, specifier, kind]. */
function resolve(files, imports) {
  return resolveImportEdges({
    paths: Object.keys(files),
    imports: imports.map(([path, specifier, kind]) => ({
      path,
      language: LANGUAGE[path.split('.').pop()] ?? null,
      specifier,
      kind,
      importedNames: null,
    })),
    readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  });
}

const edgesOf = (result) => result.edges.map((e) => [e.fromPath, e.toPath, e.importCount]);
const repoOf = (files) => ({
  paths: new Set(Object.keys(files)),
  readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
});

describe('resolver registry', () => {
  it('registers one shared resolver for c and cpp', () => {
    expect(IMPORT_RESOLVERS.c).toBe(cFamilyResolver);
    expect(IMPORT_RESOLVERS.cpp).toBe(cFamilyResolver);
  });
});

describe('quoted and angle includes', () => {
  const files = {
    'CMakeLists.txt': 'project(shop C)\ninclude_directories(lib/public)\n',
    'lib/public/shop/cart.h': '',
    'lib/public/shop/pricing.h': '',
    'lib/core/cart.c': '',
    'lib/core/cart.h': '', // shadows the public cart.h for a quoted include from lib/core
    'lib/core/util.h': '',
    'include/config.h': '',
    'src/version.h': '',
    'top.h': '',
  };

  it('a quoted include resolves relative to the including file first', () => {
    const r = resolve(files, [['lib/core/cart.c', 'cart.h', 'include']]);
    expect(edgesOf(r)).toEqual([['lib/core/cart.c', 'lib/core/cart.h', 1]]);
  });

  it('a quoted include falls back to the include roots, in order', () => {
    const r = resolve(files, [
      ['lib/core/cart.c', 'shop/pricing.h', 'include'], // CMake root lib/public
      ['lib/core/cart.c', 'config.h', 'include'], // include/
      ['lib/core/cart.c', 'version.h', 'include'], // src/
      ['lib/core/cart.c', 'top.h', 'include'], // repo root
      ['lib/core/cart.c', '../../lib/core/util.h', 'include'], // relative with ..
    ]);
    expect(edgesOf(r)).toEqual([
      ['lib/core/cart.c', 'include/config.h', 1],
      ['lib/core/cart.c', 'lib/core/util.h', 1],
      ['lib/core/cart.c', 'lib/public/shop/pricing.h', 1],
      ['lib/core/cart.c', 'src/version.h', 1],
      ['lib/core/cart.c', 'top.h', 1],
    ]);
    expect(r.stats).toEqual({ resolved: 5, unresolved: 0 });
  });

  it('an angle include resolves against the include roots only, never relative to the file', () => {
    const r = resolve(files, [
      ['lib/core/cart.c', 'shop/cart.h', 'include_system'],
      ['lib/core/cart.c', 'util.h', 'include_system'], // only next to the file: not found
    ]);
    expect(edgesOf(r)).toEqual([['lib/core/cart.c', 'lib/public/shop/cart.h', 1]]);
    expect(r.stats).toEqual({ resolved: 1, unresolved: 0 }); // util.h is external
  });

  it('an unresolved quoted include counts as unresolved; an unresolved angle include is external; neither has an edge', () => {
    const r = resolve(files, [
      ['lib/core/cart.c', 'missing.h', 'include'],
      ['lib/core/cart.c', 'stdio.h', 'include_system'],
      ['lib/core/cart.c', 'boost/optional.hpp', 'include_system'],
    ]);
    expect(edgesOf(r)).toEqual([]);
    expect(r.stats).toEqual({ resolved: 0, unresolved: 1 });
  });

  it('cpp files resolve the same way', () => {
    const cppFiles = { 'include/geo/point.hpp': '', 'src/geo/point.cpp': '', 'src/geo/detail.hpp': '' };
    const r = resolve(cppFiles, [
      ['src/geo/point.cpp', 'geo/point.hpp', 'include'],
      ['src/geo/point.cpp', 'detail.hpp', 'include'],
      ['src/geo/point.cpp', 'vector', 'include_system'],
    ]);
    expect(edgesOf(r)).toEqual([
      ['src/geo/point.cpp', 'include/geo/point.hpp', 1],
      ['src/geo/point.cpp', 'src/geo/detail.hpp', 1],
    ]);
  });
});

describe('CMake include directories', () => {
  it('reads literal include_directories and target_include_directories paths, relative to the file', () => {
    const text = [
      '# include_directories(commented/out)',
      'include_directories(BEFORE SYSTEM "third_party/inc" common)',
      'target_include_directories(core',
      '  PUBLIC',
      '    ${CMAKE_CURRENT_SOURCE_DIR}/public',
      '    $<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/generated>',
      '    $<INSTALL_INTERFACE:include>',
      '  PRIVATE ${CMAKE_BINARY_DIR}/gen ${OTHER}/x /usr/include',
      '  INTERFACE ../shared)',
      'TARGET_INCLUDE_DIRECTORIES(core PRIVATE detail)',
    ].join('\n');
    expect(cmakeIncludeDirs(text, 'lib/CMakeLists.txt')).toEqual([
      'lib/third_party/inc',
      'lib/common',
      'lib/public',
      'generated',
      'shared',
      'lib/detail',
    ]);
  });

  it('expands ${PROJECT_SOURCE_DIR} to the repo root and ${CMAKE_CURRENT_SOURCE_DIR} to the file folder in .cmake files too', () => {
    expect(cmakeIncludeDirs('include_directories(${PROJECT_SOURCE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/x)', 'cmake/deps.cmake')).toEqual([
      '',
      'cmake/x',
    ]);
  });
});

describe('compile_commands.json -I flags', () => {
  const paths = new Set(['src/main.c', 'third/inc/t.h', 'build/compile_commands.json']);

  it('maps absolute and relative -I flags onto repo folders', () => {
    const text = JSON.stringify([
      {
        directory: '/home/dev/shop/build',
        command: 'cc -I/home/dev/shop/third/inc -I ../src -isystem /usr/include -I/opt/elsewhere -o x.o -c /home/dev/shop/src/main.c',
        file: '/home/dev/shop/src/main.c',
      },
      {
        directory: 'C:\\dev\\shop\\build',
        arguments: ['cl', '-IC:\\dev\\shop\\third\\inc', '-I', 'gen', '-c', '..\\src\\main.c'],
        file: '..\\src\\main.c',
      },
    ]);
    expect(compileCommandsIncludeDirs(text, 'build/compile_commands.json', paths)).toEqual(['third/inc', 'src', 'build/gen']);
  });

  it('returns nothing for unreadable JSON', () => {
    expect(compileCommandsIncludeDirs('{not json', 'compile_commands.json', paths)).toEqual([]);
  });
});

describe('include root order', () => {
  it('CMake roots, then compile_commands.json roots, then include/, src/ and the repo root, deduplicated', () => {
    const files = {
      'CMakeLists.txt': 'include_directories(api)\nadd_subdirectory(lib)\n',
      'lib/CMakeLists.txt': 'target_include_directories(lib PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/inc)\n',
      'cmake/extra.cmake': 'include_directories(${PROJECT_SOURCE_DIR}/vendor)\n',
      'compile_commands.json': JSON.stringify([{ directory: '/w/build', command: 'cc -I/w/gen -I/w/api -c /w/src/a.c', file: '/w/src/a.c' }]),
      'src/a.c': '',
      'api/a.h': '',
    };
    // CMake files are read root first, then by path: CMakeLists.txt, cmake/extra.cmake, lib/CMakeLists.txt.
    expect(includeRoots(repoOf(files))).toEqual(['api', 'vendor', 'lib/inc', 'gen', 'include', 'src', '']);
  });

  it('ignores CMake files outside the tree (only committed files count)', () => {
    expect(includeRoots(repoOf({ 'a.c': '' }))).toEqual(['include', 'src', '']);
  });
});

describe('header ↔ implementation pairing', () => {
  it('pairs same-stem headers and sources in the same folder or sibling include/src folders', () => {
    const paths = [
      'lib/cart.h',
      'lib/cart.c',
      'include/shop/pricing.hpp',
      'src/pricing.cpp',
      'include/geo.h',
      'src/geo.cc',
      'mod/include/a.h',
      'mod/src/a.c',
      'lonely.h',
      'other/lonely.c', // not a sibling folder: not paired
      'x/dup.h',
      'x/dup.c',
      'x/dup.cpp',
    ];
    expect(pairHeadersWithSources(paths)).toEqual([
      { header: 'include/geo.h', source: 'src/geo.cc' },
      { header: 'include/shop/pricing.hpp', source: 'src/pricing.cpp' },
      { header: 'lib/cart.h', source: 'lib/cart.c' },
      { header: 'mod/include/a.h', source: 'mod/src/a.c' },
      { header: 'x/dup.h', source: 'x/dup.c' },
    ]);
  });

  it('the resolver context holds the pairs, and a pair is not an import edge', () => {
    const files = { 'lib/cart.h': '', 'lib/cart.c': '' };
    const ctx = cFamilyResolver.createContext(repoOf(files));
    expect(ctx.headerPairs).toEqual([{ header: 'lib/cart.h', source: 'lib/cart.c' }]);
    expect(edgesOf(resolve(files, []))).toEqual([]);
  });
});
