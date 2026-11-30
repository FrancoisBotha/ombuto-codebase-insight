// C struct and union fields as members, and their types as type references
// (CCPP-006, epic 53 FR-260): each declarator of a field_declaration in a
// named struct or union is a `field` symbol of that type, with its declared
// type as written in type_text and every named type in it as a field_type
// reference (`struct point`, a typedef name `point_t`); builtins and
// primitives are left out. Members of an anonymous struct or union member
// belong to the enclosing type; a typedef records the type it aliases as a
// field_type reference, which Transform follows (typeEdges.js).
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c'] });
});

const parsed = (text) => {
  const r = extractSource({ language: 'c', text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r.symbols;
};
const parentOf = (symbols, s) => (s.parentIndex === null ? null : symbols[s.parentIndex].name);
const fields = (symbols) => symbols.filter((s) => s.kind === 'field').map((s) => [parentOf(symbols, s), s.name, s.typeText]);
const refs = (s) => s.typeRefs.map((r) => [r.kind, r.target]);

describe('C struct and union fields (CCPP-006 AC 2)', () => {
  it('records each struct and union field as a field of its type, with its type as written', () => {
    const symbols = parsed(
      [
        'struct point { int x, y; };',
        'struct rect {',
        '  struct point origin;',
        '  const char *name;',
        '  int sizes[4];',
        '  unsigned flags : 3;',
        '  int (*on_draw)(struct rect *self);',
        '};',
        'union value { int i; double d; };',
        '',
      ].join('\n'),
    );
    expect(fields(symbols)).toEqual([
      ['point', 'x', 'int'],
      ['point', 'y', 'int'],
      ['rect', 'origin', 'struct point'],
      ['rect', 'name', 'const char *'],
      ['rect', 'sizes', 'int[4]'],
      ['rect', 'flags', 'unsigned'],
      ['rect', 'on_draw', 'int (*)(struct rect *self)'],
      ['value', 'i', 'int'],
      ['value', 'd', 'double'],
    ]);
    const f = symbols.find((s) => s.name === 'origin');
    expect(f).toMatchObject({ kind: 'field', isExported: false, visibility: null, startLine: 3, metrics: null });
  });

  it('records a field whose type is another struct, union or typedef name as a field_type reference', () => {
    const symbols = parsed(
      [
        'typedef struct point point_t;',
        'struct rect {',
        '  struct point origin;',
        '  point_t size;',
        '  union value *tag;',
        '  struct rect *next;',
        '  size_t count;',
        '  int plain;',
        '  enum color fill;',
        '};',
        '',
      ].join('\n'),
    );
    const byName = Object.fromEntries(symbols.map((s) => [s.name, s]));
    expect(refs(byName.origin)).toEqual([['field_type', 'point']]);
    expect(byName.origin.typeRefs[0].line).toBe(3);
    expect(refs(byName.size)).toEqual([['field_type', 'point_t']]);
    expect(refs(byName.tag)).toEqual([['field_type', 'value']]);
    expect(refs(byName.next)).toEqual([['field_type', 'rect']]);
    expect(refs(byName.count)).toEqual([]); // builtin
    expect(refs(byName.plain)).toEqual([]);
    expect(refs(byName.fill)).toEqual([['field_type', 'color']]);
  });

  it('gives the members of an anonymous struct or union member to the enclosing type, not those of a named field of an unnamed type', () => {
    const symbols = parsed(
      [
        'struct ev {',
        '  int kind;',
        '  union {',
        '    int code;',
        '    struct { int x; int y; };',
        '  };',
        '  struct { int a; } pos;',
        '};',
        '',
      ].join('\n'),
    );
    expect(fields(symbols).map(([p, n]) => `${p}.${n}`)).toEqual(['ev.kind', 'ev.code', 'ev.x', 'ev.y', 'ev.pos']);
  });

  it('records a nested named struct as its own type, with its fields, and the field that holds it', () => {
    const symbols = parsed('struct outer {\n  struct inner { int a; } in;\n  int b;\n};\n');
    expect(symbols.map((s) => `${s.kind}:${s.name}@${parentOf(symbols, s)}`)).toEqual(['struct:outer@null', 'struct:inner@outer', 'field:a@inner', 'field:in@outer', 'field:b@outer']);
    expect(refs(symbols.find((s) => s.name === 'in'))).toEqual([['field_type', 'inner']]);
  });

  it('records the type a typedef aliases as a field_type reference on the typedef', () => {
    const symbols = parsed('typedef struct point point_t;\ntypedef struct node { int v; } *node_ptr;\ntypedef int count_t;\n');
    const byName = Object.fromEntries(symbols.map((s) => [s.name, s]));
    expect(refs(byName.point_t)).toEqual([['field_type', 'point']]);
    expect(refs(byName.node_ptr)).toEqual([['field_type', 'node']]);
    expect(refs(byName.count_t)).toEqual([]);
  });

  it('records no fields for a struct in a function body or a declaration that is not in a struct', () => {
    const symbols = parsed('int f(void) {\n  struct local { int a; } l;\n  return l.a;\n}\nint g;\n');
    expect(symbols.map((s) => `${s.kind}:${s.name}`)).toEqual(['function:f', 'variable:g']);
  });
});
