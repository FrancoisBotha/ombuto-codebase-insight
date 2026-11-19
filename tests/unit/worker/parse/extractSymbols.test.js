// Symbol and function extraction (FNCPX-001, FR-011): per-language fixtures
// in tests/fixtures/parse/ with hand-computed symbols, decision points,
// nesting and SonarSource cognitive complexity, plus micro-cases for the
// cognitive rules (nesting increments, flat else/else-if/labelled jumps/
// recursion, one increment per run of identical boolean operators).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACTORS } from '../../../../src/worker/parse/languages/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

/** 1-based line of the first line containing `needle`. */
function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
});

const parse = (language, text) => extractSource({ language, text, grammars });
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const fnOf = (language, text) => {
  const r = parse(language, text);
  expect(r.status).toBe('parsed');
  const fns = r.symbols.filter((s) => s.metrics);
  expect(fns.length).toBeGreaterThan(0);
  return fns[0].metrics;
};

describe('extractSymbols · language specs document their decision points', () => {
  it('has a documented, non-empty decision-point node list for TS, JS, TSX and Python', () => {
    for (const lang of ['javascript', 'typescript', 'tsx', 'python']) {
      const spec = EXTRACTORS[lang];
      expect(spec, lang).toBeDefined();
      expect(Array.isArray(spec.decisionPoints.nodeTypes)).toBe(true);
      expect(spec.decisionPoints.nodeTypes.length).toBeGreaterThan(3);
    }
    expect(EXTRACTORS.python.decisionPoints.nodeTypes).toContain('elif_clause');
    expect(EXTRACTORS.typescript.decisionPoints.nodeTypes).toContain('ternary_expression');
    expect(EXTRACTORS.javascript.decisionPoints.binaryOperators).toContain('&&');
  });
});

describe('extractSymbols · TypeScript fixture', () => {
  const text = read('sample.ts');
  let result;
  beforeAll(() => {
    result = parse('typescript', text);
  });

  it('parses and lists every declaration with kind, qualified name, parent, export and doc flags', () => {
    expect(result.status).toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(
      ['greet', 'Counter', 'Counter.count', 'Counter.add', 'Counter.reset', 'Shape', 'Id', 'Mode', 'helper', 'unused'].sort(),
    );
    expect(s.greet).toMatchObject({ kind: 'function', name: 'greet', isExported: true, hasDoc: true, parentIndex: null });
    expect(s.Counter).toMatchObject({ kind: 'class', isExported: true, hasDoc: false });
    expect(s['Counter.add']).toMatchObject({ kind: 'method', name: 'add', isExported: false, hasDoc: true });
    expect(result.symbols[s['Counter.add'].parentIndex].name).toBe('Counter');
    expect(s['Counter.reset']).toMatchObject({ kind: 'method', name: 'reset', hasDoc: false });
    expect(s.Shape).toMatchObject({ kind: 'interface', isExported: true });
    expect(s.Id).toMatchObject({ kind: 'type', isExported: true });
    expect(s.Mode).toMatchObject({ kind: 'enum', isExported: false });
    expect(s.helper).toMatchObject({ kind: 'function', isExported: false, hasDoc: false });
    expect(s.unused).toMatchObject({ kind: 'variable', isExported: false, metrics: null });
  });

  it('records 1-based inclusive line ranges', () => {
    const s = byName(result.symbols);
    expect(s.greet).toMatchObject({ startLine: lineOf(text, 'export function greet'), endLine: lineOf(text, 'export function greet') + 5 });
    expect(s.Counter).toMatchObject({ startLine: lineOf(text, 'export class Counter'), endLine: lineOf(text, 'export interface Shape') - 2 });
    expect(s['Counter.add'].startLine).toBe(lineOf(text, 'add(n: number)'));
    expect(s['Counter.reset']).toMatchObject({ startLine: lineOf(text, 'reset = ()'), endLine: lineOf(text, 'reset = ()') + 2 });
    expect(s.Mode).toMatchObject({ startLine: lineOf(text, 'enum Mode'), endLine: lineOf(text, 'enum Mode') + 3 });
  });

  it('computes function metrics from the syntax tree, including cognitive complexity', () => {
    const s = byName(result.symbols);
    expect(s.greet.metrics).toEqual({ paramCount: 2, lineCount: 6, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // for(+1) → if(+2) with `a && b || c` (+1 +1), else if (+1 flat), else (+1 flat)
    expect(s['Counter.add'].metrics).toEqual({ paramCount: 1, lineCount: 12, decisionPoints: 5, maxNesting: 2, nestingWeight: 9, cognitive: 7 });
    expect(s['Counter.reset'].metrics).toEqual({ paramCount: 0, lineCount: 3, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });
    // the ternary sits inside an arrow function: +1 nesting for the lambda
    expect(s.helper.metrics).toEqual({ paramCount: 1, lineCount: 3, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 2 });
    for (const name of ['Counter', 'Shape', 'Id', 'Mode', 'unused']) expect(s[name].metrics).toBeNull();
  });
});

describe('extractSymbols · JavaScript fixture', () => {
  const text = read('sample.js');
  let result;
  beforeAll(() => {
    result = parse('javascript', text);
  });

  it('lists functions, arrow functions, object methods and top-level variables', () => {
    expect(result.status).toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(['fib', 'find', 'handlers', 'handlers.onOpen', 'handlers.onClose'].sort());
    expect(s.fib).toMatchObject({ kind: 'function', isExported: false, hasDoc: false, startLine: lineOf(text, 'function fib'), endLine: lineOf(text, 'function fib') + 3 });
    expect(s.find).toMatchObject({ kind: 'function', isExported: true, hasDoc: true, startLine: lineOf(text, 'export const find') });
    expect(s.handlers).toMatchObject({ kind: 'variable', metrics: null });
    expect(s['handlers.onOpen']).toMatchObject({ kind: 'method', name: 'onOpen', isExported: false });
    expect(s['handlers.onClose']).toMatchObject({ kind: 'method', name: 'onClose' });
    expect(result.symbols[s['handlers.onOpen'].parentIndex].name).toBe('handlers');
  });

  it('counts recursion, labelled jumps, switch cases and ?? as the spec says', () => {
    const s = byName(result.symbols);
    // if (+1) and two recursive calls (+1 each, flat)
    expect(s.fib.metrics).toEqual({ paramCount: 1, lineCount: 4, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 3 });
    // for(+1) → switch(+2) → if(+3), `break outer` (+1 flat); decision points: for, 2 cases, if
    expect(s.find.metrics).toEqual({ paramCount: 2, lineCount: 13, decisionPoints: 4, maxNesting: 3, nestingWeight: 10, cognitive: 7 });
    // catch (+1); `??` is a decision point but not a cognitive increment
    expect(s['handlers.onOpen'].metrics).toEqual({ paramCount: 0, lineCount: 7, decisionPoints: 2, maxNesting: 1, nestingWeight: 3, cognitive: 1 });
    expect(s['handlers.onClose'].metrics).toEqual({ paramCount: 0, lineCount: 1, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });
  });
});

describe('extractSymbols · TSX fixture', () => {
  const text = read('sample.tsx');
  let result;
  beforeAll(() => {
    result = parse('tsx', text);
  });

  it('parses JSX and lists components, interfaces and types', () => {
    expect(result.status).toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(['Item', 'Props', 'List', 'App'].sort());
    expect(s.Item).toMatchObject({ kind: 'interface', isExported: false });
    expect(s.Props).toMatchObject({ kind: 'type' });
    expect(s.List).toMatchObject({ kind: 'function', isExported: true, hasDoc: true, startLine: lineOf(text, 'export function List') });
    expect(s.App).toMatchObject({ kind: 'function', isExported: true, hasDoc: false });
  });

  it('counts the if and the ternary inside the map callback (+1 nesting for the lambda)', () => {
    const s = byName(result.symbols);
    expect(s.List.metrics).toEqual({ paramCount: 1, lineCount: 10, decisionPoints: 2, maxNesting: 1, nestingWeight: 2, cognitive: 3 });
    expect(s.App.metrics).toEqual({ paramCount: 0, lineCount: 3, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });
  });
});

describe('extractSymbols · Python fixture', () => {
  const text = read('sample.py');
  let result;
  beforeAll(() => {
    result = parse('python', text);
  });

  it('lists functions, classes, methods and module-level variables with docstring and export flags', () => {
    expect(result.status).toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(
      ['MAX', 'classify', 'Node', 'Node.__init__', 'Node.value', 'Node.children', 'Node.walk', 'Node._hidden', 'Node.make', '_private'].sort(),
    );
    expect(s.MAX).toMatchObject({ kind: 'variable', isExported: true, metrics: null });
    expect(s.classify).toMatchObject({ kind: 'function', isExported: true, hasDoc: true, startLine: lineOf(text, 'def classify'), endLine: lineOf(text, 'return "pos"') });
    expect(s.Node).toMatchObject({ kind: 'class', isExported: true, hasDoc: true, startLine: lineOf(text, 'class Node') });
    expect(s['Node.__init__']).toMatchObject({ kind: 'method', name: '__init__', isExported: false, hasDoc: false });
    expect(result.symbols[s['Node.walk'].parentIndex].name).toBe('Node');
    expect(s['Node.make']).toMatchObject({ kind: 'method', startLine: lineOf(text, 'def make') });
    expect(s._private).toMatchObject({ kind: 'function', isExported: false, hasDoc: false });
  });

  it('computes metrics: elif/else flat, nesting inside else, comprehensions as decision points only', () => {
    const s = byName(result.symbols);
    // if(+1) with `a and b or c` (+1 +1), elif(+1), else(+1), for in else (+2), if in for (+3)
    expect(s.classify.metrics).toEqual({ paramCount: 2, lineCount: 11, decisionPoints: 6, maxNesting: 3, nestingWeight: 9, cognitive: 10 });
    // `self` is not a parameter; `children or []` is one boolean run
    expect(s['Node.__init__'].metrics).toEqual({ paramCount: 2, lineCount: 3, decisionPoints: 1, maxNesting: 0, nestingWeight: 1, cognitive: 1 });
    expect(s['Node.walk'].metrics).toEqual({ paramCount: 0, lineCount: 4, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    expect(s['Node._hidden'].metrics).toEqual({ paramCount: 0, lineCount: 2, decisionPoints: 2, maxNesting: 0, nestingWeight: 2, cognitive: 0 });
    expect(s['Node.make'].metrics).toEqual({ paramCount: 1, lineCount: 2, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // while(+1) → except(+2); lambda nests (+1) → conditional (+2)
    expect(s._private.metrics).toEqual({ paramCount: 1, lineCount: 7, decisionPoints: 3, maxNesting: 2, nestingWeight: 4, cognitive: 5 });
  });
});

describe('extractSymbols · cognitive complexity rules (SonarSource spec)', () => {
  it('counts each run of identical boolean operators once', () => {
    expect(fnOf('javascript', 'function f(a, b, c) { return a && b && c; }').cognitive).toBe(1);
    expect(fnOf('javascript', 'function f(a, b, c) { return a && b || c; }').cognitive).toBe(2);
    expect(fnOf('javascript', 'function f(a, b, c, d) { return a && b && c || d || !(a && d); }').cognitive).toBe(3);
    expect(fnOf('python', 'def f(a, b, c):\n    return a and b and c\n').cognitive).toBe(1);
    expect(fnOf('python', 'def f(a, b, c):\n    return a and b or c\n').cognitive).toBe(2);
  });

  it('adds nesting increments for nested control flow', () => {
    const src = `function f(a, b) {
      if (a) {            // +1
        for (const x of b) {  // +2
          while (x) {     // +3
            a = !a;
          }
        }
      }
    }`;
    expect(fnOf('javascript', src)).toMatchObject({ decisionPoints: 3, maxNesting: 3, nestingWeight: 6, cognitive: 6 });
  });

  it('gives else, else if and elif a flat +1 and keeps their bodies at the same nesting level', () => {
    const src = `function f(a, b) {
      if (a) {            // +1
        if (b) {}         // +2
      } else if (b) {     // +1
        if (a) {}         // +2 (same level as the then-branch)
      } else {            // +1
        if (a) {}         // +2
      }
    }`;
    expect(fnOf('javascript', src)).toMatchObject({ decisionPoints: 5, maxNesting: 2, cognitive: 9 });
    const py = `def f(a, b):
    if a:          # +1
        if b: pass # +2
    elif b:        # +1
        if a: pass # +2
    else:          # +1
        if a: pass # +2
`;
    expect(fnOf('python', py)).toMatchObject({ decisionPoints: 5, maxNesting: 2, cognitive: 9 });
  });

  it('adds a flat +1 for labelled break/continue and for each recursive call', () => {
    const src = `function f(n) {
      outer: for (let i = 0; i < n; i++) {   // +1
        for (let j = 0; j < i; j++) {        // +2
          if (j === 2) continue outer;       // +3, +1 (labelled jump)
          if (j === 3) break outer;          // +3, +1 (labelled jump)
          f(n - 1);                          // +1 (recursion)
        }
      }
    }`;
    expect(fnOf('javascript', src).cognitive).toBe(12);
    const method = `class A { go(n) { if (n) { return this.go(n - 1); } return 0; } }`;
    expect(fnOf('javascript', method).cognitive).toBe(2);
    const py = `class A:
    def go(self, n):
        if n:
            return self.go(n - 1)
        return 0
`;
    expect(fnOf('python', py).cognitive).toBe(2);
  });

  it('switch, catch and ternary are structural; nested functions add a nesting level but no increment', () => {
    const src = `function f(a) {
      try { a(); } catch (e) {      // +1
        return a ? 1 : 2;           // +2
      }
      const g = () => {             // nests, no increment
        switch (a) {                // +2
          case 1: return a ? 1 : 0; // +3 (ternary at nesting 2)
          default: return 0;
        }
      };
      return g;
    }`;
    expect(fnOf('javascript', src)).toMatchObject({ decisionPoints: 4, cognitive: 8 });
  });
});

describe('extractSymbols · failure modes', () => {
  it('marks a syntactically broken file as error with the line of the first error, and yields no symbols', () => {
    const r = parse('javascript', read('broken.js'));
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/syntax error/i);
    expect(r.error).toMatch(/line \d+/);
    expect(r.symbols).toEqual([]);
  });

  it('skips languages without an extractor and reports a missing grammar as an error', async () => {
    expect(parse('markdown', '# hi').status).toBe('skipped');
    expect(parse('cobol', 'IDENTIFICATION DIVISION.').status).toBe('skipped');
    const partial = await loadGrammars({ languages: ['javascript'] });
    const r = extractSource({ language: 'python', text: 'x = 1\n', grammars: partial });
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/python/);
  });

  it('turns an extractor that throws into an error result instead of propagating', () => {
    const throwing = { ...EXTRACTORS.javascript, declaration: () => { throw new Error('kaboom'); } };
    const r = extractSource({ language: 'javascript', text: 'function f() {}', grammars, extractors: { javascript: throwing } });
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/kaboom/);
  });

  it('parses an empty file as parsed with no symbols', () => {
    expect(parse('python', '')).toEqual({ status: 'parsed', error: null, symbols: [] });
  });
});
