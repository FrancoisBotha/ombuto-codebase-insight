// Ruby call sites (RUBY-004, FR-181, NFR-061): golden tests on
// tests/fixtures/parse/calls/calls.rb and the plain gem fixture
// (tests/fixtures/parse/ruby/gem/). Same record and kinds as the other
// languages ({ calleeName, receiver, kind, line }): receiverless calls with or
// without parentheses (a bare name that is not a local variable is a call),
// receiver calls including safe navigation (`a&.b`), `super` in all its forms,
// `send` / `public_send` / `__send__` with a literal name recorded as that
// name, and `Foo.new` recorded as a `new` call to `initialize`.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

/** 1-based line of the first line (from line `after` on) whose trimmed text is `exact`. */
function lineIs(text, exact, after = 1) {
  const lines = text.split('\n');
  for (let i = after - 1; i < lines.length; i++) if (lines[i].trim() === exact) return i + 1;
  throw new Error(`fixture has no line ${JSON.stringify(exact)} after line ${after}`);
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

const parse = (text) => {
  const r = extractSource({ language: 'ruby', text, grammars });
  expect(r.status, r.error).toBe('parsed');
  return r.symbols;
};
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const calls = (sym) => {
  expect(sym, 'symbol exists').toBeTruthy();
  return sym.calls.map((c) => [c.kind, c.receiver, c.calleeName, c.line]);
};

describe('call sites · ruby (calls.rb)', () => {
  const text = read('calls/calls.rb');
  const at = (exact, after) => lineIs(text, exact, after);
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse(text);
    s = byName(symbols);
  });

  it('records calls only on methods and functions, in document order', () => {
    for (const sym of symbols) {
      if (!['function', 'method'].includes(sym.kind)) expect(sym.calls, sym.qualifiedName).toEqual([]);
      const lines = sym.calls.map((c) => c.line);
      expect(lines).toEqual([...lines].sort((a, b) => a - b));
    }
  });

  it('records receiverless calls with and without parentheses, receiver calls and safe navigation', () => {
    const total = at('def total(tax = default_tax)');
    expect(calls(s['Shop::Cart#total']).slice(0, 10)).toEqual([
      ['call', null, 'default_tax', total],
      ['method', '@items', 'each', at('@items.each { |item| sum += item.price }')],
      ['method', 'item', 'price', at('@items.each { |item| sum += item.price }')],
      ['call', null, 'discount', at('discount', total)],
      ['call', null, 'apply', at('apply(sum, tax)')],
      ['call', null, 'apply', at('apply sum, tax')],
      ['method', 'self', 'round', at('self.round sum')],
      ['method', '@items', 'first', at('@items.first&.price')],
      ['method', '@items.first', 'price', at('@items.first&.price')],
      ['method', 'Pricing', 'lookup', at('Pricing.lookup(:standard)')],
    ]);
  });

  it('does not record local variables, parameters, block parameters or pattern bindings as calls', () => {
    const names = (q) => s[q].calls.map((c) => c.calleeName);
    expect(names('Shop::Cart#total')).not.toContain('sum');
    expect(names('Shop::Cart#total')).not.toContain('tax');
    expect(names('Shop::Cart#total')).not.toContain('item');
    expect(names('Shop::Cart#render')).not.toContain('text');
    expect(calls(s['Shop::Cart#checks'])).toEqual([
      ['call', null, 'notify', at('notify if value')],
      ['call', null, 'warn_user', at('warn_user unless value')],
      ['method', 'kind', 'to_s', at('in { kind:, size: } then kind.to_s + size.to_s')],
      ['method', 'size', 'to_s', at('in { kind:, size: } then kind.to_s + size.to_s')],
      ['method', 'JSON', 'parse', at('JSON.parse(value)')],
      ['call', null, 'log', at('log e')],
      ['call', null, 'close', at('close')],
    ]);
  });

  it('records Foo.new, ::Foo.new, self.new and a bare new as `new` calls to initialize', () => {
    expect(calls(s['Shop::Cart#total']).slice(10, 13)).toEqual([
      ['new', 'Shop::Pricing', 'initialize', at('Shop::Pricing.new.rate')],
      ['method', 'Shop::Pricing.new', 'rate', at('Shop::Pricing.new.rate')],
      ['new', '::Pricing', 'initialize', at('::Pricing.new')],
    ]);
    expect(calls(s['Shop::Cart.build'])).toEqual([['new', null, 'initialize', at('new(items)')]]);
    expect(calls(s['Shop::Cart.empty'])).toEqual([['new', 'self', 'initialize', at('self.new([])')]]);
  });

  it('records super, super(...) and super() as calls named super, and a call on super’s result with receiver super', () => {
    expect(calls(s['Shop::Cart#initialize'])).toEqual([['call', null, 'super', at('super')]]);
    expect(calls(s['Shop::Cart#total']).slice(13)).toEqual([
      ['call', null, 'super', at('super(sum)')],
      ['call', null, 'super', at('super()')],
      ['call', null, 'super', at('super.round')],
      ['method', 'super', 'round', at('super.round')],
    ]);
  });

  it('records send / public_send / __send__ with a literal name as that name, and keeps send with a computed name', () => {
    expect(calls(s['Shop::Cart#dispatch'])).toEqual([
      ['call', null, 'apply', at('send(:apply, 1, 2)')],
      ['call', null, 'discount', at('public_send("discount")')],
      ['call', null, 'round', at('__send__ :round, 3')],
      ['call', null, 'send', at('send(name)')],
      ['call', null, 'helper', at('helper.send(:apply)')],
      ['method', 'helper', 'apply', at('helper.send(:apply)')],
    ]);
  });

  it('records calls in heredoc interpolation, singleton methods, define_method blocks and setters', () => {
    expect(calls(s['Shop::Cart#render'])).toEqual([
      ['call', null, 'header', at('#{header}')],
      ['call', null, 'footer', at('#{footer(1)}')],
    ]);
    const make = at('def make');
    expect(calls(s['Shop::Cart.make'])).toEqual([
      ['call', null, 'discount', make + 1],
      ['call', null, 'build', make + 2],
      ['call', null, 'create', make + 3],
    ]);
    expect(calls(s['Shop::Cart#quick'])).toEqual([['call', null, 'discount', at('define_method(:quick) { discount }')]]);
    expect(calls(s['Shop::Cart#reset'])).toEqual([['call', null, 'empty', at('empty')]]);
    expect(calls(s['Shop::Cart#setter'])).toEqual([
      ['method', 'self', 'count=', at('self.count = 1')],
      ['method', 'self', 'count', at('self.count += 1')],
    ]);
  });
});

describe('call sites · ruby (plain gem fixture)', () => {
  const text = read('ruby/gem/lib/greeter/hello.rb');
  const at = (exact, after) => lineIs(text, exact, after);
  let s;
  beforeAll(() => {
    s = byName(parse(text));
  });

  it('records paren-less calls, modifier forms and rescue / ensure / retry bodies', () => {
    const greet = at('def greet(name)', at('class Hello < Base'));
    expect(calls(s['Greeter::Hello#greet'])).toEqual([
      ['call', null, 'log', greet + 1],
      ['call', null, 'verbose?', greet + 1],
      ['call', null, 'super', greet + 2],
      ['method', 'name', 'strip', greet + 2],
      ['call', null, 'fallback', at('fallback name')],
      ['call', null, 'tidy', at('tidy')],
    ]);
  });

  it('records safe navigation and literal sends', () => {
    expect(calls(s['Greeter::Base#greet'])).toEqual([['method', '@formatter', 'format', at('@formatter&.format("Hello, #{name}")')]]);
    expect(calls(s['Greeter::Hello#wave'])).toEqual([['call', null, 'greet', at('define_method(:wave) { |name| public_send(:greet, name) }')]]);
    expect(calls(s['Greeter::Hello#shout'])).toEqual([
      ['call', null, 'greet', at("__send__('greet', name)&.upcase")],
      ['method', "__send__('greet', name)", 'upcase', at("__send__('greet', name)&.upcase")],
    ]);
    expect(calls(s['Greeter::Hello.loud'])).toEqual([
      ['call', null, 'build', at('build.tap { |h| h.send(:volume=, 11) }')],
      ['method', 'build', 'tap', at('build.tap { |h| h.send(:volume=, 11) }')],
      ['method', 'h', 'volume=', at('build.tap { |h| h.send(:volume=, 11) }')],
    ]);
  });

  it('records a bare `new` without arguments as a `new` call to initialize', () => {
    const formatter = read('ruby/gem/lib/greeter/formatter.rb');
    const f = byName(parse(formatter));
    expect(calls(f['Greeter::Formatter.default'])).toEqual([['new', null, 'initialize', lineIs(formatter, 'new')]]);
    expect(calls(f['Greeter::Formatter#banner'])).toEqual([['call', null, 'footer', lineIs(formatter, '#{footer}')]]);
  });
});
