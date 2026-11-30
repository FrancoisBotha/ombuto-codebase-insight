// C extraction spec (CCPP-002, epic 53 FR-258, D2, NFR-083): function
// definitions (not prototypes), struct / union / enum definitions, typedefs,
// file-scope variables and function-like macros (kind macro, no metrics);
// linkage-based is_exported (static is not exported); Doxygen has_doc
// (`/** */`, `/*! */`, runs of `///` / `//!`, and a documented prototype in the
// same file or the paired header); SonarSource cognitive complexity for C; and
// partial parses (D2): a file with ERROR nodes keeps its clean definitions.
// Golden fixtures: tests/fixtures/parse/c/sample.c and tricky.c.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource, parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACTORS, EXTRACTOR_LANGUAGES } from '../../../../src/worker/parse/languages/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';
import { pairedHeaderPaths } from '../../../../src/worker/parse/languages/cFamily.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/c');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c'] });
});

const parse = (text, extra = {}) => extractSource({ language: 'c', text, grammars, ...extra });
const parsed = (text) => {
  const r = parse(text);
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.name, s]));
const brief = (s) => ({ kind: s.kind, name: s.name, isExported: s.isExported, hasDoc: s.hasDoc, startLine: s.startLine });
const cognitiveOf = (body, params = 'int a, int b, int c') => {
  const fn = byName(parsed(`int f(${params}) {\n${body}\n}\n`).symbols).f;
  expect(fn?.metrics).toBeTruthy();
  return fn.metrics.cognitive;
};

describe('C spec · registration (AC 1, 7)', () => {
  it('registers c in EXTRACTORS with a documented decision-point list', () => {
    expect(EXTRACTORS.c).toBeDefined();
    expect(EXTRACTOR_LANGUAGES).toContain('c');
    const dp = EXTRACTORS.c.decisionPoints;
    expect(dp.nodeTypes).toEqual(
      expect.arrayContaining(['if_statement', 'for_statement', 'while_statement', 'do_statement', 'case_statement', 'conditional_expression', 'binary_expression']),
    );
    expect(dp.binaryOperators).toEqual(expect.arrayContaining(['&&', '||']));
  });

  it('parses C instead of skipping it', () => {
    expect(parse('int f(void) { return 0; }\n').status).toBe('parsed');
  });

  it('bumps the extractor version past 38 so existing repos re-extract C', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(39);
  });
});

describe('C spec · symbols (AC 1) — golden sample.c', () => {
  it('extracts definitions, typedefs, file-scope variables and function-like macros, not prototypes', () => {
    const { symbols } = parsed(read('sample.c'));
    expect(symbols.map(brief)).toEqual([
      { kind: 'macro', name: 'MAX', isExported: false, hasDoc: false, startLine: 5 },
      { kind: 'struct', name: 'point', isExported: false, hasDoc: true, startLine: 9 },
      // struct and union fields (CCPP-006)
      { kind: 'field', name: 'x', isExported: false, hasDoc: false, startLine: 10 },
      { kind: 'field', name: 'y', isExported: false, hasDoc: false, startLine: 11 },
      { kind: 'union', name: 'value', isExported: false, hasDoc: false, startLine: 14 },
      { kind: 'field', name: 'i', isExported: false, hasDoc: false, startLine: 15 },
      { kind: 'field', name: 'd', isExported: false, hasDoc: false, startLine: 16 },
      { kind: 'enum', name: 'color', isExported: false, hasDoc: false, startLine: 19 },
      { kind: 'typedef', name: 'point_t', isExported: false, hasDoc: false, startLine: 21 },
      { kind: 'typedef', name: 'compare_fn', isExported: false, hasDoc: false, startLine: 22 },
      { kind: 'variable', name: 'counter', isExported: true, hasDoc: false, startLine: 24 },
      { kind: 'variable', name: 'hidden_total', isExported: false, hasDoc: false, startLine: 25 },
      { kind: 'variable', name: 'on_event', isExported: true, hasDoc: false, startLine: 27 },
      { kind: 'function', name: 'add', isExported: true, hasDoc: true, startLine: 32 },
      { kind: 'function', name: 'clamp', isExported: false, hasDoc: true, startLine: 38 },
      { kind: 'function', name: 'classify', isExported: true, hasDoc: true, startLine: 49 },
      { kind: 'function', name: 'area', isExported: true, hasDoc: false, startLine: 73 },
      { kind: 'function', name: 'fact', isExported: true, hasDoc: false, startLine: 76 },
      { kind: 'function', name: 'variadic', isExported: false, hasDoc: false, startLine: 78 },
    ]);
  });

  it('gives macros no metrics, so they are not counted as functions', () => {
    const { symbols } = parsed(read('sample.c'));
    const max = byName(symbols).MAX;
    expect(max.metrics).toBeNull();
    expect(symbols.filter((s) => s.metrics).map((s) => s.name)).toEqual(['add', 'clamp', 'classify', 'area', 'fact', 'variadic']);
  });

  it('uses flat C names (no owner prefix) and records an object-like #define as nothing', () => {
    const { symbols } = parsed(read('sample.c'));
    for (const s of symbols) expect(s.qualifiedName).toBe(s.name);
    expect(byName(symbols).LIMIT).toBeUndefined();
  });

  it('counts parameters, with (void) as none and ... as one', () => {
    const s = byName(parsed(read('sample.c')).symbols);
    expect(s.add.metrics.paramCount).toBe(2);
    expect(s.clamp.metrics.paramCount).toBe(3);
    expect(s.variadic.metrics.paramCount).toBe(2);
    expect(byName(parsed('int f(void) { return 0; }\n').symbols).f.metrics.paramCount).toBe(0);
  });

  it('records a struct defined in a typedef or a declaration, and no anonymous or local types', () => {
    const { symbols } = parsed(
      'typedef struct node { struct node *next; } node_t;\n'
      + 'struct pair { int a; } the_pair;\n'
      + 'typedef struct { int x; } anon_t;\n'
      + 'struct fwd;\n'
      + 'int f(void) { struct local { int z; } l; int n = 0; return n + l.z; }\n',
    );
    // fields of named structs only (CCPP-006): not those of the anonymous or the local struct
    expect(symbols.map((s) => `${s.kind}:${s.name}`)).toEqual(['struct:node', 'field:next', 'typedef:node_t', 'struct:pair', 'field:a', 'variable:the_pair', 'typedef:anon_t', 'function:f']);
  });

  it('records each declarator of a multi-variable declaration, and skips extern declarations', () => {
    const { symbols } = parsed('int a = 1, *b, c[4];\nextern int d;\nextern int e = 2;\n');
    expect(symbols.map((s) => s.name)).toEqual(['a', 'b', 'c', 'e']);
  });
});

describe('C spec · linkage (AC 2)', () => {
  it('exports file-scope functions and variables without static, and not static ones', () => {
    const s = byName(parsed('int pub(void) { return 0; }\nstatic int priv(void) { return 0; }\nint g;\nstatic int h;\nstatic inline int il(void) { return 1; }\n').symbols);
    expect(s.pub.isExported).toBe(true);
    expect(s.priv.isExported).toBe(false);
    expect(s.g.isExported).toBe(true);
    expect(s.h.isExported).toBe(false);
    expect(s.il.isExported).toBe(false);
  });
});

describe('C spec · Doxygen documentation (AC 3)', () => {
  const docOf = (text, name) => byName(parsed(text).symbols)[name].hasDoc;

  it('accepts /** */ and /*! */ blocks and runs of /// or //! lines directly above', () => {
    expect(docOf('/** Doc. */\nint f(void) { return 0; }\n', 'f')).toBe(true);
    expect(docOf('/*! Doc. */\nint f(void) { return 0; }\n', 'f')).toBe(true);
    expect(docOf('/// One.\n/// Two.\nint f(void) { return 0; }\n', 'f')).toBe(true);
    expect(docOf('//! One.\nint f(void) { return 0; }\n', 'f')).toBe(true);
    expect(docOf('/**\n * Multi-line.\n */\nstruct s { int a; };\n', 's')).toBe(true);
  });

  it('rejects plain comments, empty /**/ and a doc separated by a blank line', () => {
    expect(docOf('/* Plain. */\nint f(void) { return 0; }\n', 'f')).toBe(false);
    expect(docOf('// Plain.\nint f(void) { return 0; }\n', 'f')).toBe(false);
    expect(docOf('/**/\nint f(void) { return 0; }\n', 'f')).toBe(false);
    expect(docOf('/** Doc. */\n\nint f(void) { return 0; }\n', 'f')).toBe(false);
  });

  it('counts a documented prototype in the same file for the definition', () => {
    expect(docOf('/** Area. */\nint area(int w, int h);\n\nint area(int w, int h) { return w * h; }\n', 'area')).toBe(true);
  });

  it('counts a doc on the paired header declaration for the definition in the source file', () => {
    const header = '#ifndef POINT_H\n#define POINT_H\n/** Length. */\nint point_len(int x);\nint other(void);\n#endif\n';
    const source = '#include "point.h"\nint point_len(int x) { return x; }\nint other(void) { return 0; }\n';
    for (const headerPath of ['src/point.h', 'include/point.h']) {
      const r = parseSource({ language: 'c', text: source, grammars, paths: ['src/point.c'], readFile: (p) => (p === headerPath ? header : null) });
      expect(r.status).toBe('parsed');
      const s = byName(r.symbols);
      expect(s.point_len.hasDoc, headerPath).toBe(true);
      expect(s.other.hasDoc, headerPath).toBe(false);
    }
  });

  it('pairs x.c with x.h in the same folder, the matching include/ folder and a sibling include/', () => {
    expect(pairedHeaderPaths('src/net/point.c', ['.h'])).toEqual(['src/net/point.h', 'include/net/point.h', 'src/include/point.h']);
    expect(pairedHeaderPaths('point.c', ['.h'])).toEqual(['point.h', 'include/point.h']);
    expect(pairedHeaderPaths('lib/point.h', ['.h'])).toEqual([]);
  });
});

describe('C spec · cognitive complexity (AC 4)', () => {
  it('if +1 + nesting, else if +1, else +1', () => {
    expect(cognitiveOf('if (a) { return 1; }')).toBe(1);
    expect(cognitiveOf('if (a) { return 1; } else { return 2; }')).toBe(2);
    expect(cognitiveOf('if (a) { return 1; } else if (b) { return 2; } else { return 3; }')).toBe(3);
    expect(cognitiveOf('if (a) { if (b) { return 1; } }')).toBe(3);
  });

  it('switch +1 once (not per case)', () => {
    expect(cognitiveOf('switch (a) { case 1: return 1; case 2: return 2; default: return 0; }')).toBe(1);
  });

  it('for, while and do-while +1 each, plus nesting', () => {
    expect(cognitiveOf('for (;;) { break; }')).toBe(1);
    expect(cognitiveOf('while (a) { a--; }')).toBe(1);
    expect(cognitiveOf('do { a--; } while (a);')).toBe(1);
    expect(cognitiveOf('for (;;) { while (a) { do { a--; } while (b); } }')).toBe(6);
  });

  it('ternary +1 + nesting', () => {
    expect(cognitiveOf('return a ? b : c;')).toBe(1);
    expect(cognitiveOf('if (a) { return b ? 1 : 2; }')).toBe(3);
  });

  it('goto +1 flat', () => {
    expect(cognitiveOf('goto out;\nout:\n  return 0;')).toBe(1);
    expect(cognitiveOf('if (a) { goto out; }\nout:\n  return 0;')).toBe(2);
  });

  it('&& / || sequences: +1 per run of the same operator', () => {
    expect(cognitiveOf('return a && b && c;')).toBe(1);
    expect(cognitiveOf('return a && b || c;')).toBe(2);
    expect(cognitiveOf('return (a && b) && c;')).toBe(1);
    expect(cognitiveOf('return a && !(b && c);')).toBe(2);
  });

  it('nesting goes through blocks only by structure: a bare block adds no nesting', () => {
    expect(cognitiveOf('{ { if (a) { return 1; } } }')).toBe(1);
    expect(cognitiveOf('while (a) { { if (b) { a--; } } }')).toBe(3);
  });

  it('does not count preprocessor conditionals, but counts the code inside them', () => {
    expect(cognitiveOf('#ifdef DEBUG\n  a++;\n#else\n  a--;\n#endif\n  return a;')).toBe(0);
    expect(cognitiveOf('#if LEVEL > 1\n  if (a) { return 1; }\n#endif\n  return 0;')).toBe(1);
  });

  it('a direct recursive call +1', () => {
    expect(cognitiveOf('return f(a - 1, b, c);')).toBe(1);
  });

  it('golden sample.c', () => {
    const s = byName(parsed(read('sample.c')).symbols);
    expect(s.add.metrics.cognitive).toBe(0);
    expect(s.clamp.metrics.cognitive).toBe(3);
    // for +1, while +2, && +1, ternary +3, switch +1, goto +1, do +1, || run +1; #ifdef not counted
    expect(s.classify.metrics.cognitive).toBe(11);
    expect(s.classify.metrics.maxNesting).toBe(3);
    expect(s.fact.metrics.cognitive).toBe(2);
  });
});

describe('C spec · partial parses (AC 5, D2) and NFR-083 fixtures (AC 6) — golden tricky.c', () => {
  it('parses a file with ERROR nodes and keeps the definitions that parse cleanly', () => {
    const r = parse(read('tricky.c'));
    expect(r.status).toBe('parsed');
    expect(r.error).toMatch(/^parsed partially \(macros\): syntax error at line \d+/);
    expect(r.symbols.map(brief)).toEqual([
      { kind: 'function', name: 'first', isExported: true, hasDoc: false, startLine: 4 },
      { kind: 'function', name: 'platform_init', isExported: true, hasDoc: false, startLine: 9 },
      { kind: 'function', name: 'exported_api', isExported: true, hasDoc: false, startLine: 17 },
      { kind: 'function', name: 'on_click', isExported: true, hasDoc: false, startLine: 19 },
      { kind: 'function', name: 'old_style', isExported: true, hasDoc: false, startLine: 23 },
      { kind: 'typedef', name: 'callback_t', isExported: false, hasDoc: false, startLine: 30 },
      { kind: 'variable', name: 'saved_cb', isExported: false, hasDoc: false, startLine: 31 },
      { kind: 'function', name: 'pick', isExported: true, hasDoc: false, startLine: 33 },
      { kind: 'function', name: 'run', isExported: true, hasDoc: false, startLine: 37 },
      { kind: 'function', name: 'last', isExported: true, hasDoc: false, startLine: 45 },
    ]);
  });

  it('golden complexity and parameters of the tricky definitions', () => {
    const s = byName(parse(read('tricky.c')).symbols);
    const m = (name) => ({ paramCount: s[name].metrics.paramCount, cognitive: s[name].metrics.cognitive });
    expect(m('platform_init')).toEqual({ paramCount: 2, cognitive: 1 });
    expect(m('exported_api')).toEqual({ paramCount: 1, cognitive: 0 });
    expect(m('old_style')).toEqual({ paramCount: 2, cognitive: 2 }); // K&R: identifiers are the parameters; ternary + &&
    expect(m('pick')).toEqual({ paramCount: 1, cognitive: 0 }); // its own (int which), not the returned pointer's (int)
    expect(m('run')).toEqual({ paramCount: 2, cognitive: 2 });
  });

  it('does not take K&R parameter declarations for file-scope variables', () => {
    const names = parse(read('tricky.c')).symbols.map((s) => s.name);
    expect(names).not.toContain('a');
    expect(names).not.toContain('b');
  });

  it('a clean file has no parse note', () => {
    expect(parse(read('sample.c')).error).toBeNull();
  });

  it('is an error only when no usable definition remains', () => {
    const r = parse('#ifdef X\n))) ((( }}} {{{\n#endif\n');
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/^syntax error at line \d+/);
    expect(r.symbols).toEqual([]);
  });

  it('drops a definition whose own node holds a syntax error', () => {
    const r = parse('int good(void) { return 1; }\nint bad(void) { return ) ; }\n');
    expect(r.status).toBe('parsed');
    expect(r.symbols.map((s) => s.name)).toEqual(['good']);
  });
});
