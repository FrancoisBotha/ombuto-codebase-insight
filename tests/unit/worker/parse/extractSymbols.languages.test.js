// Symbol and function extraction for Java, C#, Go, Rust and SQL (FNCPX-002,
// FR-011): one fixture per language in tests/fixtures/parse/ with
// hand-computed symbols, decision points, nesting and SonarSource cognitive
// complexity, plus micro-cases for the language-specific rules (Go
// select/switch cases, Rust match arms and `?`, C#/Java switch expressions and
// catch clauses) and the parse-error contract.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACTORS, EXTRACTOR_LANGUAGES } from '../../../../src/worker/parse/languages/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const LANGS = ['java', 'c_sharp', 'go', 'rust', 'sql'];

/** 1-based line of the first line containing `needle`. */
function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: LANGS });
});

const parse = (language, text) => extractSource({ language, text, grammars });
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const fnOf = (language, text, name) => {
  const r = parse(language, text);
  expect(r.status, r.error ?? '').toBe('parsed');
  const fns = r.symbols.filter((s) => s.metrics && (!name || s.name === name));
  expect(fns.length).toBeGreaterThan(0);
  return fns[0].metrics;
};
const zero = (paramCount, lineCount) => ({ paramCount, lineCount, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });

describe('extractSymbols · Java, C#, Go, Rust and SQL specs are registered and documented', () => {
  it('registers an extractor for every vendored grammar', () => {
    for (const lang of LANGS) expect(EXTRACTORS[lang], lang).toBeDefined();
    // ruby since RUBY-002, c since CCPP-002 and cpp since CCPP-003 (their specs
    // have their own tests, extractSymbols.ruby.test.js, extractSymbols.c.test.js
    // and extractSymbols.cpp.test.js)
    expect([...EXTRACTOR_LANGUAGES].sort()).toEqual(['c', 'c_sharp', 'cpp', 'go', 'java', 'javascript', 'python', 'ruby', 'rust', 'sql', 'tsx', 'typescript']);
  });

  it('each spec documents its decision-point node list with the language specifics', () => {
    for (const lang of LANGS) {
      const dp = EXTRACTORS[lang].decisionPoints;
      expect(Array.isArray(dp.nodeTypes), lang).toBe(true);
      expect(dp.nodeTypes.length, lang).toBeGreaterThan(2);
      expect(Array.isArray(dp.binaryOperators), lang).toBe(true);
    }
    expect(EXTRACTORS.java.decisionPoints.nodeTypes).toEqual(expect.arrayContaining(['switch_label', 'catch_clause', 'ternary_expression']));
    expect(EXTRACTORS.c_sharp.decisionPoints.nodeTypes).toEqual(
      expect.arrayContaining(['switch_section', 'switch_expression_arm', 'catch_clause', 'catch_filter_clause', 'conditional_expression']),
    );
    expect(EXTRACTORS.go.decisionPoints.nodeTypes).toEqual(expect.arrayContaining(['expression_case', 'type_case', 'communication_case']));
    expect(EXTRACTORS.rust.decisionPoints.nodeTypes).toEqual(expect.arrayContaining(['match_arm', 'try_expression', 'loop_expression']));
    expect(EXTRACTORS.sql.decisionPoints.nodeTypes).toEqual(expect.arrayContaining(['keyword_when']));
    expect(EXTRACTORS.sql.decisionPoints.binaryOperators).toEqual(expect.arrayContaining(['keyword_and', 'keyword_or']));
  });
});

describe('extractSymbols · Java fixture', () => {
  const text = read('sample.java');
  let result;
  beforeAll(() => {
    result = parse('java', text);
  });

  it('lists classes, interfaces, enums, records, methods and constructors with export and doc flags', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(
      // fields (Counter.count, the record components Point.x / Point.y) since CDIAG-004
      ['Counter', 'Counter.count', 'Counter.add', 'Counter.kind', 'Counter.loop', 'Counter.Counter', 'Counter.area', 'Shape', 'Mode', 'Point', 'Point.x', 'Point.y'].sort(),
    );
    expect(s.Counter).toMatchObject({ kind: 'class', isExported: true, hasDoc: true, parentIndex: null, metrics: null });
    expect(s['Counter.add']).toMatchObject({ kind: 'method', name: 'add', isExported: true, hasDoc: true });
    expect(result.symbols[s['Counter.add'].parentIndex].name).toBe('Counter');
    expect(s['Counter.kind']).toMatchObject({ kind: 'method', isExported: false, hasDoc: false });
    expect(s['Counter.Counter']).toMatchObject({ kind: 'method', isExported: false });
    expect(s['Counter.area']).toMatchObject({ kind: 'method', isExported: true });
    expect(s.Shape).toMatchObject({ kind: 'interface', isExported: false, metrics: null });
    expect(s.Mode).toMatchObject({ kind: 'enum', isExported: false });
    expect(s.Point).toMatchObject({ kind: 'class', isExported: false });
  });

  it('records 1-based inclusive line ranges', () => {
    const s = byName(result.symbols);
    expect(s.Counter).toMatchObject({ startLine: lineOf(text, 'public class Counter'), endLine: lineOf(text, 'interface Shape') - 2 });
    expect(s['Counter.add']).toMatchObject({ startLine: lineOf(text, 'public int add'), endLine: lineOf(text, 'public int add') + 11 });
    expect(s.Mode).toMatchObject({ startLine: lineOf(text, 'enum Mode'), endLine: lineOf(text, 'enum Mode') });
  });

  it('computes metrics: if/else-if/else, switch expression with arrow cases, labelled break, multi-catch and recursion', () => {
    const s = byName(result.symbols);
    // if(+1) with `a && b || c` (+1 +1) → for(+2); else if(+1 flat); else(+1 flat)
    expect(s['Counter.add'].metrics).toEqual({ paramCount: 2, lineCount: 12, decisionPoints: 5, maxNesting: 2, nestingWeight: 6, cognitive: 7 });
    // switch(+1, once) with two case labels (decisions only) → ternary(+2) in the default rule
    expect(s['Counter.kind'].metrics).toEqual({ paramCount: 1, lineCount: 7, decisionPoints: 3, maxNesting: 2, nestingWeight: 6, cognitive: 3 });
    // for(+1) → while(+2) → if(+3), break outer(+1 flat), loop(xs) recursion(+1), catch(+1)
    expect(s['Counter.loop'].metrics).toEqual({ paramCount: 1, lineCount: 14, decisionPoints: 4, maxNesting: 3, nestingWeight: 7, cognitive: 9 });
    expect(s['Counter.Counter'].metrics).toEqual(zero(0, 1));
    expect(s['Counter.area'].metrics).toEqual(zero(0, 1));
  });
});

describe('extractSymbols · C# fixture', () => {
  const text = read('sample.cs');
  let result;
  beforeAll(() => {
    result = parse('c_sharp', text);
  });

  it('lists the namespace, classes, interfaces, structs, enums, records, methods and constructors', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(
      [
        'Demo',
        'Demo.Counter',
        'Demo.Counter.count', // fields and properties since CDIAG-004
        'Demo.Counter.Count',
        'Demo.Counter.Add',
        'Demo.Counter.Kind',
        'Demo.Counter.Loop',
        'Demo.Counter.Counter',
        'Demo.Counter.Area',
        'Demo.IShape',
        'Demo.Point',
        'Demo.Point.X',
        'Demo.Mode',
        'Demo.Rec',
        'Demo.Rec.X',
      ].sort(),
    );
    expect(s.Demo).toMatchObject({ kind: 'module', name: 'Demo', parentIndex: null, metrics: null });
    expect(s['Demo.Counter']).toMatchObject({ kind: 'class', name: 'Counter', isExported: true, hasDoc: true });
    expect(result.symbols[s['Demo.Counter'].parentIndex].name).toBe('Demo');
    expect(s['Demo.Counter.Add']).toMatchObject({ kind: 'method', name: 'Add', isExported: true, hasDoc: true });
    expect(s['Demo.Counter.Kind']).toMatchObject({ kind: 'method', isExported: false, hasDoc: false });
    expect(s['Demo.Counter.Counter']).toMatchObject({ kind: 'method', isExported: true });
    expect(s['Demo.IShape']).toMatchObject({ kind: 'interface', isExported: true });
    expect(s['Demo.Point']).toMatchObject({ kind: 'struct', isExported: true });
    expect(s['Demo.Mode']).toMatchObject({ kind: 'enum', isExported: false });
    expect(s['Demo.Rec']).toMatchObject({ kind: 'class', isExported: true });
    expect(s['Demo.Counter.Add']).toMatchObject({ startLine: lineOf(text, 'public int Add'), endLine: lineOf(text, 'public int Add') + 18 });
  });

  it('computes metrics: switch expression arms with `when`, catch filter, goto, lambda nesting and ??', () => {
    const s = byName(result.symbols);
    expect(s['Demo.Counter.Add'].metrics).toEqual({ paramCount: 2, lineCount: 19, decisionPoints: 5, maxNesting: 2, nestingWeight: 6, cognitive: 7 });
    // switch expression (+1 once); arms `1`, `2 or 3`, `_ when` are decisions, the `when` guard one more, `_` none
    expect(s['Demo.Counter.Kind'].metrics).toEqual({ paramCount: 1, lineCount: 7, decisionPoints: 4, maxNesting: 1, nestingWeight: 8, cognitive: 1 });
    // foreach(+1) → while(+2) → if(+3), goto(+1 flat), Loop(xs) recursion(+1), catch(+1) with filter (decision only),
    // bare catch(+1), lambda nests → ternary(+2), `??` is a decision point only
    expect(s['Demo.Counter.Loop'].metrics).toEqual({ paramCount: 1, lineCount: 28, decisionPoints: 8, maxNesting: 3, nestingWeight: 11, cognitive: 12 });
    expect(s['Demo.Counter.Counter'].metrics).toEqual(zero(0, 1));
    expect(s['Demo.Counter.Area'].metrics).toEqual(zero(0, 1));
  });
});

describe('extractSymbols · Go fixture', () => {
  const text = read('sample.go');
  let result;
  beforeAll(() => {
    result = parse('go', text);
  });

  it('lists interfaces, structs, type aliases, package-level const/var, functions and receiver methods', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
    const s = byName(result.symbols);
    // interface methods and struct fields since CDIAG-004
    expect(Object.keys(s).sort()).toEqual(['Shape', 'Shape.Area', 'Point', 'Point.X', 'Point.Y', 'ID', 'Max', 'count', 'Add', 'Point.Scale', 'loop'].sort());
    expect(s.Shape).toMatchObject({ kind: 'interface', isExported: true, hasDoc: true, metrics: null });
    expect(s.Point).toMatchObject({ kind: 'struct', isExported: true, hasDoc: true });
    expect(s.ID).toMatchObject({ kind: 'type', isExported: true, hasDoc: false });
    expect(s.Max).toMatchObject({ kind: 'variable', isExported: true });
    expect(s.count).toMatchObject({ kind: 'variable', isExported: false });
    expect(s.Add).toMatchObject({ kind: 'function', isExported: true, hasDoc: true, startLine: lineOf(text, 'func Add'), endLine: lineOf(text, 'func Add') + 11 });
    expect(s['Point.Scale']).toMatchObject({ kind: 'method', name: 'Scale', isExported: true, hasDoc: true, parentIndex: null });
    expect(s.loop).toMatchObject({ kind: 'function', isExported: false, hasDoc: false });
  });

  it('computes metrics: switch/select cases, labelled break/continue, func literal nesting and receiver recursion', () => {
    const s = byName(result.symbols);
    expect(s.Add.metrics).toEqual({ paramCount: 2, lineCount: 12, decisionPoints: 5, maxNesting: 2, nestingWeight: 6, cognitive: 7 });
    // switch(+1 once) with one case (decision), for(+1), p.Scale(...) recursion(+1)
    expect(s['Point.Scale'].metrics).toEqual({ paramCount: 1, lineCount: 12, decisionPoints: 2, maxNesting: 1, nestingWeight: 3, cognitive: 3 });
    // for(+1) → select(+2) with one comm case (decision), break outer(+1), if(+2), continue outer(+1), func literal nests → if(+3)
    expect(s.loop.metrics).toEqual({ paramCount: 2, lineCount: 21, decisionPoints: 4, maxNesting: 2, nestingWeight: 8, cognitive: 10 });
  });
});

describe('extractSymbols · Rust fixture', () => {
  const text = read('sample.rs');
  let result;
  beforeAll(() => {
    result = parse('rust', text);
  });

  it('lists structs, enums, traits, type aliases, const/static, modules, functions and impl/trait methods', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(
      // struct fields Point.x / Point.y since CDIAG-004
      ['Point', 'Point.x', 'Point.y', 'Mode', 'Shape', 'Shape.describe', 'Id', 'MAX', 'COUNT', 'inner', 'inner.hidden', 'add', 'Point.new', 'Point.kind', 'Point.area', 'read'].sort(),
    );
    expect(s.Point).toMatchObject({ kind: 'struct', isExported: true, hasDoc: true, metrics: null });
    expect(s.Mode).toMatchObject({ kind: 'enum', isExported: true, hasDoc: false });
    expect(s.Shape).toMatchObject({ kind: 'interface', isExported: true });
    expect(s['Shape.describe']).toMatchObject({ kind: 'method', isExported: true });
    expect(result.symbols[s['Shape.describe'].parentIndex].name).toBe('Shape');
    expect(s.Id).toMatchObject({ kind: 'type', isExported: false });
    expect(s.MAX).toMatchObject({ kind: 'variable', isExported: true });
    expect(s.COUNT).toMatchObject({ kind: 'variable', isExported: false });
    expect(s.inner).toMatchObject({ kind: 'module', isExported: true });
    expect(s['inner.hidden']).toMatchObject({ kind: 'function', isExported: true });
    expect(s.add).toMatchObject({ kind: 'function', isExported: true, hasDoc: true, startLine: lineOf(text, 'pub fn add'), endLine: lineOf(text, 'pub fn add') + 11 });
    expect(s['Point.new']).toMatchObject({ kind: 'method', name: 'new', isExported: true, parentIndex: null });
    expect(s['Point.kind']).toMatchObject({ kind: 'method', isExported: false });
    expect(s['Point.area']).toMatchObject({ kind: 'method', isExported: true });
    expect(s.read).toMatchObject({ kind: 'function', isExported: false, hasDoc: false });
  });

  it('computes metrics: match arms and guards, `?`, labelled break, closure nesting and recursion', () => {
    const s = byName(result.symbols);
    expect(s.add.metrics).toEqual({ paramCount: 2, lineCount: 12, decisionPoints: 5, maxNesting: 2, nestingWeight: 6, cognitive: 7 });
    // `self` is not a parameter; if(+1), else(+1 flat)
    expect(s['Shape.describe'].metrics).toEqual({ paramCount: 0, lineCount: 3, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 2 });
    expect(s['Point.new'].metrics).toEqual(zero(1, 3));
    // match(+1 once); arms `Some(1) | Some(2)`, `Some(v) if`, `None` are decisions, the guard one more, `_` none
    expect(s['Point.kind'].metrics).toEqual({ paramCount: 1, lineCount: 8, decisionPoints: 4, maxNesting: 1, nestingWeight: 8, cognitive: 1 });
    expect(s['Point.area'].metrics).toEqual(zero(0, 3));
    // `?` (decision only), loop(+1) → while(+2) → if(+3), break 'outer(+1), closure nests → if(+3) else(+1), read(path) recursion(+1)
    expect(s.read.metrics).toEqual({ paramCount: 1, lineCount: 16, decisionPoints: 5, maxNesting: 3, nestingWeight: 9, cognitive: 12 });
    expect(s['inner.hidden'].metrics).toEqual(zero(0, 1));
  });
});

describe('extractSymbols · SQL fixture', () => {
  const text = read('sample.sql');
  let result;
  beforeAll(() => {
    result = parse('sql', text);
  });

  it('yields symbols for tables, views and routines; functions and procedures carry metrics', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
    const s = byName(result.symbols);
    expect(Object.keys(s).sort()).toEqual(['users', 'active_users', 'top_users', 'classify', 'cleanup'].sort());
    expect(s.users).toMatchObject({ kind: 'table', isExported: true, hasDoc: true, metrics: null, startLine: lineOf(text, 'CREATE TABLE users'), endLine: lineOf(text, 'CREATE TABLE users') + 4 });
    expect(s.active_users).toMatchObject({ kind: 'view', hasDoc: true, metrics: null });
    expect(s.top_users).toMatchObject({ kind: 'view', hasDoc: false });
    expect(s.classify).toMatchObject({ kind: 'function', isExported: true, hasDoc: false, startLine: lineOf(text, 'CREATE FUNCTION classify') });
    expect(s.cleanup).toMatchObject({ kind: 'function', startLine: lineOf(text, 'CREATE PROCEDURE cleanup') });
    // CASE(+1) with two WHEN arms (decisions), `a AND b OR c` (+1 +1), ELSE(+1 flat)
    expect(s.classify.metrics).toEqual({ paramCount: 2, lineCount: 7, decisionPoints: 4, maxNesting: 1, nestingWeight: 8, cognitive: 4 });
    expect(s.cleanup.metrics).toEqual(zero(0, 3));
  });
});

describe('extractSymbols · language-specific cognitive rules', () => {
  it('Java: switch statement cases are decisions, the switch is one structural increment, else-if stays flat', () => {
    const src = `class A { int f(int x, boolean a, boolean b) {
      switch (x) {                 // +1
        case 1: return 1;          // decision
        case 2: if (a) return 2;   // decision, if +2
        default: break;
      }
      if (a) return 3; else if (b) return 4; else return 5;  // +1, +1, +1
      return 0;
    } }`;
    expect(fnOf('java', src)).toMatchObject({ decisionPoints: 5, maxNesting: 2, cognitive: 6 });
  });

  it('Java and C#: each catch clause is a structural increment; a C# catch filter is a decision point only', () => {
    const java = `class A { void f() { try { g(); } catch (A e) { h(); } catch (B e) { if (x) h(); } finally { k(); } } }`;
    expect(fnOf('java', java)).toMatchObject({ decisionPoints: 3, maxNesting: 2, cognitive: 4 });
    const cs = `class A { void F() { try { G(); } catch (A e) when (x > 1) { H(); } catch (B e) { if (x) H(); } finally { K(); } } }`;
    expect(fnOf('c_sharp', cs)).toMatchObject({ decisionPoints: 4, maxNesting: 2, cognitive: 4 });
  });

  it('C#: switch expression arms count once each, discard arm not at all; local functions nest', () => {
    const src = `class A { int F(int n) {
      int Inner(int q) => q switch { 1 => 1, 2 => n > 0 ? 2 : 3, _ => 0 };  // switch +2 (in local fn), ternary +3
      return Inner(n);
    } }`;
    expect(fnOf('c_sharp', src, 'F')).toMatchObject({ decisionPoints: 3, cognitive: 5 });
    expect(fnOf('c_sharp', src, 'Inner')).toMatchObject({ decisionPoints: 3, cognitive: 3 });
  });

  it('Go: switch, type switch and select are one increment each; every non-default case is a decision', () => {
    const src = `package m
func f(x any, ch chan int) {
	switch v := x.(type) {   // +1
	case int:                // decision
		_ = v
	case string:             // decision
		_ = v
	default:
	}
	select {                 // +1
	case <-ch:               // decision
	default:
	}
	for i := 0; i < 3 && x != nil; i++ {  // +1, && +1
	}
}`;
    expect(fnOf('go', src)).toMatchObject({ decisionPoints: 5, maxNesting: 1, nestingWeight: 8, cognitive: 4 });
  });

  it('Rust: `?` and match arms are decisions without a cognitive increment; `if let` / `while let` are structural', () => {
    const src = `fn f(x: Option<i32>) -> Result<i32, ()> {
      let v = g()?;                        // decision
      if let Some(a) = x { h(a)?; }        // +1, decision ×2
      while let Some(b) = next() { }       // +1
      match v { 1 => 1, 2 | 3 => 2, _ => 0 };  // +1, 2 decisions
      Ok(v)
    }`;
    expect(fnOf('rust', src)).toMatchObject({ decisionPoints: 6, maxNesting: 1, cognitive: 3 });
  });

  it('Rust: a run of identical boolean operators counts once', () => {
    expect(fnOf('rust', 'fn f(a: bool, b: bool, c: bool) -> bool { a && b && c }').cognitive).toBe(1);
    expect(fnOf('rust', 'fn f(a: bool, b: bool, c: bool) -> bool { a && b || c }').cognitive).toBe(2);
    expect(fnOf('go', 'package m\nfunc f(a, b, c bool) bool { return a && b && c }').cognitive).toBe(1);
    expect(fnOf('java', 'class A { boolean f(boolean a, boolean b, boolean c) { return a && b && c; } }').cognitive).toBe(1);
    expect(fnOf('c_sharp', 'class A { bool F(bool a, bool b, bool c) { return a && b && c; } }').cognitive).toBe(1);
  });

  it('Java, C#, Go and Rust: a direct recursive call adds a flat +1 (this./self./receiver. forms included)', () => {
    expect(fnOf('java', 'class A { int f(int n) { return n == 0 ? 0 : this.f(n - 1) + f(n - 2); } }').cognitive).toBe(3);
    expect(fnOf('c_sharp', 'class A { int F(int n) { return n == 0 ? 0 : this.F(n - 1) + F(n - 2); } }').cognitive).toBe(3);
    expect(fnOf('go', 'package m\ntype T struct{}\nfunc (t *T) f(n int) int { if n == 0 { return 0 }; return t.f(n-1) }').cognitive).toBe(2);
    expect(fnOf('go', 'package m\nfunc f(n int) int { if n == 0 { return 0 }; return f(n-1) }').cognitive).toBe(2);
    expect(fnOf('rust', 'impl T { fn f(&self, n: i32) -> i32 { if n == 0 { 0 } else { self.f(n - 1) + Self::f(self, n - 2) } } }').cognitive).toBe(4);
  });
});

describe('extractSymbols · failure modes for the new languages', () => {
  it('marks a syntactically broken file as error with a line number and no symbols, for every language', () => {
    const broken = {
      java: 'class A { void f( { if { } }',
      c_sharp: 'class A { void F( { if { } }',
      go: read('broken.go'),
      rust: 'fn f( { if { }',
      sql: 'CREATE TABLE (;',
    };
    for (const [lang, text] of Object.entries(broken)) {
      const r = parse(lang, text);
      expect(r.status, lang).toBe('error');
      expect(r.error, lang).toMatch(/syntax error at line \d+/i);
      expect(r.symbols, lang).toEqual([]);
    }
  });

  it('a PL/pgSQL body the vendored SQL grammar cannot parse is an error, not a crash', () => {
    const r = parse('sql', 'CREATE FUNCTION f(n int) RETURNS int AS $$ BEGIN IF n > 0 THEN RETURN 1; END IF; RETURN 0; END; $$ LANGUAGE plpgsql;');
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/syntax error/i);
  });

  it('a missing grammar for one of the new languages is an error naming the language', async () => {
    const partial = await loadGrammars({ languages: ['java'] });
    const r = extractSource({ language: 'rust', text: 'fn f() {}', grammars: partial });
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/rust/);
    expect(extractSource({ language: 'java', text: 'class A {}', grammars: partial }).status).toBe('parsed');
  });

  it('parses an empty file as parsed with no symbols', () => {
    for (const lang of LANGS) expect(parse(lang, ''), lang).toEqual({ status: 'parsed', error: null, symbols: [] });
  });
});
