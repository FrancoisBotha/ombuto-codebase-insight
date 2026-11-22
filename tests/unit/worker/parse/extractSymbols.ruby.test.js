// Ruby extraction spec (RUBY-002, FR-179, NFR-061): classes (including
// `class << self`), modules, instance and singleton methods, constants,
// define_method and constant lambdas / procs as functions, nested qualified
// names (`Admin::UsersController#index`, `Billing::Invoice.build`),
// visibility sections / `private :x` / `private def x`, `#` and YARD doc
// blocks, SonarSource cognitive complexity with Ruby's modifier forms,
// rescue clauses and block nesting, and the parse-error contract. Golden
// fixtures: tests/fixtures/parse/sample.rb, ruby/invoice_ext.rb (a reopened
// class) and broken.rb.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACTORS, EXTRACTOR_LANGUAGES } from '../../../../src/worker/parse/languages/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

const parse = (text) => extractSource({ language: 'ruby', text, grammars });
const parsed = (text) => {
  const r = parse(text);
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const byQName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
/** Metrics without lineCount, which the golden test checks against the symbol's lines. */
const shape = (m) => ({ paramCount: m.paramCount, decisionPoints: m.decisionPoints, maxNesting: m.maxNesting, nestingWeight: m.nestingWeight, cognitive: m.cognitive });
const metricsOf = (text, qualifiedName) => {
  const s = byQName(parsed(text).symbols)[qualifiedName];
  expect(s, qualifiedName).toBeDefined();
  expect(s.metrics, qualifiedName).not.toBeNull();
  return shape(s.metrics);
};
const cognitiveOf = (body) => metricsOf(`def f(a, b, c)\n${body}\nend\n`, 'f').cognitive;

describe('Ruby spec · registration (AC 1, 9)', () => {
  it('registers ruby in EXTRACTORS with a documented decision-point list', () => {
    expect(EXTRACTORS.ruby).toBeDefined();
    expect(EXTRACTOR_LANGUAGES).toContain('ruby');
    const dp = EXTRACTORS.ruby.decisionPoints;
    expect(dp.nodeTypes).toEqual(
      expect.arrayContaining(['if', 'unless', 'elsif', 'while', 'until', 'when', 'in_clause', 'conditional', 'rescue', 'if_modifier', 'unless_modifier', 'rescue_modifier']),
    );
    expect(dp.binaryOperators).toEqual(expect.arrayContaining(['&&', '||', 'and', 'or']));
  });

  it('parses Ruby instead of skipping it', () => {
    expect(parse('class A; end\n').status).toBe('parsed');
  });

  it('bumps the extractor version past 16 so existing repos re-extract Ruby', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(17);
  });
});

describe('Ruby spec · golden fixture sample.rb (NFR-061)', () => {
  const text = read('sample.rb');
  let result;
  let s;
  beforeAll(() => {
    result = parse(text);
    s = byQName(result.symbols);
  });

  it('parses the tricky syntax (heredocs incl. two on one line, %w / %i, &., class << self, rescue / ensure / retry)', () => {
    expect(result.status, result.error ?? '').toBe('parsed');
  });

  it('lists modules, classes, class << self, constants, instance and singleton methods with nested qualified names', () => {
    expect(Object.keys(s).sort()).toEqual(
      [
        'Billing',
        'Billing::RATE',
        'Billing::ROUND',
        'Billing::TAGS',
        'Billing::KINDS',
        'Billing::Invoice',
        'Billing::Invoice#total', // attr_reader field (RUBY-005)
        'Billing::Invoice.build',
        '#<Class:Billing::Invoice>',
        'Billing::Invoice.from_json',
        'Billing::Invoice.parse',
        'Billing::Invoice#initialize',
        'Billing::Invoice#sum',
        'Billing::Invoice#kind',
        'Billing::Invoice#shape',
        'Billing::Invoice#render',
        'Billing::Invoice#deliver',
        'Billing::Invoice#ratio',
        'Billing::Invoice#countdown',
        'Billing::Invoice#paid?',
        'Billing::Invoice#compare',
        'Billing::Invoice#secret',
        'Billing::Invoice#visible',
        'Billing::Invoice#tidy',
        'Billing::Invoice#helper',
        'Admin::UsersController',
        'Admin::UsersController#index',
        'top_level',
      ].sort(),
    );
    expect(s.Billing).toMatchObject({ kind: 'module', name: 'Billing', parentIndex: null, metrics: null });
    expect(s['Billing::Invoice']).toMatchObject({ kind: 'class', name: 'Invoice', metrics: null });
    expect(result.symbols[s['Billing::Invoice'].parentIndex].name).toBe('Billing');
    expect(s['#<Class:Billing::Invoice>']).toMatchObject({ kind: 'class', name: 'class << self', metrics: null });
    expect(s['Billing::Invoice.from_json']).toMatchObject({ kind: 'method', name: 'from_json' });
    expect(result.symbols[s['Billing::Invoice.from_json'].parentIndex].qualifiedName).toBe('#<Class:Billing::Invoice>');
    expect(s['Billing::Invoice.build']).toMatchObject({ kind: 'method', name: 'build' });
    expect(s['Billing::RATE']).toMatchObject({ kind: 'variable', name: 'RATE', metrics: null });
    expect(s['Billing::TAGS']).toMatchObject({ kind: 'variable' });
    expect(s['Admin::UsersController']).toMatchObject({ kind: 'class', name: 'UsersController', parentIndex: null });
    expect(s.top_level).toMatchObject({ kind: 'function', parentIndex: null, visibility: null });
  });

  it('counts methods, define_method blocks and constant lambdas as functions; other blocks have no symbol', () => {
    expect(s['Billing::ROUND']).toMatchObject({ kind: 'function', name: 'ROUND' });
    expect(shape(s['Billing::ROUND'].metrics)).toEqual({ paramCount: 1, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });
    expect(s['Billing::Invoice#paid?']).toMatchObject({ kind: 'method', name: 'paid?' });
    const fns = result.symbols.filter((x) => x.metrics);
    expect(fns).toHaveLength(20); // 18 def / def self. methods + define_method + ROUND (top_level included)
    for (const f of fns) expect(f.metrics.lineCount, f.qualifiedName).toBe(f.endLine - f.startLine + 1);
  });

  it('computes Ruby cognitive complexity and decision points', () => {
    const m = (q) => shape(s[q].metrics);
    // modifier if (+1)
    expect(m('Billing::Invoice.build')).toEqual({ paramCount: 1, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // unless modifier (+1); &.each do-block nests: modifier if (+2) with `&&` (+1)
    expect(m('Billing::Invoice.from_json')).toEqual({ paramCount: 2, decisionPoints: 3, maxNesting: 1, nestingWeight: 3, cognitive: 4 });
    // rescue clause (+1)
    expect(m('Billing::Invoice.parse')).toEqual({ paramCount: 1, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // in a block: if (+2) with && (+1), elsif (+1) with an || run (+1), else (+1)
    expect(m('Billing::Invoice#sum')).toEqual({ paramCount: 0, decisionPoints: 5, maxNesting: 1, nestingWeight: 5, cognitive: 6 });
    // case (+1 once), two whens are decisions only, else not counted
    expect(m('Billing::Invoice#kind')).toEqual({ paramCount: 1, decisionPoints: 2, maxNesting: 1, nestingWeight: 4, cognitive: 1 });
    // case-in (+1 once), two in clauses
    expect(m('Billing::Invoice#shape')).toEqual({ paramCount: 1, decisionPoints: 2, maxNesting: 1, nestingWeight: 4, cognitive: 1 });
    // two heredocs on one line: nothing to count
    expect(m('Billing::Invoice#render')).toEqual({ paramCount: 0, decisionPoints: 0, maxNesting: 0, nestingWeight: 0, cognitive: 0 });
    // rescue (+1) → modifier if in it (+2); rescue (+1); ensure and retry not counted
    expect(m('Billing::Invoice#deliver')).toEqual({ paramCount: 1, decisionPoints: 3, maxNesting: 2, nestingWeight: 4, cognitive: 4 });
    // ternary (+1)
    expect(m('Billing::Invoice#ratio')).toEqual({ paramCount: 2, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // modifier if, while and until (+1 each), recursion (+1)
    expect(m('Billing::Invoice#countdown')).toEqual({ paramCount: 1, decisionPoints: 3, maxNesting: 1, nestingWeight: 3, cognitive: 4 });
    // || then a parenthesised && (two runs)
    expect(m('Billing::Invoice#paid?')).toEqual({ paramCount: 1, decisionPoints: 2, maxNesting: 0, nestingWeight: 2, cognitive: 2 });
    expect(m('Admin::UsersController#index')).toEqual({ paramCount: 0, decisionPoints: 1, maxNesting: 1, nestingWeight: 1, cognitive: 1 });
    // `x and y or z`: two runs
    expect(m('top_level')).toEqual({ paramCount: 1, decisionPoints: 2, maxNesting: 0, nestingWeight: 2, cognitive: 2 });
  });

  it('applies visibility sections, private :x, private def x and initialize', () => {
    const vis = (q) => s[q].visibility;
    expect(vis('Billing::Invoice#sum')).toBe('public');
    expect(vis('Billing::Invoice#paid?')).toBe('public');
    expect(vis('Billing::Invoice#compare')).toBe('protected');
    expect(vis('Billing::Invoice#secret')).toBe('private');
    expect(vis('Billing::Invoice#visible')).toBe('public');
    expect(vis('Billing::Invoice#tidy')).toBe('private');
    expect(vis('Billing::Invoice#helper')).toBe('private');
    expect(vis('Billing::Invoice#initialize')).toBe('private');
    expect(vis('Billing::Invoice.build')).toBe('public');
    expect(vis('Billing::Invoice.from_json')).toBe('public');
    expect(vis('Billing::Invoice.parse')).toBe('private');
  });

  it('exports public methods and top-level classes and modules only', () => {
    const exported = Object.values(s)
      .filter((x) => x.isExported)
      .map((x) => x.qualifiedName)
      .sort();
    expect(exported).toEqual(
      [
        'Billing',
        'Admin::UsersController',
        'Billing::Invoice#total', // public attr_reader field (RUBY-005)
        'Billing::Invoice.build',
        'Billing::Invoice.from_json',
        'Billing::Invoice#sum',
        'Billing::Invoice#kind',
        'Billing::Invoice#shape',
        'Billing::Invoice#render',
        'Billing::Invoice#deliver',
        'Billing::Invoice#ratio',
        'Billing::Invoice#countdown',
        'Billing::Invoice#paid?',
        'Billing::Invoice#visible',
        'Admin::UsersController#index',
      ].sort(),
    );
  });

  it('has_doc for contiguous # / YARD blocks directly above, not for the magic comment', () => {
    expect(s.Billing.hasDoc).toBe(true);
    expect(s['Billing::Invoice'].hasDoc).toBe(true);
    expect(s['Billing::Invoice.build'].hasDoc).toBe(true);
    expect(s['Billing::Invoice#sum'].hasDoc).toBe(false);
    expect(s['Billing::RATE'].hasDoc).toBe(false);
  });
});

describe('Ruby spec · reopened classes (AC 3)', () => {
  it('a class reopened in another file gives one symbol in that file, with the same qualified name', () => {
    const r = parsed(read('ruby/invoice_ext.rb'));
    expect(r.symbols.map((x) => x.qualifiedName)).toEqual(['Billing', 'Billing::Invoice', 'Billing::Invoice#reopened_helper']);
    expect(r.symbols.filter((x) => x.qualifiedName === 'Billing::Invoice')).toHaveLength(1);
  });
});

describe('Ruby spec · symbols and qualified names (AC 2, 3, 4)', () => {
  it('nests modules and classes with ::, instance methods with #, singleton methods with .', () => {
    const r = parsed(`module Admin
  class UsersController
    def index; end
    def self.policy; end
    class Nested; end
  end
end
module A::B
  VERSION = "1"
end
`);
    expect(r.symbols.map((x) => x.qualifiedName)).toEqual([
      'Admin',
      'Admin::UsersController',
      'Admin::UsersController#index',
      'Admin::UsersController.policy',
      'Admin::UsersController::Nested',
      'A::B',
      'A::B::VERSION',
    ]);
    const s = byQName(r.symbols);
    expect(s['Admin::UsersController::Nested'].isExported).toBe(false);
    expect(s['A::B']).toMatchObject({ kind: 'module', name: 'B', isExported: true });
  });

  it('def Const.x, define_singleton_method and methods in class << self are singleton methods', () => {
    const r = parsed(`class Foo
  def Foo.make; end
  define_singleton_method(:build) { |x| x }
  class << self
    def create; end
  end
end
`);
    const s = byQName(r.symbols);
    expect(s['Foo.make']).toMatchObject({ kind: 'method', visibility: 'public' });
    expect(s['Foo.build']).toMatchObject({ kind: 'method' });
    expect(s['Foo.build'].metrics.paramCount).toBe(1);
    expect(s['Foo.create']).toMatchObject({ kind: 'method' });
    expect(s['#<Class:Foo>']).toMatchObject({ kind: 'class', isExported: false });
  });

  it('define_method needs a literal name and a block; lambdas / procs need a constant', () => {
    const r = parsed(`class Foo
  define_method("named") do |a, b|
    a + b
  end
  define_method(:"quoted") { 1 }
  define_method(name) { 1 }
  define_method("x#{y}") { 1 }
  HANDLER = lambda do |x| x end
  CALLBACK = proc { |y| y }
  FACTORY = Proc.new { 1 }
  PLAIN = [1, 2].map { |x| x * 2 }
  def go
    helper = ->(x) { x }
    [1].each { |x| helper.(x) }
  end
end
`);
    const s = byQName(r.symbols);
    expect(Object.keys(s).sort()).toEqual(
      ['Foo', 'Foo#named', 'Foo#quoted', 'Foo::HANDLER', 'Foo::CALLBACK', 'Foo::FACTORY', 'Foo::PLAIN', 'Foo#go'].sort(),
    );
    expect(s['Foo#named']).toMatchObject({ kind: 'method' });
    expect(s['Foo#named'].metrics.paramCount).toBe(2);
    for (const q of ['Foo::HANDLER', 'Foo::CALLBACK', 'Foo::FACTORY']) {
      expect(s[q], q).toMatchObject({ kind: 'function' });
      expect(s[q].metrics, q).not.toBeNull();
    }
    expect(s['Foo::PLAIN']).toMatchObject({ kind: 'variable', metrics: null });
  });

  it('Foo::BAR = 1 is a constant named BAR', () => {
    const s = byQName(parsed('module M\n  Foo::BAR = 1\nend\n').symbols);
    expect(s['M::Foo::BAR']).toMatchObject({ kind: 'variable', name: 'BAR' });
  });
});

describe('Ruby spec · cognitive complexity (AC 5)', () => {
  it('counts if / unless / while / until / for and their modifier forms with nesting', () => {
    expect(cognitiveOf('  if a\n    b while c\n  end')).toBe(3); // if +1, while modifier +2
    expect(cognitiveOf('  unless a\n    until b do end\n  end')).toBe(3);
    expect(cognitiveOf('  for x in a do\n    b unless c\n  end')).toBe(3);
    expect(cognitiveOf('  a if b\n  c unless b')).toBe(2);
  });

  it('counts else on if / unless, elsif flat, not else on case', () => {
    expect(cognitiveOf('  unless a then b else c end')).toBe(2);
    expect(cognitiveOf('  if a then b elsif c then d elsif e then f else g end')).toBe(4);
    expect(cognitiveOf('  case a\n  when 1 then b\n  else c\n  end')).toBe(1);
  });

  it('counts rescue clauses and the rescue modifier, not ensure or retry', () => {
    expect(cognitiveOf('  begin\n    a\n  rescue A\n    retry\n  rescue B\n    b\n  ensure\n    c\n  end')).toBe(2);
    expect(cognitiveOf('  a rescue nil')).toBe(1);
    expect(metricsOf('def f\n  a\nrescue\n  b if c\nend\n', 'f').cognitive).toBe(3); // method-level rescue +1, modifier in it +2
  });

  it('counts &&, ||, and, or sequences: one per run of the same operator', () => {
    expect(cognitiveOf('  a && b && c')).toBe(1);
    expect(cognitiveOf('  a && b || c')).toBe(2);
    expect(cognitiveOf('  a and b and c')).toBe(1);
    expect(cognitiveOf('  a && b and c')).toBe(1); // and is &&
    expect(cognitiveOf('  a or !(b or c)')).toBe(2);
    expect(cognitiveOf('  x ||= a')).toBe(0);
  });

  it('nests through blocks and lambdas as for JS callbacks', () => {
    expect(cognitiveOf('  a.each do |x|\n    b.map { |y| y if x }\n  end')).toBe(3); // modifier if at nesting 2
    expect(cognitiveOf('  l = ->(x) { x ? 1 : 2 }')).toBe(2);
    expect(cognitiveOf('  a&.each { |x| x if x }')).toBe(2);
  });

  it('counts direct recursion, with or without self', () => {
    expect(metricsOf('def f(n)\n  f(n - 1)\nend\n', 'f').cognitive).toBe(1);
    expect(metricsOf('class A\n  def g(n)\n    self.g(n)\n  end\nend\n', 'A#g').cognitive).toBe(1);
    expect(metricsOf('class A\n  def g(n)\n    other.g(n)\n  end\nend\n', 'A#g').cognitive).toBe(0);
  });

  it('counts parameters of every kind', () => {
    expect(metricsOf('def f(a, b = 1, *c, d:, e: 2, **f, &g); end\n', 'f').paramCount).toBe(7);
    expect(metricsOf('def f; end\n', 'f').paramCount).toBe(0);
  });
});

describe('Ruby spec · visibility (AC 6)', () => {
  const text = `class A
  def pub; end
  private
  def priv1; end
  def priv2; end
  protected
  def prot; end
  public
  def pub2; end
  def later; end
  def other; end
  private :later, "other"
  protected def prot2; end
  def self.s1; end
  def self.s2; end
  private_class_method :s2
  private_class_method def self.s3; end
  private
  def self.s4; end
end
module M
  def mod_pub; end
end
`;
  let s;
  beforeAll(() => {
    s = byQName(parsed(text).symbols);
  });

  it('applies sections, symbol / string lists and the def-argument form', () => {
    const vis = Object.fromEntries(Object.values(s).filter((x) => x.kind === 'method').map((x) => [x.qualifiedName, x.visibility]));
    expect(vis).toEqual({
      'A#pub': 'public',
      'A#priv1': 'private',
      'A#priv2': 'private',
      'A#prot': 'protected',
      'A#pub2': 'public',
      'A#later': 'private',
      'A#other': 'private',
      'A#prot2': 'protected',
      'A.s1': 'public',
      'A.s2': 'private',
      'A.s3': 'private',
      'A.s4': 'public', // a private section does not cover def self.x
      'M#mod_pub': 'public',
    });
  });

  it('is_exported follows visibility for methods; nested classes and constants are not exported', () => {
    expect(s['A#pub'].isExported).toBe(true);
    expect(s['A#priv1'].isExported).toBe(false);
    expect(s['A#prot'].isExported).toBe(false);
    expect(s['A.s1'].isExported).toBe(true);
    expect(s['A.s2'].isExported).toBe(false);
    expect(s.A.isExported).toBe(true);
    expect(s.M.isExported).toBe(true);
    const r = byQName(parsed('module M\n  X = 1\n  class C; end\nend\ndef top; end\n').symbols);
    expect(r['M::X'].isExported).toBe(false);
    expect(r['M::C'].isExported).toBe(false);
    expect(r.top.isExported).toBe(false);
  });
});

describe('Ruby spec · has_doc (AC 7)', () => {
  const docs = (text) => Object.fromEntries(parsed(text).symbols.map((x) => [x.name, x.hasDoc]));

  it('a contiguous # block or YARD tags directly above; not after a blank line, a trailing comment or only a magic comment', () => {
    const text = `# frozen_string_literal: true
class Magic
  # Plain doc.
  def documented; end

  # @param x [Integer]
  # @return [Integer]
  def yard(x); end

  # Gap below.

  def gap; end
  x = 1 # trailing
  def trailing; end
  def bare; end
  # Doc on a private def.
  private def hidden; end
  # A constant.
  LIMIT = 3
end
=begin
Block doc.
=end
def block_doc; end
`;
    expect(docs(text)).toEqual({
      Magic: false,
      documented: true,
      yard: true,
      gap: false,
      trailing: false,
      bare: false,
      hidden: true,
      LIMIT: true,
      block_doc: true,
    });
  });
});

describe('Ruby spec · parse errors (AC 8)', () => {
  it('a file the grammar cannot parse is an error with no symbols, and never throws', () => {
    const r = parse(read('broken.rb'));
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/syntax error at line \d+/);
    expect(r.symbols).toEqual([]);
  });
});
