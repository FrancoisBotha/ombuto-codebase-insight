// Class members and type references for Ruby (RUBY-005, epic 30 FR-181):
// a superclass (`class X < Base`) is an extends reference on the class;
// include / extend / prepend are mixin references on the class or module
// whose body holds them; attr_reader / attr_writer / attr_accessor names
// become field symbols with section visibility; methods stay members of their
// class. Golden tests on tests/fixtures/parse/classes/members.rb and on the
// NFR-061 fixtures (tests/fixtures/parse/sample.rb, ruby/invoice_ext.rb).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const PARSE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(PARSE, name), 'utf8');

function lineOf(text, needle, from = 1) {
  const idx = text
    .split('\n')
    .findIndex((l, i) => i + 1 >= from && l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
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
/** First symbol per qualified name and kind: `kind qualifiedName`. */
const byKey = (symbols) => {
  const out = {};
  for (const s of symbols) out[`${s.kind} ${s.qualifiedName}`] ??= s;
  return out;
};
const refs = (sym) => sym.typeRefs.map((r) => [r.kind, r.target]);

it('bumps EXTRACT_VERSION so Ruby blobs are re-parsed with members and type references', () => {
  expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(18); // 18 = Ruby members and type references (RUBY-005)
});

describe('class members · Ruby (members.rb)', () => {
  const text = read('classes/members.rb');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse(text);
    s = byKey(symbols);
  });

  it('records a superclass as an extends reference on the class, at the superclass line', () => {
    const item = s['class Shop::Item'];
    expect(item.typeRefs[0]).toEqual({ kind: 'extends', target: 'Base', line: lineOf(text, 'class Item < Base') });
    expect(refs(s['class Shop::Bundle'])[0]).toEqual(['extends', '::Shop::Item']);
  });

  it('records include, extend and prepend (paren-less, with parentheses, several per call, modifier form) as mixin references', () => {
    expect(refs(s['class Shop::Item'])).toEqual([
      ['extends', 'Base'],
      ['mixin', 'Comparable'],
      ['mixin', 'Priceable'],
      ['mixin', 'Forwardable'],
      ['mixin', 'Shop::Audited'],
      ['mixin', 'Enumerable'],
    ]);
    const item = s['class Shop::Item'];
    expect(item.typeRefs.find((r) => r.target === 'Shop::Audited').line).toBe(lineOf(text, 'prepend(Shop::Audited)'));
    expect(item.typeRefs.find((r) => r.target === 'Forwardable').line).toBe(lineOf(text, 'extend Forwardable'));
  });

  it('records mixins on modules and on `class << self`', () => {
    expect(refs(s['module Shop::Priceable'])).toEqual([['mixin', 'Comparable']]);
    expect(refs(s['class #<Class:Shop::Item>'])).toEqual([['mixin', 'Shop::Registry']]);
    expect(refs(s['module Shop'])).toEqual([]);
  });

  it('records no reference for a superclass or mixin that is not a constant (`extend self`, `Module.new`, `Struct.new`)', () => {
    expect(refs(s['class Shop::Bundle'])).toEqual([['extends', '::Shop::Item']]);
    expect(refs(s['class Shop::Box'])).toEqual([]);
  });

  it('records attr_reader, attr_writer and attr_accessor names as fields of the class, one per name', () => {
    const item = s['class Shop::Item'];
    const fields = symbols.filter((x) => x.kind === 'field' && x.parentIndex === symbols.indexOf(item));
    expect(fields.map((f) => f.name)).toEqual(['name', 'sku', 'note', 'qty', 'secret']);
    expect(s['field Shop::Item#name']).toMatchObject({
      visibility: 'public',
      isExported: true,
      typeText: null,
      typeRefs: [],
      metrics: null,
      startLine: lineOf(text, 'attr_reader :name, "sku"'),
    });
    expect(s['field Shop::Item#note']).toMatchObject({ visibility: 'public' });
    expect(s['field Shop::Priceable#price']).toMatchObject({ visibility: 'public', parentIndex: symbols.indexOf(s['module Shop::Priceable']) });
  });

  it('gives fields the visibility of their section or of a visibility call wrapping attr_*', () => {
    expect(s['field Shop::Item#secret']).toMatchObject({ visibility: 'private', isExported: false });
    expect(s['field Shop::Bundle#parts']).toMatchObject({ visibility: 'public' });
    expect(s['field Shop::Bundle#token']).toMatchObject({ visibility: 'private', isExported: false });
  });

  it('records attr_* inside `class << self` as singleton fields', () => {
    expect(s['field Shop::Item.registry']).toMatchObject({ kind: 'field', visibility: 'public' });
    expect(symbols[s['field Shop::Item.registry'].parentIndex].qualifiedName).toBe('#<Class:Shop::Item>');
  });

  it('keeps methods as members of their class (define_method included)', () => {
    const item = symbols.indexOf(s['class Shop::Item']);
    const methods = symbols.filter((x) => x.kind === 'method' && x.parentIndex === item).map((m) => m.name);
    expect(methods).toEqual(['initialize', 'label', 'paid?', 'tidy']);
    expect(s['method Shop::Item#tidy'].visibility).toBe('private');
  });

  it('gives a class reopened in the same file its own symbol with its own members', () => {
    const items = symbols.filter((x) => x.kind === 'class' && x.qualifiedName === 'Shop::Item');
    expect(items).toHaveLength(2);
    const reopened = symbols.indexOf(items[1]);
    const members = symbols.filter((x) => x.parentIndex === reopened).map((m) => `${m.kind} ${m.name}`);
    expect(members).toEqual(['field name', 'method reopened']);
    expect(items[1].typeRefs).toEqual([]);
  });

  it('records no field for a literal symbol outside attr_* (define_method names, visibility calls)', () => {
    expect(symbols.filter((x) => x.kind === 'field').map((f) => f.qualifiedName)).toEqual([
      'Shop::Priceable#price',
      'Shop::Item#name',
      'Shop::Item#sku',
      'Shop::Item#note',
      'Shop::Item#qty',
      'Shop::Item.registry',
      'Shop::Item#secret',
      'Shop::Bundle#parts',
      'Shop::Bundle#token',
      'Shop::Item#name',
    ]);
  });
});

describe('class members · Ruby NFR-061 fixtures (sample.rb, invoice_ext.rb)', () => {
  it('records the superclasses and attr_reader field of sample.rb', () => {
    const text = read('sample.rb');
    const symbols = parse(text);
    const s = byKey(symbols);
    expect(s['class Billing::Invoice'].typeRefs).toEqual([{ kind: 'extends', target: 'Base', line: lineOf(text, 'class Invoice < Base') }]);
    expect(refs(s['class Admin::UsersController'])).toEqual([['extends', 'ApplicationController']]);
    expect(s['field Billing::Invoice#total']).toMatchObject({
      visibility: 'public',
      parentIndex: symbols.indexOf(s['class Billing::Invoice']),
      startLine: lineOf(text, 'attr_reader :total'),
    });
    expect(symbols.filter((x) => x.kind === 'field').map((f) => f.qualifiedName)).toEqual(['Billing::Invoice#total']);
    // `%w` / `%i` constants and define_method names are not fields; refs only on the two classes
    expect(symbols.filter((x) => x.typeRefs.length > 0).map((x) => x.qualifiedName)).toEqual(['Billing::Invoice', 'Admin::UsersController']);
  });

  it('records no reference for a reopened class without a superclass, and keeps its method a member', () => {
    const symbols = parse(read('ruby/invoice_ext.rb'));
    const s = byKey(symbols);
    expect(s['class Billing::Invoice'].typeRefs).toEqual([]);
    expect(symbols[s['method Billing::Invoice#reopened_helper'].parentIndex]).toBe(s['class Billing::Invoice']);
  });
});
