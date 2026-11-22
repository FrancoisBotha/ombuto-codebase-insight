// Ruby call resolution (RUBY-004, FR-181, NFR-038, NFR-061): the raw_call
// rows of tests/fixtures/parse/calls/calls.rb (with calls_base.rb and
// calls_ext.rb) resolved by callEdges.js. self / implicit receivers resolve to
// the same class (all its definitions, reopened ones included) and then its
// in-repo ancestors; `super` to the caller's name on the ancestors;
// `Const.method` to that constant's singleton method, the constant found by
// lexical scope; `Const.new` to Const#initialize (else the class). Unknown
// receivers (locals, instance variables, call chains, constants that are not
// in the repo) stay unresolved: no name-only guess, never a wrong edge.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { createCallContext, resolveFileCalls } from '../../../../src/worker/transform/callEdges.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/calls');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const CART = 'lib/shop/cart.rb';
const BASE = 'lib/shop/base.rb';
const EXT = 'lib/shop/cart_ext.rb';
const FILES = { [CART]: read('calls.rb'), [BASE]: read('calls_base.rb'), [EXT]: read('calls_ext.rb') };

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

/**
 * Extracts every file, gives the symbols ids, builds `extends` edges for the
 * [subclass, superclass] qualified-name pairs and resolves every file's calls.
 */
function analyse(files, supers = []) {
  let nextId = 0;
  let nextCall = 0;
  const symbols = [];
  const callsByPath = new Map();
  for (const [p, text] of Object.entries(files)) {
    const r = extractSource({ language: 'ruby', text, grammars });
    expect(r.status, r.error).toBe('parsed');
    const ids = r.symbols.map(() => ++nextId);
    const calls = [];
    r.symbols.forEach((s, i) => {
      symbols.push({
        id: ids[i],
        path: p,
        language: 'ruby',
        kind: s.kind,
        name: s.name,
        qualifiedName: s.qualifiedName,
        parentId: s.parentIndex === null ? null : ids[s.parentIndex],
        startLine: s.startLine,
        typeText: s.typeText,
      });
      for (const c of s.calls) calls.push({ id: ++nextCall, callerSymbolId: ids[i], ...c });
    });
    callsByPath.set(p, calls);
  }
  const typeEdges = [];
  for (const [sub, sup] of supers) {
    for (const from of symbols.filter((s) => s.kind === 'class' && s.qualifiedName === sub)) {
      for (const to of symbols.filter((s) => s.kind === 'class' && s.qualifiedName === sup)) typeEdges.push({ fromSymbolId: from.id, toSymbolId: to.id, kind: 'extends' });
    }
  }
  const blobs = new Map(Object.keys(files).map((p) => [p, `sha-${p}`]));
  const ctx = createCallContext({ symbols, typeEdges, blobs, textOf: (p) => files[p] ?? null });
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const results = new Map([...callsByPath].map(([p, calls]) => [p, resolveFileCalls(ctx, p, calls)]));
  const edges = [...results.values()]
    .flatMap((r) => r.edges)
    .map((e) => [byId.get(e.fromSymbolId).qualifiedName, byId.get(e.toSymbolId).qualifiedName, e.toPath, e.resolution, e.callCount]);
  const edgesFrom = (q) => edges.filter((e) => e[0] === q).map((e) => e.slice(1));
  const countOf = (q) => [...results.values()].flatMap((r) => r.counts).find((c) => byId.get(c.symbolId).qualifiedName === q);
  return { ctx, symbols, results, edges, edgesFrom, countOf };
}

describe('ruby call resolution · with Shop::Cart < Shop::Base', () => {
  let a;
  beforeAll(() => {
    a = analyse(FILES, [['Shop::Cart', 'Shop::Base']]);
  });

  it('resolves self and implicit receivers to the same class, then its in-repo ancestors', () => {
    expect(a.edgesFrom('Shop::Cart#total')).toEqual(
      expect.arrayContaining([
        ['default_tax', CART, 'exact', 1],
        ['Shop::Cart#discount', CART, 'exact', 1],
        ['Shop::Base#apply', BASE, 'exact', 2],
        ['Shop::Base#round', BASE, 'exact', 1],
      ]),
    );
    expect(a.edgesFrom('Shop::Cart#quick')).toEqual([['Shop::Cart#discount', CART, 'exact', 1]]);
    expect(a.edgesFrom('Shop::Cart#setter')).toEqual([['Shop::Cart#count=', CART, 'exact', 1]]);
  });

  it('resolves to a method of the same class defined in a file that reopens it', () => {
    expect(a.edgesFrom('Shop::Cart#checks')).toEqual([
      ['Shop::Cart#warn_user', CART, 'exact', 1],
      ['Shop::Cart#notify', EXT, 'exact', 1],
    ]);
  });

  it('keeps instance and singleton methods apart', () => {
    expect(a.edgesFrom('Shop::Cart#reset')).toEqual([]);
    expect(a.edgesFrom('Shop::Cart.make')).toEqual([
      ['Shop::Cart.build', CART, 'exact', 1],
      ['Shop::Base.create', BASE, 'exact', 1],
    ]);
  });

  it('resolves super to the method of the same name on the ancestors', () => {
    expect(a.edgesFrom('Shop::Cart#initialize')).toEqual([['Shop::Base#initialize', BASE, 'exact', 1]]);
    expect(a.edgesFrom('Shop::Cart#total')).toContainEqual(['Shop::Base#total', BASE, 'exact', 3]);
  });

  it('resolves Const.method to that constant’s singleton method, the constant found by lexical scope', () => {
    expect(a.edgesFrom('Shop::Cart#total')).toContainEqual(['Shop::Pricing.lookup', BASE, 'name_only', 1]);
    expect(a.edgesFrom('Shop::Cart#total')).not.toContainEqual(['Pricing.lookup', BASE, 'name_only', 1]);
  });

  it('resolves Foo.new to Foo#initialize, self.new and a bare new in a singleton method to the class’s initialize, and a class without one to the class', () => {
    expect(a.edgesFrom('Shop::Cart#total')).toContainEqual(['Shop::Pricing#initialize', BASE, 'name_only', 1]);
    expect(a.edgesFrom('Shop::Cart#total')).toContainEqual(['Pricing', BASE, 'name_only', 1]);
    expect(a.edgesFrom('Shop::Cart.build')).toEqual([['Shop::Cart#initialize', CART, 'exact', 1]]);
    expect(a.edgesFrom('Shop::Cart.empty')).toEqual([['Shop::Cart#initialize', CART, 'exact', 1]]);
    expect(a.edgesFrom('Shop::Base.create')).toEqual([['Shop::Base#initialize', BASE, 'exact', 1]]);
  });

  it('resolves literal send / public_send / __send__ like a self call', () => {
    expect(a.edgesFrom('Shop::Cart#dispatch')).toEqual([
      ['Shop::Cart#discount', CART, 'exact', 1],
      ['Shop::Base#apply', BASE, 'exact', 1],
      ['Shop::Base#round', BASE, 'exact', 1],
    ]);
  });

  it('leaves unknown receivers, unknown constants and ambiguous monkey patches unresolved, never as wrong edges', () => {
    const targets = a.edgesFrom('Shop::Cart#total').map((e) => e[0]);
    expect(targets).not.toContain('Shop::Pricing#rate'); // Shop::Pricing.new.rate: a call chain
    expect(a.edgesFrom('Shop::Cart#render')).toEqual([]); // header is defined twice, footer nowhere
    expect(a.countOf('Shop::Cart#total')).toMatchObject({ callCount: 17, resolvedCount: 11, externalCount: 0, unresolvedCount: 6 });
    expect(a.countOf('Shop::Cart#checks')).toMatchObject({ callCount: 7, resolvedCount: 2, externalCount: 0, unresolvedCount: 5 });
    expect(a.countOf('Shop::Cart#dispatch')).toMatchObject({ callCount: 6, resolvedCount: 3, unresolvedCount: 3 });
  });

  it('records the definitions a lookup read as deps, so a changed callee file invalidates the caller', () => {
    const deps = a.results.get(CART).deps;
    const keys = Object.keys(deps).filter((k) => k.startsWith('r:'));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(a.ctx.fact(k)).toBe(deps[k]);
    const without = analyse({ [CART]: FILES[CART], [EXT]: FILES[EXT] }, []);
    expect(keys.some((k) => without.ctx.fact(k) !== deps[k])).toBe(true);
  });
});

describe('ruby call resolution · without type edges', () => {
  it('leaves inherited calls and super unresolved instead of guessing', () => {
    const a = analyse(FILES);
    expect(a.edgesFrom('Shop::Cart#initialize')).toEqual([]);
    const targets = a.edgesFrom('Shop::Cart#total').map((e) => e[0]);
    expect(targets).not.toContain('Shop::Base#apply');
    expect(targets).not.toContain('Shop::Base#total');
    expect(targets).toContain('Shop::Cart#discount');
    expect(a.edgesFrom('Shop::Cart.make')).toEqual([['Shop::Cart.build', CART, 'exact', 1]]);
  });
});
