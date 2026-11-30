// Call sites for C and C++ (CCPP-005, epic 53 FR-260): fixtures in
// tests/fixtures/parse/calls/ (calls.c, calls_util.c, shapes.h, shapes.cpp,
// calls.cpp). Same record as CALLG-001 ({ calleeName, receiver, kind, line }):
//   call    a call with no object: `f()`, and a qualified call `ns::f()` /
//           `Class::staticMethod()` whose qualifier is the receiver (`::` for
//           the global scope `::f()`); a call through a parenthesised
//           function pointer `(*fp)(x)` is named as written, `(*fp)`
//   method  a call through `.` or `->`, the object expression the receiver
//           (`obj`, `p`, `this`)
//   new     a constructor call: `new Foo(...)`, `Foo x(...)`, `Foo x{...}`,
//           `Foo{...}`, the type's qualifier the receiver
// Casts (`static_cast<int>(x)`) are not calls.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/calls');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

const parse = (language, text) => {
  const r = extractSource({ language, text, grammars });
  expect(r.status, r.error).toBe('parsed');
  return r.symbols;
};
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const calls = (sym) => {
  expect(sym, 'symbol exists').toBeTruthy();
  return (sym.calls ?? []).map((c) => [c.kind, c.receiver, c.calleeName, c.line]);
};

describe('call sites · c', () => {
  const text = read('calls.c');
  const at = (needle) => lineOf(text, needle);
  let s;
  beforeAll(() => {
    s = byName(parse('c', text));
  });

  it('records free calls, calls through function pointers and struct fields, and macro calls', () => {
    expect(calls(s.run)).toEqual([
      ['call', null, 'cb', at('cb(v)')],
      ['call', null, '(*fp)', at('(*fp)(v)')],
      ['method', 'o', 'write', at('o->write(v)')],
      ['call', null, 'printf', at('printf(')],
      ['call', null, 'CLAMP', at('return CLAMP')],
      ['call', null, 'util_scale', at('return CLAMP')],
      ['call', null, 'twice', at('return CLAMP')],
    ]);
    expect(calls(s.twice)).toEqual([['call', null, 'helper', at('return helper(x)')]]);
    // Nothing outside a function body is a call site.
    expect(calls(s.CLAMP)).toEqual([]);
    expect(calls(s.ops)).toEqual([]);
  });
});

describe('call sites · c++', () => {
  const callsCpp = read('calls.cpp');
  const shapesCpp = read('shapes.cpp');
  const shapesH = read('shapes.h');
  let app;
  let shapes;
  let header;
  beforeAll(() => {
    app = byName(parse('cpp', callsCpp));
    shapes = byName(parse('cpp', shapesCpp));
    header = byName(parse('cpp', shapesH));
  });

  it('records constructor calls (Foo x(...), new Foo(...), Foo{...}), qualified, free and member calls', () => {
    const at = (needle) => lineOf(callsCpp, needle);
    expect(calls(app['app::make'])).toEqual([
      ['new', 'geo', 'Circle', at('geo::Circle c(2.0)')],
      ['new', 'geo', 'Circle', at('new geo::Circle(1.0)')],
      ['new', 'geo', 'Circle', at('geo::Circle{3.0}')],
      ['call', 'geo', 'unit', at('geo::unit()')],
      ['method', 'p', 'grow', at('p->grow(1.0)')],
      ['call', null, 'total', at('total(c)')],
      ['method', 'v', 'push_back', at('v.push_back(1)')],
      ['call', null, 'AREA_OF', at('AREA_OF(c)')],
      ['method', 'c', 'area', at('AREA_OF(c)')],
      ['method', 'q', 'scale', at('AREA_OF(c)')],
    ]);
    expect(calls(app['app::total'])).toEqual([['method', 's', 'area', at('return s.area()')]]);
  });

  it('skips casts and keeps the qualifier of a qualified call', () => {
    expect(calls(app.main)).toEqual([['call', 'app', 'make', lineOf(callsCpp, 'app::make()')]]);
  });

  it('records implicit receivers, this-> calls, static method calls and Foo{...} in out-of-line members', () => {
    const at = (needle) => lineOf(shapesCpp, needle);
    expect(calls(shapes['geo::Circle::grow'])).toEqual([
      ['call', null, 'log', at('log(1)')],
      ['method', 'this', 'log', at('this->log("grow")')],
      ['method', 'this', 'area', at('this->area()')],
    ]);
    expect(calls(shapes['geo::Circle::area'])).toEqual([['call', null, 'scale', at('scale();')]]);
    expect(calls(shapes['geo::Circle::unit_circle'])).toEqual([['new', null, 'Circle', at('Circle{1.0}')]]);
    expect(calls(shapes['geo::unit'])).toEqual([
      ['call', 'Circle', 'unit_circle', at('return Circle::unit_circle()')],
      ['method', 'Circle::unit_circle()', 'area', at('return Circle::unit_circle()')],
    ]);
    expect(calls(shapes['geo::Circle::Circle'])).toEqual([]); // member initialisers are not calls
    expect(calls(header['geo::Shape::describe'])).toEqual([
      ['call', null, 'area', lineOf(shapesH, 'return area()')],
      ['call', null, 'scale', lineOf(shapesH, 'return area()')],
    ]);
  });

  it('handles the global scope, templates and value initialisation', () => {
    const text = [
      'struct Box { Box(int) {} void put(int) {} };',
      'void m() {',
      '  ::h();',
      '  f<int>(1);',
      '  Box b(1);',
      '  Box d{2};',
      '  ns::Box<int> e(3);',
      '  b.template put<int>(1);',
      '  int n(4);',
      '  Box plain;',
      '  delete new Box(5);',
      '  auto k = reinterpret_cast<long>(&n) + dynamic_cast<Box *>(&b) + const_cast<int *>(&n);',
      '}',
      '',
    ].join('\n');
    const sym = byName(parse('cpp', text)).m;
    expect(calls(sym)).toEqual([
      ['call', '::', 'h', 3],
      ['call', null, 'f', 4],
      ['new', null, 'Box', 5],
      ['new', null, 'Box', 6],
      ['new', 'ns', 'Box', 7],
      ['method', 'b', 'put', 8],
      ['new', null, 'Box', 11],
    ]);
  });
});
