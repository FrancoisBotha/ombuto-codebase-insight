// Type-reference resolution for Ruby (RUBY-005, epic 30 FR-181): a
// superclass resolves to an extends edge, include / extend / prepend (raw
// kind mixin) to an implements edge on the module; Ruby modules are types;
// `A::B` targets match `::` qualified names; a class reopened in several
// files is one type, so a reference to it is not ambiguous.
import { describe, it, expect } from 'vitest';
import { resolveTypeEdges, TYPE_EDGE_KIND_OF } from '../../../../src/worker/transform/typeEdges.js';

let nextId = 1;
function sym(path, kind, name, extra = {}) {
  return {
    id: nextId++,
    path,
    language: extra.language ?? 'ruby',
    kind,
    name,
    qualifiedName: extra.qualifiedName ?? (extra.parent ? `${extra.parent.qualifiedName}::${name}` : name),
    parentId: extra.parent ? extra.parent.id : null,
    startLine: extra.line ?? 1,
  };
}
function ref(owner, kind, targetName, line = owner.startLine) {
  return { id: nextId++, path: owner.path, language: owner.language, symbolId: owner.id, kind, targetName, line };
}
const edgeTriples = (edges) => edges.map((e) => [e.fromSymbolId, e.kind, e.toSymbolId]);

describe('resolveTypeEdges · Ruby', () => {
  it('maps the mixin reference kind to implements', () => {
    expect(TYPE_EDGE_KIND_OF.mixin).toBe('implements');
  });

  it('resolves a superclass to extends and a mixin to implements on a Ruby module', () => {
    const ns = sym('lib/shop/item.rb', 'module', 'Shop');
    const base = sym('lib/shop/base.rb', 'class', 'Base', { qualifiedName: 'Shop::Base' });
    const priceable = sym('lib/shop/priceable.rb', 'module', 'Priceable', { qualifiedName: 'Shop::Priceable' });
    const item = sym('lib/shop/item.rb', 'class', 'Item', { parent: ns, line: 2 });
    const out = resolveTypeEdges({
      symbols: [ns, base, priceable, item],
      typeRefs: [ref(item, 'extends', 'Base'), ref(item, 'mixin', 'Priceable', 3), ref(item, 'mixin', 'Comparable', 4)],
      resolutions: [],
    });
    expect(edgeTriples(out.edges)).toEqual([
      [item.id, 'extends', base.id],
      [item.id, 'implements', priceable.id],
    ]);
    expect(out.stats).toEqual({ refs: 3, resolved: 2, external: 1 });
  });

  it('matches a `::` qualified target against `::` qualified names, also with a leading `::`', () => {
    const shop = sym('lib/a.rb', 'module', 'Shop');
    const audited = sym('lib/b.rb', 'module', 'Audited', { qualifiedName: 'Shop::Audited' });
    const other = sym('lib/c.rb', 'module', 'Audited', { qualifiedName: 'Other::Audited' });
    const item = sym('lib/a.rb', 'class', 'Item', { parent: shop });
    const out = resolveTypeEdges({
      symbols: [shop, audited, other, item],
      typeRefs: [ref(item, 'mixin', 'Shop::Audited'), ref(item, 'extends', '::Other::Audited')],
      resolutions: [],
    });
    expect(edgeTriples(out.edges)).toEqual([
      [item.id, 'extends', other.id],
      [item.id, 'implements', audited.id],
    ]);
  });

  it('treats a class reopened in several files as one type: the first definition is the target', () => {
    const a = sym('lib/shop/item.rb', 'class', 'Item', { qualifiedName: 'Shop::Item', line: 2 });
    const b = sym('lib/shop/item_ext.rb', 'class', 'Item', { qualifiedName: 'Shop::Item', line: 2 });
    const bundle = sym('lib/shop/bundle.rb', 'class', 'Bundle', { qualifiedName: 'Shop::Bundle' });
    const out = resolveTypeEdges({ symbols: [b, a, bundle], typeRefs: [ref(bundle, 'extends', 'Item')], resolutions: [] });
    expect(edgeTriples(out.edges)).toEqual([[bundle.id, 'extends', a.id]]);
  });

  it('still never guesses between two different Ruby types of the same name', () => {
    const a = sym('lib/shop/item.rb', 'class', 'Item', { qualifiedName: 'Shop::Item' });
    const b = sym('lib/shop/legacy.rb', 'class', 'Item', { qualifiedName: 'Legacy::Item' });
    const bundle = sym('lib/shop/bundle.rb', 'class', 'Bundle');
    const out = resolveTypeEdges({ symbols: [a, b, bundle], typeRefs: [ref(bundle, 'extends', 'Item')], resolutions: [] });
    expect(out.edges).toEqual([]);
    expect(out.stats.external).toBe(1);
  });

  it('keeps modules of other languages (C# namespaces, Rust mods) out of the types', () => {
    const ns = sym('src/a.cs', 'module', 'Shapes', { language: 'c_sharp' });
    const owner = sym('src/a.cs', 'class', 'Circle', { language: 'c_sharp' });
    const out = resolveTypeEdges({ symbols: [ns, owner], typeRefs: [ref(owner, 'extends', 'Shapes')], resolutions: [] });
    expect(out.edges).toEqual([]);
  });
});
