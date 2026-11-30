// C and C++ call resolution (CCPP-005, epic 53 FR-260, NFR-038): the raw_call
// rows of tests/fixtures/parse/calls/ (calls.c + calls_util.c/.h, calls.cpp +
// shapes.h/.cpp) resolved by callEdges.js.
//   C:   a function in the caller's own file first (its static helper), then
//        the single exported function of that name in the repo.
//   C++: an implicit receiver or `this` goes to the caller's class, then its
//        repo bases; a qualified name goes to that namespace or class, looked
//        up from the caller's scope outwards; a local declared with a repo
//        class type goes to that class (its static type); constructors go to
//        the class's constructor. An overload set is one edge to the name.
// Golden: calls through function pointers, virtual dispatch beyond the
// static type and macros stay unresolved, even when a decoy of the same name
// exists in the repo.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { createCallContext, resolveFileCalls } from '../../../../src/worker/transform/callEdges.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/calls');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

/**
 * Extracts every file ({ path: [language, text] }), gives the symbols ids,
 * builds `extends` edges for [subclass, superclass] qualified-name pairs and
 * resolves every file's calls with the given include resolutions.
 */
function analyse(files, { supers = [], includes = [] } = {}) {
  let nextId = 0;
  let nextCall = 0;
  const symbols = [];
  const callsByPath = new Map();
  for (const [p, [language, text]] of Object.entries(files)) {
    const r = extractSource({ language, text, grammars });
    expect(r.status, r.error).toBe('parsed');
    const ids = r.symbols.map(() => ++nextId);
    const calls = [];
    r.symbols.forEach((s, i) => {
      symbols.push({
        id: ids[i],
        path: p,
        language,
        kind: s.kind,
        name: s.name,
        qualifiedName: s.qualifiedName,
        parentId: s.parentIndex === null ? null : ids[s.parentIndex],
        startLine: s.startLine,
        endLine: s.endLine,
        isExported: s.isExported,
        visibility: s.visibility,
        typeText: s.typeText,
      });
      for (const c of s.calls) calls.push({ id: ++nextCall, callerSymbolId: ids[i], ...c });
    });
    callsByPath.set(p, calls);
  }
  const typeEdges = [];
  for (const [sub, sup] of supers) {
    for (const from of symbols.filter((s) => s.kind === 'class' && s.qualifiedName === sub)) {
      for (const to of symbols.filter((s) => s.kind === 'class' && s.qualifiedName === sup)) typeEdges.push({ fromSymbolId: from.id, toSymbolId: to.id, kind: 'extends' });
    }
  }
  const resolutions = includes.map(([fromPath, toPath, specifier]) => ({ fromPath, toPath, specifier, importedNames: null }));
  const imports = includes.map(([fromPath, , specifier]) => ({ path: fromPath, language: files[fromPath][0], specifier, kind: 'include', importedNames: null, line: 1 }));
  const blobs = new Map(Object.keys(files).map((p) => [p, `sha-${p}`]));
  const ctx = createCallContext({ symbols, imports, resolutions, typeEdges, blobs, textOf: (p) => files[p]?.[1] ?? null });
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const results = new Map([...callsByPath].map(([p, calls]) => [p, resolveFileCalls(ctx, p, calls)]));
  const edges = [...results.values()]
    .flatMap((r) => r.edges)
    .map((e) => [byId.get(e.fromSymbolId).qualifiedName, byId.get(e.toSymbolId).qualifiedName, e.toPath, e.resolution, e.callCount, byId.get(e.toSymbolId).startLine]);
  const edgesFrom = (q) => edges.filter((e) => e[0] === q).map((e) => e.slice(1, 5));
  const countOf = (q) => {
    const c = [...results.values()].flatMap((r) => r.counts).find((x) => byId.get(x.symbolId).qualifiedName === q);
    return c ? { calls: c.callCount, resolved: c.resolvedCount, unresolved: c.unresolvedCount } : null;
  };
  return { edges, edgesFrom, countOf, byId, symbols };
}

const C = 'src/calls.c';
const UTIL_C = 'src/calls_util.c';
const UTIL_H = 'src/calls_util.h';
const APP = 'src/calls.cpp';
const SHAPES = 'src/shapes.cpp';
const SHAPES_H = 'src/shapes.h';

describe('c call resolution', () => {
  let a;
  beforeAll(() => {
    a = analyse(
      { [C]: ['c', read('calls.c')], [UTIL_C]: ['c', read('calls_util.c')], [UTIL_H]: ['c', read('calls_util.h')] },
      { includes: [[C, UTIL_H, 'calls_util.h'], [UTIL_C, UTIL_H, 'calls_util.h']] },
    );
  });

  it('resolves a static function in the same file first', () => {
    expect(a.edgesFrom('twice')).toEqual([['helper', C, 'exact', 1]]);
    expect(a.edgesFrom('util_scale')).toEqual([['helper', UTIL_C, 'exact', 1]]);
  });

  it('then the unique exported function of that name in the repo (through its paired header: import)', () => {
    expect(a.edgesFrom('run')).toEqual([
      ['twice', C, 'exact', 1],
      ['util_scale', UTIL_C, 'import', 1],
    ]);
  });

  it('leaves calls through function pointers and struct fields, macro calls and library calls unresolved (golden)', () => {
    // cb is a function-pointer parameter and CLAMP a macro: the exported decoys cb() and CLAMP() in calls_util.c are never targets.
    expect(a.edges.some((e) => e[1] === 'cb' || e[1] === 'CLAMP')).toBe(false);
    expect(a.countOf('run')).toEqual({ calls: 7, resolved: 2, unresolved: 5 }); // cb, (*fp), o->write, printf, CLAMP
  });

  it('leaves a name exported by two files unresolved, and never reaches another file\'s static function', () => {
    const b = analyse({
      'a/main.c': ['c', 'int main(void) { return dup() + hidden(); }\n'],
      'a/one.c': ['c', 'int dup(void) { return 1; }\nstatic int hidden(void) { return 3; }\n'],
      'b/two.c': ['c', 'int dup(void) { return 2; }\n'],
    });
    expect(b.edgesFrom('main')).toEqual([]);
    expect(b.countOf('main')).toEqual({ calls: 2, resolved: 0, unresolved: 2 });
  });

  it('without a paired header include, the unique exported function is name_only', () => {
    const b = analyse({
      'src/main.c': ['c', 'int main(void) { return work(); }\n'],
      'lib/work.c': ['c', 'int work(void) { return 1; }\n'],
    });
    expect(b.edgesFrom('main')).toEqual([['work', 'lib/work.c', 'name_only', 1]]);
  });
});

describe('c++ call resolution', () => {
  let a;
  beforeAll(() => {
    a = analyse(
      { [APP]: ['cpp', read('calls.cpp')], [SHAPES]: ['cpp', read('shapes.cpp')], [SHAPES_H]: ['cpp', read('shapes.h')] },
      { supers: [['geo::Circle', 'geo::Shape']], includes: [[APP, SHAPES_H, 'shapes.h'], [SHAPES, SHAPES_H, 'shapes.h']] },
    );
  });

  it('resolves an implicit receiver to the same class, then its repo bases', () => {
    expect(a.edgesFrom('geo::Shape::describe')).toEqual([['geo::Shape::scale', SHAPES_H, 'exact', 1]]); // area() is pure virtual: unresolved
    expect(a.edgesFrom('geo::Circle::area')).toEqual([['geo::Shape::scale', SHAPES_H, 'exact', 1]]);
  });

  it('resolves this-> calls, and an overload set to one edge for the name', () => {
    expect(a.edgesFrom('geo::Circle::grow')).toEqual([
      ['geo::Circle::area', SHAPES, 'exact', 1],
      ['geo::Circle::log', SHAPES, 'exact', 2],
    ]);
    const logEdges = a.edges.filter((e) => e[0] === 'geo::Circle::grow' && e[1] === 'geo::Circle::log');
    expect(logEdges).toHaveLength(1);
    // The edge stands for the overload set: the name's first definition, never one picked by argument type.
    expect(logEdges[0][5]).toBe(Math.min(...a.symbols.filter((s) => s.qualifiedName === 'geo::Circle::log').map((s) => s.startLine)));
  });

  it('resolves qualified names to that namespace or class, from the caller scope outwards', () => {
    expect(a.edgesFrom('main')).toEqual([['app::make', APP, 'exact', 1]]);
    expect(a.edgesFrom('geo::unit')).toEqual([['geo::Circle::unit_circle', SHAPES, 'exact', 1]]);
  });

  it('resolves constructor calls to the class constructor, and locals declared with a repo class to its members', () => {
    expect(a.edgesFrom('app::make')).toEqual([
      ['app::total', APP, 'exact', 1],
      ['geo::Circle::Circle', SHAPES, 'import', 3],
      ['geo::Circle::area', SHAPES, 'typed_receiver', 1],
      ['geo::Circle::grow', SHAPES, 'typed_receiver', 1],
      ['geo::unit', SHAPES, 'import', 1],
      ['geo::Shape::scale', SHAPES_H, 'typed_receiver', 1], // q is `auto q = geo::Circle{…}`: Circle, then its base Shape
    ]);
    expect(a.countOf('app::make')).toEqual({ calls: 10, resolved: 8, unresolved: 2 }); // v.push_back, AREA_OF
    expect(a.edgesFrom('geo::Circle::unit_circle')).toEqual([['geo::Circle::Circle', SHAPES, 'exact', 1]]);
  });

  it('never resolves virtual dispatch beyond the static type, macros or library calls (golden)', () => {
    // s is a geo::Shape&: Shape::area has no definition, so Circle::area is never the target.
    expect(a.edgesFrom('app::total')).toEqual([]);
    expect(a.countOf('app::total')).toEqual({ calls: 1, resolved: 0, unresolved: 1 });
    expect(a.edges.some((e) => e[1] === 'AREA_OF')).toBe(false);
  });

  it('leaves calls through function pointers and std::function locals unresolved, even with a function of that name', () => {
    const b = analyse({
      'src/m.cpp': [
        'cpp',
        [
          '#include <functional>',
          'int handler(int x) { return x; }',
          'int other(int x) { return x; }',
          'int run(int (*handler)(int), std::function<int(int)> other) {',
          '  return handler(1) + other(2) + (*handler)(3);',
          '}',
          '',
        ].join('\n'),
      ],
    });
    expect(b.edgesFrom('run')).toEqual([]);
    expect(b.countOf('run')).toEqual({ calls: 3, resolved: 0, unresolved: 3 });
  });
});
