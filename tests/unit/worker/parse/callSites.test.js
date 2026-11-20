// Call sites (CALLG-001, epic 19 FR-128): per-language fixtures in
// tests/fixtures/parse/calls/ for TS, TSX, JS and Python. Every call inside a
// function, method or accessor is recorded on the innermost such symbol as
// { calleeName, receiver, kind, line }: kind is call, method, new or await.
// Calls at module level (outside every function) are skipped.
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
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
});

const parse = (language, text) => {
  const r = extractSource({ language, text, grammars });
  expect(r.status, r.error).toBe('parsed');
  return r.symbols;
};
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const calls = (sym) => (sym.calls ?? []).map((c) => [c.kind, c.receiver, c.calleeName, c.line]);

const CASES = [
  { language: 'typescript', file: 'calls.ts', cls: 'Service', field: 'repo', self: 'this', ctor: 'constructor', instantiate: 'new' },
  { language: 'javascript', file: 'calls.js', cls: 'Service', field: 'repo', self: 'this', ctor: 'constructor', instantiate: 'new' },
  { language: 'tsx', file: 'calls.tsx', cls: 'Panel', field: 'store', self: 'this', ctor: 'constructor', instantiate: 'new' },
  // Python has no `new`: instantiating a class is a plain call (nothing is guessed from the name).
  { language: 'python', file: 'calls.py', cls: 'Service', field: 'repo', self: 'self', ctor: '__init__', instantiate: 'call' },
];

for (const c of CASES) {
  describe(`call sites · ${c.language}`, () => {
    const text = read(c.file);
    let symbols;
    let s;
    beforeAll(() => {
      symbols = parse(c.language, text);
      s = byName(symbols);
    });
    const load = () => s[`${c.cls}.load`];
    const at = (needle) => lineOf(text, needle);

    it('records plain calls with no receiver', () => {
      expect(calls(load())).toContainEqual(['call', null, 'helper', at('helper(item)')]);
    });

    it(`records method calls on ${c.self} with the receiver as written`, () => {
      expect(calls(load())).toContainEqual(['method', c.self, 'validate', at(`${c.self}.validate(item)`)]);
    });

    it('records await on a method call on a field, keeping the receiver', () => {
      expect(calls(load())).toContainEqual(['await', `${c.self}.${c.field}`, 'find', at(`.${c.field}.find(id)`)]);
    });

    it(`records instantiation as ${c.instantiate}`, () => {
      const name = c.language === 'tsx' ? 'Model' : 'Item';
      const line = at(c.language === 'python' ? 'return Item(item)' : `new ${name}(item)`);
      expect(calls(load())).toContainEqual([c.instantiate, null, name, line]);
    });

    it('records method calls on other receivers (console / builtins) and keeps calls in document order', () => {
      const validate = calls(s[`${c.cls}.validate`]);
      if (c.language === 'python') expect(validate).toEqual([['call', null, 'print', at('print(item)')]]);
      else expect(validate).toEqual([['method', 'console', 'log', at('console.log(item)')]]);
      const lines = load().calls.map((x) => x.line);
      expect(lines).toEqual([...lines].sort((a, b) => a - b));
    });

    it('records the calls in a constructor against the constructor', () => {
      const ctor = s[`${c.cls}.${c.ctor}`];
      expect(Array.isArray(ctor.calls)).toBe(true);
      if (c.language === 'python') expect(calls(ctor)).toEqual([['call', null, 'make_repo', at('make_repo(repo)')]]);
      else if (c.language === 'typescript') expect(calls(ctor)).toEqual([['call', null, 'super_init', at('super_init()')]]);
      else expect(calls(ctor)).toEqual([]);
    });

    it('records recursion as a call to the function itself', () => {
      expect(calls(s.factorial)).toEqual([['call', null, 'factorial', at('factorial(n - 1)')]]);
    });

    it('records calls inside a nested function against the nested function, not the outer one', () => {
      expect(calls(s['outer.inner'])).toEqual([['call', null, 'compute', at('compute()')]]);
      expect(calls(s.outer)).toEqual([['call', null, 'inner', at('return inner()')]]);
    });

    it('skips module-level calls (no file-level caller)', () => {
      const all = symbols.flatMap((x) => x.calls ?? []);
      expect(all.map((x) => x.calleeName)).toContain('helper');
      expect(all.map((x) => x.calleeName)).not.toContain('setup');
      expect(all.map((x) => x.calleeName)).not.toContain('require');
    });

    it('gives non-function symbols an empty call list', () => {
      for (const sym of symbols) {
        expect(Array.isArray(sym.calls)).toBe(true);
        if (!['function', 'method', 'property'].includes(sym.kind)) expect(sym.calls ?? []).toEqual([]);
      }
    });
  });
}

describe('call sites · TSX specifics', () => {
  it('records calls inside JSX expressions, but not JSX elements', () => {
    const text = read('calls.tsx');
    const s = byName(parse('tsx', text));
    const load = calls(s['Panel.load']);
    expect(load).toContainEqual(['call', null, 'format', lineOf(text, 'format(item)')]);
    expect(load.map((x) => x[2])).not.toContain('div');
  });
});

describe('call sites · edge cases', () => {
  it('records new with a qualified constructor, super calls and optional-chained calls (TS)', () => {
    const text = [
      'class A extends B {',
      '  constructor() {',
      '    super();',
      '    const x = new ns.Thing();',
      '    this.cb?.();',
      '    obj?.run();',
      '    await_like();',
      '    super.init();',
      '  }',
      '}',
    ].join('\n');
    const s = byName(parse('typescript', text));
    expect(calls(s['A.constructor'])).toEqual([
      ['call', null, 'super', 3],
      ['new', 'ns', 'Thing', 4],
      ['method', 'this', 'cb', 5],
      ['method', 'obj', 'run', 6],
      ['call', null, 'await_like', 7],
      ['method', 'super', 'init', 8],
    ]);
  });

  it('skips calls whose callee has no name (IIFE, call results, subscripts)', () => {
    const text = ['function f() {', '  (function () {})();', '  g()();', '  h[0]();', '}'].join('\n');
    const s = byName(parse('javascript', text));
    // g() is still a call; the outer call of its result and h[0]() are not recorded
    expect(calls(s.f)).toEqual([['call', null, 'g', 3]]);
  });

  it('records calls in arrow callbacks against the enclosing function, and calls in arrow-function variables against them', () => {
    const text = ['const run = () => {', '  items.forEach((i) => use(i));', '};'].join('\n');
    const s = byName(parse('javascript', text));
    expect(calls(s.run)).toEqual([
      ['method', 'items', 'forEach', 2],
      ['call', null, 'use', 2],
    ]);
  });

  it('Python: super().m(), cls calls, decorators on methods are not calls of the method, chained receivers', () => {
    const text = [
      'class A(B):',
      '    @decorate(1)',
      '    def m(self):',
      '        super().m()',
      '        self.a.b.c()',
      '        return [f(x) for x in xs]',
      '',
      '    @classmethod',
      '    def make(cls):',
      '        return cls()',
    ].join('\n');
    const s = byName(parse('python', text));
    expect(calls(s['A.m'])).toEqual([
      ['call', null, 'super', 4],
      ['method', 'super()', 'm', 4],
      ['method', 'self.a.b', 'c', 5],
      ['call', null, 'f', 6],
    ]);
    expect(calls(s['A.make'])).toEqual([['call', null, 'cls', 10]]);
  });
});
