// Call sites for Java, C#, Go and Rust (CALLG-002, epic 19 FR-128): fixtures in
// tests/fixtures/parse/calls/. Same record and kinds as CALLG-001
// ({ calleeName, receiver, kind, line }, kind call | method | new | await):
// constructor calls (and Go / Rust struct literals) are `new`; method calls and
// static / qualified / path calls are `method` and keep the qualifier as the
// receiver (`Objects.hash` → Objects, `fmt.Println` → fmt, `Item::key_for` → Item).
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
  grammars = await loadGrammars({ languages: ['java', 'c_sharp', 'go', 'rust'] });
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
const allCallees = (symbols) => symbols.flatMap((x) => x.calls ?? []).map((x) => x.calleeName);

/** Shared checks: calls only on function-like symbols, document order. */
function sharedChecks(getSymbols) {
  it('gives non-function symbols an empty call list and keeps calls in document order', () => {
    for (const sym of getSymbols()) {
      expect(Array.isArray(sym.calls)).toBe(true);
      if (!['function', 'method', 'property'].includes(sym.kind)) expect(sym.calls).toEqual([]);
      const lines = sym.calls.map((x) => x.line);
      expect(lines).toEqual([...lines].sort((a, b) => a - b));
    }
  });
}

describe('call sites · java', () => {
  const text = read('Calls.java');
  const at = (needle) => lineOf(text, needle);
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('java', text);
    s = byName(symbols);
  });

  it('records plain, method-on-typed-field, static, qualified and constructor calls', () => {
    expect(calls(s['Service.load'])).toEqual([
      ['method', 'this.repo', 'find', at('this.repo.find(id)')],
      ['method', 'repo', 'save', at('repo.save(item)')],
      ['call', null, 'validate', at('validate(item);')],
      ['method', 'Objects', 'hash', at('Objects.hash(id)')],
      ['method', 'java.util.Objects', 'toString', at('java.util.Objects.toString(item)')],
      ['new', 'app.model', 'Model', at('new app.model.Model<String>()')],
      ['new', null, 'Item', at('new Item(item)')],
    ]);
  });

  it('keeps the qualifier of a static call on a field (System.out.println)', () => {
    expect(calls(s['Service.validate'])).toEqual([['method', 'System.out', 'println', at('System.out.println(item)')]]);
  });

  it('records super(...) in a constructor as a call of super, and skips field initialisers', () => {
    expect(calls(s['Service.Service'])).toEqual([['call', null, 'super', at('super();')]]);
    expect(allCallees(symbols)).not.toContain('Cache');
  });

  it('records recursion as a call to the method itself', () => {
    expect(calls(s['Service.factorial'])).toEqual([['call', null, 'factorial', at('factorial(n - 1)')]]);
  });

  it('records lambda calls against the enclosing method and anonymous-class methods against themselves', () => {
    expect(calls(s['Service.each'])).toEqual([
      ['method', 'items', 'forEach', at('items.forEach')],
      ['call', null, 'process', at('process(i)')],
      ['new', null, 'Runnable', at('new Runnable()')],
    ]);
    expect(calls(s['Service.each.run'])).toEqual([['call', null, 'compute', at('compute();')]]);
  });

  sharedChecks(() => symbols);
});

describe('call sites · c_sharp', () => {
  const text = read('Calls.cs');
  const at = (needle) => lineOf(text, needle);
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('c_sharp', text);
    s = byName(symbols);
  });

  it('records await, method-on-typed-field, plain, static, qualified and constructor calls', () => {
    expect(calls(s['App.Service.Load'])).toEqual([
      ['await', '_repo', 'FindAsync', at('_repo.FindAsync(id)')],
      ['method', 'this._repo', 'Save', at('this._repo.Save(item)')],
      ['call', null, 'Validate', at('Validate(item);')],
      ['method', 'Helper', 'Hash', at('Helper.Hash(id)')],
      ['method', 'System.Console', 'WriteLine', at('System.Console.WriteLine(item)')],
      ['new', 'Models', 'Model', at('new Models.Model<string>()')],
      ['new', null, 'Item', at('new Item(item)')],
    ]);
    expect(calls(s['App.Service.Validate'])).toEqual([['method', 'Console', 'WriteLine', at('    Console.WriteLine(item)')]]);
  });

  it('records a base(...) constructor initialiser as a call of base, and skips field initialisers', () => {
    expect(calls(s['App.Service.Service'])).toEqual([['call', null, 'base', at(': base(repo)')]]);
    expect(allCallees(symbols)).not.toContain('Cache');
  });

  it('records calls in an expression-bodied property against the property', () => {
    const line = at('public string Name =>');
    expect(calls(s['App.Service.Name'])).toEqual([
      ['call', null, 'Format', line],
      ['method', '_repo', 'Name', line],
    ]);
  });

  it('records recursion as a call to the method itself', () => {
    expect(calls(s['App.Service.Factorial'])).toEqual([['call', null, 'Factorial', at('Factorial(n - 1)')]]);
  });

  it('records lambda calls against the method and local-function calls against the local function', () => {
    expect(calls(s['App.Service.Each'])).toEqual([
      ['method', 'items', 'ForEach', at('items.ForEach')],
      ['call', null, 'Process', at('Process(i)')],
      ['call', null, 'Local', at('Local();')],
    ]);
    expect(calls(s['App.Service.Each.Local'])).toEqual([['call', null, 'Compute', at('Compute()')]]);
  });

  sharedChecks(() => symbols);
});

describe('call sites · go', () => {
  const text = read('calls.go');
  const at = (needle) => lineOf(text, needle);
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('go', text);
    s = byName(symbols);
  });

  it('records method calls on typed fields, package-qualified calls and struct literals as new', () => {
    expect(calls(s['Service.Load'])).toEqual([
      ['method', 's.repo', 'Find', at('s.repo.Find(id)')],
      ['method', 'fmt', 'Errorf', at('fmt.Errorf')],
      ['method', 's', 'validate', at('s.validate(item)')],
      ['call', null, 'helper', at('helper(item)')],
      ['method', 'strings', 'ToUpper', at('strings.ToUpper(id)')],
      ['new', 'models', 'Config', at('models.Config{')],
      ['new', null, 'Item', at('&Item{ID: id}')],
    ]);
    expect(calls(s['Service.validate'])).toEqual([['method', 'fmt', 'Println', at('fmt.Println(item)')]]);
  });

  it('records a constructor function`s struct literal as new', () => {
    expect(calls(s.NewService)).toEqual([['new', null, 'Service', at('&Service{repo: repo}')]]);
  });

  it('records recursion as a call to the function itself', () => {
    expect(calls(s.factorial)).toEqual([['call', null, 'factorial', at('factorial(n-1)')]]);
  });

  it('records calls in function literals against the enclosing function; skips unnamed callees and slice literals', () => {
    expect(calls(s.each)).toEqual([['call', null, 'process', at('process(i)')]]);
  });

  it('skips package-level calls (no caller)', () => {
    expect(allCallees(symbols)).not.toContain('NewService');
  });

  sharedChecks(() => symbols);
});

describe('call sites · rust', () => {
  const text = read('calls.rs');
  const at = (needle) => lineOf(text, needle);
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('rust', text);
    s = byName(symbols);
  });

  it('records await on a field method, path calls with their path, and struct literals as new; macros are not calls', () => {
    expect(calls(s['Service.load'])).toEqual([
      ['await', 'self.repo', 'find', at('self.repo.find(id)')],
      ['method', 'self', 'validate', at('self.validate(&item)')],
      ['call', null, 'helper', at('helper(&item)')],
      ['method', 'Item', 'key_for', at('Item::key_for(id)')],
      ['method', 'crate::config', 'load', at('crate::config::load()')],
      ['method', 'Vec::<i32>', 'new', at('Vec::<i32>::new()')],
      ['new', null, 'Item', at('Item { id: key }')],
    ]);
    expect(allCallees(symbols)).not.toContain('println');
  });

  it('records Self:: path calls with the Self qualifier and Self { } as new', () => {
    expect(calls(s['Service.validate'])).toEqual([['method', 'Self', 'check', at('Self::check(item)')]]);
    expect(calls(s['Service.new'])).toEqual([['new', null, 'Self', at('Self { repo }')]]);
  });

  it('records recursion as a call to the function itself', () => {
    expect(calls(s.factorial)).toEqual([['call', null, 'factorial', at('factorial(n - 1)')]]);
  });

  it('records closure calls against the enclosing function, chained receivers and qualified struct literals', () => {
    expect(calls(s.each)).toEqual([
      ['method', 'items', 'iter', at('items.iter()')],
      ['method', 'items.iter()', 'for_each', at('for_each')],
      ['call', null, 'process', at('process(i)')],
      ['new', 'models', 'Point', at('models::Point')],
    ]);
  });

  sharedChecks(() => symbols);
});
